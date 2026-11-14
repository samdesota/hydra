import assert from 'node:assert/strict';
import {until} from './cdp.mjs';

// Hold native replies so every assertion observes the pending state deterministically.
export async function checkLauncherSearch({evaluate, insertText, open, key, screenshot, popup, input}) {
  await evaluate(`(() => {
    window.launcherSearchRequests = [];
    window.launcherOriginalSend = chrome.send;
    chrome.send = function(name, args) {
      if (name === 'hydraLauncherSearch') window.launcherSearchRequests.push(args);
      else return window.launcherOriginalSend.call(this, name, args);
    };
  })()`);
  const edit = async text => {
    await evaluate(`${input}.select()`);
    await insertText(text);
  };
  const request = text => until(`search request ${text}`, () => evaluate(`window.launcherSearchRequests.some(args => args[1] === ${JSON.stringify(text)})`));
  const reply = async (text, provider = 'Google', success = true) => {
    await request(text);
    await evaluate(`(() => {
      const index = window.launcherSearchRequests.findIndex(args => args[1] === ${JSON.stringify(text)});
      const [id, query] = window.launcherSearchRequests.splice(index, 1)[0];
      window.cr.webUIResponse(id, ${success}, ${success ? `[{kind:'search', title:'Search ${provider}: ' + query, url:'https://search.test/?q=' + encodeURIComponent(query)}]` : `'Fixture search failure'`});
    })()`);
  };
  const assertSearch = async (text, label = 'Search Google') => {
    assert.deepEqual(await evaluate(`Array.from(${popup}.querySelectorAll('[role="option"] strong')).map(el=>el.textContent).filter(text=>text.startsWith('Search '))`), [`${label}: ${text.trim()}`]);
  };
  try {
    await open();
    await edit('why');
    await assertSearch('why', 'Search the web');
    await reply('why');
    await until('provider label', () => evaluate(`${popup}.textContent.includes('Search Google: why')`));
    await edit('why d');
    await request('why d');
    await edit('why doe');
    await assertSearch('why doe');
    await screenshot('search-pending');
    await reply('why d', 'Stale provider');
    await assertSearch('why doe');
    for (const text of ['why do', 'why', 'w', 'café & tea']) {
      await edit(text);
      await assertSearch(text);
    }
    await reply('café & tea', 'Google', false);
    await until('search error', () => evaluate(`${popup}.textContent.includes('Fixture search failure')`));
    await assertSearch('café & tea');
    await edit('');
    assert.equal(await evaluate(`${popup}.textContent.includes('Search Google:')`), false);
    await edit('latest');
    await assertSearch('latest');
    // Enter must resolve the latest query even before the debounced request completes.
    await key('Enter');
    await reply('latest', 'DuckDuckGo');
    await until('current query navigation', () => evaluate(`!${popup} && hydra.database.snapshot().tabs.some(t=>t.url==='https://search.test/?q=latest')`));
    await open();
    await edit('two words');
    await reply('two words', 'DuckDuckGo');
    await until('alternate provider', () => evaluate(`${popup}.textContent.includes('Search DuckDuckGo: two words')`));
    await edit('two word');
    await assertSearch('two word', 'Search DuckDuckGo');
    await screenshot('search-edited');
    await key('Escape');
    await until('Escape closes launcher during search', () => evaluate(`!${popup}`));
  } finally {
    await evaluate(`(() => {
      chrome.send = window.launcherOriginalSend;
      for (const [id] of window.launcherSearchRequests) window.cr.webUIResponse(id, true, []);
      delete window.launcherOriginalSend; delete window.launcherSearchRequests;
    })()`);
  }
}

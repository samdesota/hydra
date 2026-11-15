// Browser tools on Hydra app tabs. An app tab runs its app in a sandboxed
// frame inside the shell, not as a browser page, so Playwright cannot reach
// it. The shell drives the frame over its host channel instead (`browserApp`
// in packages/browser/ui/agent-browser.ts; actions run by runPreviewAction in
// packages/app-kit/src/preview.ts). Snapshots are a compact outline of the
// visible page with refs (e12) on controls that click/type/hover accept as
// `target`, like Playwright's refs. Actions return a short result, not a new
// snapshot, to keep tool output small.
//
// Installed apps run Hydra's current bootstrap (app-kit/src/contract.ts), so
// these actions are available whenever an app was published. Only an app that
// fell back to its own pre-versioning bootstrap (Hydra's failed to load) has
// the old handler, which types into the target for any action but click and
// press; it rejects `probe` without side effects, so hover, check and
// double-click are refused there rather than misapplied.

const appPattern = /^hydra-app:\/\/([a-z][a-z0-9-]{0,63})(\/|$)/;
export const isAppTabUrl = url => typeof url === 'string' && appPattern.test(url);
export const appIdOf = url => appPattern.exec(url)?.[1];

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const text = value => ({content: [{type: 'text', text: value}]});
const quote = value => JSON.stringify(value);

/** Playwright-like snapshot text for an app document snapshot. */
export function formatAppSnapshot({title, route, installationId, snapshot}) {
  const lines = [`- App: ${installationId}${title ? ` (${title})` : ''}`, `- Route: ${route}`, ''];
  lines.push('### Page', ...(snapshot.lines?.length ? snapshot.lines : ['(empty)']));
  if (snapshot.truncated) lines.push(`…(outline cut at ${snapshot.limit} characters; call browser_snapshot with target set to a section’s ref or CSS selector to read it)`);
  return lines.join('\n');
}
// The pre-versioning action handler's answer to actions it does not know.
const outdated = error => /needs a target/.test(error?.message || '');
const outdatedMessage = 'This app is running the outdated bootstrap it was published with because Hydra’s could not be loaded (see apps_logs). Reopen the app tab; if it persists, restart Hydra.';

/**
 * Runs one wrapped browser tool on an app tab the conversation controls.
 * `send` reaches the shell; `apps` is the app service (logs, hidden renderer); `capture(rect, shell)` screenshots part of a shell window.
 */
export async function appTabTool({name, args, tabId, info, send, apps, capture, viewImage, signal}) {
  const installationId = info.installationId || appIdOf(info.url);
  const shell = action => send({type: 'browserApp', tabId, action}, {total: 45_000});
  const act = async action => (await shell({type: 'act', act: action})).result;
  async function snapshot(scope, limit) {
    try {
      const {result, route} = await shell({type: 'act', act: {type: 'snapshot', ...(scope ? {target: scope} : {}), ...(limit ? {limit} : {})}});
      return {route: result?.route || route, snapshot: result};
    } catch (error) {throw outdated(error) ? new Error(outdatedMessage) : error;}
  }
  const page = async (scope, limit) => {const {route, snapshot: value} = await snapshot(scope, limit); return formatAppSnapshot({title: info.title, route, installationId, snapshot: value});};
  // Actions the outdated handler would misapply are refused up front.
  async function requireCurrent(what) {
    try {await act({type: 'probe'});}
    catch (error) {throw outdated(error) ? new Error(`${what} is unavailable right now. ${outdatedMessage}`) : error;}
  }
  // Short result: the agent snapshots when it needs to read the page again.
  const after = async result => {
    await delay(150); signal?.throwIfAborted();
    const route = await act({type: 'probe'}).then(value => value?.route, () => undefined) || (await shell({type: 'info'})).route;
    return text(`${JSON.stringify(result)}\nRoute: ${route}. Call browser_snapshot to read the updated page.`);
  };
  const target = value => {
    if (typeof value !== 'string' || !value) throw new Error('Give a target: a ref from browser_snapshot (e12), a CSS selector, or the control’s visible text.');
    return value;
  };

  if (name === 'browser_snapshot') return text(await page(typeof args.target === 'string' && args.target ? args.target : undefined));
  if (name === 'browser_click') {
    if (args.doubleClick) await requireCurrent('Double-click');
    return after(await act({type: 'click', target: target(args.target), ...(args.doubleClick ? {double: true} : {})}));
  }
  if (name === 'browser_hover') {await requireCurrent('Hover'); return after(await act({type: 'hover', target: target(args.target)}));}
  if (name === 'browser_type') return after(await act({type: 'type', target: target(args.target), text: String(args.text ?? ''), submit: !!args.submit}));
  if (name === 'browser_select_option') {
    const values = Array.isArray(args.values) ? args.values : [];
    if (values.length !== 1) throw new Error('App tabs select one option at a time.');
    return after(await act({type: 'type', target: target(args.target), text: String(values[0])}));
  }
  if (name === 'browser_fill_form') {
    const fields = Array.isArray(args.fields) ? args.fields : [];
    if (fields.some(field => field.type === 'checkbox' || field.type === 'radio')) await requireCurrent('Setting checkboxes and radio buttons');
    const results = [];
    for (const field of fields) {
      signal?.throwIfAborted();
      if (field.type === 'checkbox' || field.type === 'radio') results.push(await act({type: 'check', target: target(field.target), checked: field.value === true || field.value === 'true'}));
      else results.push(await act({type: 'type', target: target(field.target), text: String(field.value ?? '')}));
    }
    return after(results);
  }
  if (name === 'browser_press_key') return after(await act({type: 'press', key: String(args.key || 'Enter')}));
  if (name === 'browser_navigate') {
    const url = String(args.url || '');
    let route = url.startsWith('/') ? url : undefined;
    if (!route && isAppTabUrl(url)) {
      if (appIdOf(url) !== installationId) throw new Error('An app tab can only show its own app. Open another app with open_in_pane.');
      route = url.replace(/^hydra-app:\/\/[^/]+/, '') || '/';
    }
    if (!route) throw new Error(`App tabs navigate within the app: pass a route such as /notes/42 (or hydra-app://${installationId}/notes/42).`);
    await shell({type: 'navigate', route});
    await delay(300);
    return text(await page());
  }
  if (name === 'browser_wait_for') {
    const seconds = Math.min(Math.max(Number(args.time) || 0, 0), 30);
    if (!args.text && !args.textGone) {await delay(seconds * 1000); return text(`Waited ${seconds} seconds.`);}
    const deadline = Date.now() + (seconds || 10) * 1000;
    for (;;) {
      signal?.throwIfAborted();
      const {snapshot: value} = await snapshot();
      const content = (value.lines || []).join('\n');
      if ((!args.text || content.includes(args.text)) && (!args.textGone || !content.includes(args.textGone))) return text(args.text ? `“${args.text}” is on the page.` : `“${args.textGone}” is gone.`);
      if (Date.now() > deadline) throw new Error(args.text ? `“${args.text}” did not appear.` : `“${args.textGone}” did not disappear.`);
      await delay(250);
    }
  }
  if (name === 'browser_find') {
    // Matching lines only, so search the whole page rather than the default outline.
    const lines = (await page(undefined, 40000)).split('\n');
    let test;
    if (typeof args.regex === 'string') {
      const match = /^\/(.*)\/([a-z]*)$/s.exec(args.regex);
      const pattern = match ? new RegExp(match[1], match[2]) : new RegExp(args.regex);
      test = line => pattern.test(line);
    } else if (typeof args.text === 'string' && args.text) test = line => line.toLowerCase().includes(args.text.toLowerCase());
    else throw new Error('Provide text or regex.');
    const found = lines.filter(test);
    return text(found.length ? found.slice(0, 100).join('\n') : 'No matches.');
  }
  if (name === 'browser_console_messages') {
    if (!apps) throw new Error('App logs are unavailable.');
    const level = {error: 'error', warning: 'warn', info: 'info', debug: 'debug'}[args.level] || 'info';
    const {entries} = apps.logs(installationId, {target: 'frontend', level, limit: 200});
    return text(entries.length ? entries.map(entry => `[${entry.level}] ${entry.message}`).join('\n') : 'No console messages. (Use apps_logs for the app’s backend output.)');
  }
  if (name === 'browser_take_screenshot') {
    const frame = await shell({type: 'frame'});
    let data, note = '';
    if (frame.visible && frame.rect && capture) {
      data = await capture(frame.rect, frame.shell);
    } else {
      // The tab is not on screen: render the same app and route in Hydra's
      // hidden renderer. It shares the app's data but not this tab's UI state.
      if (!apps?.renderPreview) throw new Error('The app tab is not on screen. Ask the user to show it, or use browser_snapshot.');
      const rendered = await apps.renderPreview({app: installationId, route: frame.route, capture: true});
      data = rendered?.png;
      note = ' The tab is not on screen, so this shows the same app and route rendered separately; unsaved UI state in the tab (open menus, typed text) is not shown.';
    }
    if (!data) throw new Error('The app could not be captured.');
    const url = `data:image/png;base64,${data}`;
    const image = viewImage ? await viewImage(url) : {image: {type: 'image', mimeType: 'image/png', data}, description: ''};
    return {content: [{type: 'text', text: `Screenshot of app tab ${tabId} at ${frame.route}.${note}${image.description ? ` ${image.description}` : ''}`}, image.image]};
  }
  throw new Error(`${name} is not available on app tabs. Use browser_snapshot, click, type, press_key, navigate (in-app routes), wait_for, find, take_screenshot and console_messages; query data with apps_eval.`);
}

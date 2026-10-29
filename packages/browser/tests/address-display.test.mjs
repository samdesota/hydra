import assert from 'node:assert/strict';
import {test} from 'node:test';
import {addressDisplay} from '../ui/address-display.ts';

test('HTTP(S) display hides the scheme and preserves the rest of the URL', () => {
  for (const scheme of ['http', 'https', 'HTTPS']) {
    assert.deepEqual(addressDisplay(`${scheme}://Example.com:8080/a%20b?q=one#two`), {
      text: 'Example.com:8080/a%20b?q=one#two', prefix: '', domain: 'Example.com', suffix: ':8080/a%20b?q=one#two',
    });
  }
});

test('other schemes stay visible and hostless URLs have a safe fallback', () => {
  assert.deepEqual(addressDisplay('chrome://settings/privacy'), {
    text: 'chrome://settings/privacy', prefix: 'chrome://', domain: 'settings', suffix: '/privacy',
  });
  for (const url of ['file:///tmp/example.html', 'data:text/html,Hello', 'about:version', 'not a URL', '']) {
    assert.equal(addressDisplay(url).prefix + addressDisplay(url).domain + addressDisplay(url).suffix, url);
  }
  assert.equal(addressDisplay('about:blank').text, '');
});

test('credentials and IPv6 ports are not emphasized as the hostname', () => {
  assert.deepEqual(addressDisplay('https://user:pass@[::1]:8080/home'), {
    text: 'user:pass@[::1]:8080/home', prefix: 'user:pass@', domain: '[::1]', suffix: ':8080/home',
  });
});

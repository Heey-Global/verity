import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { URL } from 'node:url';

const home = 'https://verity.build/';
const events = [];
const listeners = [];
const button = {
  dataset: { copy: 'install-command' },
  setAttribute() {},
  addEventListener(type, handler) {
    assert.equal(type, 'click');
    this.click = handler;
  },
};

const browser = {
  location: new URL(home),
  umami: { track: (...event) => events.push(event) },
};
globalThis.window = browser;
globalThis.document = {
  addEventListener: (...listener) => listeners.push(listener),
  querySelectorAll: () => [button],
  getElementById: () => ({ textContent: '  install command  ' }),
};
const clipboard = {
  async writeText(text) {
    assert.equal(text, 'install command');
  },
};
Object.defineProperty(globalThis.navigator, 'clipboard', { value: clipboard });

const { track } = await import('./assets/analytics.js');
await import('./assets/install-command.js');

function clickLink(href, dataset = {}) {
  const [, handler] = listeners[0];
  const link = { dataset, baseURI: home, getAttribute: () => href };
  handler({
    target: {
      closest(selector) {
        assert.equal(selector, 'a[href]');
        return link;
      },
    },
  });
}

test('the published CTAs use one capture listener and send only fixed properties', () => {
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0][0], 'click');
  assert.equal(listeners[0][2].capture, true);

  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  for (const [, href, ctaLocation, ctaTarget] of html.matchAll(
    /<a\b[^>]*href="([^"]*)"\s+data-cta-location="([^"]*)"\s+data-cta-target="([^"]*)"/g,
  )) {
    clickLink(href, { ctaLocation, ctaTarget });
  }

  assert.deepEqual(events.splice(0), [
    ['cta_click', { location: 'header', target: 'install' }],
    ['cta_click', { location: 'hero', target: 'install' }],
    ['cta_click', { location: 'hero', target: 'security' }],
    ['cta_click', { location: 'install', target: 'github' }],
    ['outbound_click', { domain: 'github.com' }],
    ['cta_click', { location: 'install', target: 'contact' }],
    ['contact_click', { channel: 'email' }],
  ]);
});

test('external links send a normalized hostname, while internal and unrelated links are ignored', () => {
  clickLink('https://WWW.Heey.Global:443/imprint?private=value#private');
  clickLink('https://www.verity.build/install.sh');
  clickLink('/install.sh');
  clickLink('#install');
  clickLink('mailto:other@verity.build');
  clickLink('tel:+4912345');
  clickLink('https://[');
  assert.deepEqual(events.splice(0), [['outbound_click', { domain: 'heey.global' }]]);
});

test('copy is recorded only after the clipboard write succeeds', async () => {
  await button.click();
  assert.equal(button.textContent, 'Copied');
  assert.deepEqual(events.splice(0), [['code_copy', { location: 'install' }]]);

  clipboard.writeText = async () => {
    throw new Error('Clipboard unavailable');
  };
  await button.click();
  assert.equal(button.textContent, 'Copy failed');
  assert.deepEqual(events.splice(0), []);
});

test('missing analytics and synchronous or asynchronous tracker failures are harmless', async () => {
  const tracker = browser.umami;
  try {
    delete browser.umami;
    await track('code_copy', { location: 'install' });
    browser.umami = {
      track() {
        throw new Error('Synchronous tracker failure');
      },
    };
    await track('code_copy', { location: 'install' });
    browser.umami = { track: () => Promise.reject(new Error('Asynchronous tracker failure')) };
    await track('code_copy', { location: 'install' });
  } finally {
    browser.umami = tracker;
  }
});

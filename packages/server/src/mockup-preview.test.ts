import { expect, it } from 'vitest';
import {
  mockupPreviewDocument,
  mockupPreviewLosses,
  mockupPreviewPolicy,
} from './mockup-preview.js';

it('preserves local HTML controls, inline styles, and embedded images', () => {
  const preview = mockupPreviewDocument(`
    <!doctype html><html><head><style>summary { color: red }</style></head><body>
    <details open><summary>Show pricing</summary>
      <label><input type="radio" name="plan" checked>Monthly</label>
      <img src="data:image/png;base64,AA==" alt="Logo">
    </details></body></html>`);
  expect(preview).toContain('<style>summary { color: red }</style>');
  expect(preview).toContain('<summary>Show pricing</summary>');
  expect(preview).toMatch(/<input type="radio" name="plan" checked/);
  expect(preview).toContain('src="data:image/png;base64,AA=="');
});

it('removes active content and keeps resource restrictions on the rendered document', () => {
  const preview = mockupPreviewDocument(`
    <link rel="stylesheet" href="https://example.test/theme.css">
    <a class="nav-item" href="https://example.test">External link</a>
    <form action="https://example.test"><input type="file"></form>
    <img src="https://example.test/graphic.png" alt="External image" onload="init()">
    <script>init()</script>`);
  expect(preview).toContain('<a class="nav-item">External link</a>');
  expect(preview).toContain('alt="External image"');
  expect(preview).not.toMatch(/example\.test|onload|<script|<form|type="file"/);
  expect(preview).toContain("default-src 'none'");
  expect(preview).toContain("script-src 'none'");
  expect(mockupPreviewPolicy).toMatch(/; sandbox; frame-ancestors 'self'$/);
});

it('keeps safe document attributes used by CSS and locale settings', () => {
  const preview = mockupPreviewDocument(
    '<html lang="ar" dir="rtl" data-theme="dark" style="--spacing: 1rem"><head><title>Hidden tab title</title><style>html[data-theme="dark"] body.compact { color: white }</style></head><body class="compact" style="padding: var(--spacing)" onload="init()">Draft</body></html>',
  );
  expect(preview).toContain('<html lang="ar" dir="rtl" data-theme="dark" style="--spacing: 1rem">');
  expect(preview).toContain('<body class="compact" style="padding: var(--spacing)">');
  expect(preview).toMatch(
    /<style>html\[data-theme="dark"\] body\.compact .*<\/style><\/head><body/u,
  );
  expect(preview).not.toContain('onload');
  expect(preview).not.toContain('Hidden tab title');
});

it('bounds parser work as well as rendered document depth', () => {
  const nested = '<div>'.repeat(100);
  expect(() => mockupPreviewDocument(nested)).toThrow(/64 levels of nesting/);
  expect(() => mockupPreviewDocument('<div></div>'.repeat(4097))).toThrow(/4096 elements/);
});

// A tag the preview drops but the check misses is a screen the user reviews with
// a hole in it. The expectation comes from the rendered preview itself, so the
// check cannot fall behind a change to the sanitizer's allowlist.
it('reports exactly the elements the rendered preview drops', () => {
  const candidates = [
    ...['div', 'section', 'nav', 'header', 'table', 'figure', 'details', 'button', 'label'],
    ...['span', 'h1', 'ul', 'li', 'style', 'img', 'a', 'strong', 'blockquote'],
    ...['svg', 'canvas', 'picture', 'iframe', 'script', 'link', 'select', 'textarea'],
    ...['form', 'video', 'audio', 'object', 'embed', 'dialog', 'template', 'math'],
  ];
  let dropped = 0;
  for (const tag of candidates) {
    const html = `<!doctype html><html><body><${tag} class="probe"></${tag}></body></html>`;
    const removed = !mockupPreviewDocument(html).includes(`<${tag}`);
    if (removed) dropped++;
    expect({ tag, reported: mockupPreviewLosses(html).includes(`<${tag}>`) }).toEqual({
      tag,
      reported: removed,
    });
  }
  // Guard the guard: both outcomes must actually occur among the candidates.
  expect(dropped).toBeGreaterThan(0);
  expect(dropped).toBeLessThan(candidates.length);
});

it('reports a removed element once, not each of its children', () => {
  expect(
    mockupPreviewLosses('<svg viewBox="0 0 2 2"><g><circle r="1"/><path d="M0 0"/></g></svg>'),
  ).toEqual(['<svg>']);
});

it('reports resources and controls the preview cannot show', () => {
  expect(
    mockupPreviewLosses(`<!doctype html><html><head>
      <style>@import "theme.css"; .hero { background: url(https://example.test/a.png) }</style>
      </head><body>
      <img src="https://example.test/logo.png" alt="Logo">
      <div style="background-image: url('bg.png')"></div>
      <input type="text" placeholder="Search">
      </body></html>`),
  ).toEqual([
    'CSS url() or @import that is not a data: URL',
    '<img> with a src that is not a data: URL',
    '<input type="text">',
  ]);
});

it('accepts embedded graphics, inline styles and local controls', () => {
  expect(
    mockupPreviewLosses(`<!doctype html><html><head>
      <style>.hero { background: url("data:image/png;base64,AA==") }</style></head><body>
      <img src="data:image/svg+xml;base64,PHN2Zy8+" alt="Icon">
      <div style="background: url(data:image/png;base64,AA==)"></div>
      <div style="background: url( 'data:image/png;base64,AA==' )"></div>
      <input type="hidden" name="plan" value="pro">
      <details><summary>More</summary><label><input type="checkbox" checked>On</label></details>
      </body></html>`),
  ).toEqual([]);
});

it('checks what a removed wrapper keeps, since the sanitizer keeps its contents', () => {
  expect(
    mockupPreviewLosses(
      '<form><img src="https://example.test/a.png"><input type="Search"><input type="Checkbox"></form>',
    ),
  ).toEqual(['<form>', '<img> with a src that is not a data: URL', '<input type="search">']);
  // Each nested loss is named at once, so one refusal lists every fix.
  expect(mockupPreviewLosses('<form><canvas></canvas></form><embed><picture></picture>')).toEqual([
    '<form>',
    '<canvas>',
    '<embed>',
    '<picture>',
  ]);
});

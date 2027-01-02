import { expect, it } from 'vitest';
import { externalPageResources } from './preview-page-check.js';

it('finds what a single page would have to load, and nothing it may keep', () => {
  expect(
    externalPageResources(
      `<link rel="stylesheet" href="a.css"><script src='https://cdn.example/x.js'></script>
       <img src=photo.png><style>@import "b.css";</style>`,
    ).sort(),
  ).toEqual(['a.css', 'b.css', 'https://cdn.example/x.js', 'photo.png']);
  expect(
    externalPageResources(
      '<link rel="canonical" href="https://x.example"><img src="data:image/png;base64,AA"><a href="https://x.example">x</a><script>const s = 1</script>',
    ),
  ).toEqual([]);
});

it('reads tags the way a browser does', () => {
  expect(
    externalPageResources(
      `<!-- <img src="old.png"> --><img alt="a > b" SRC = 'a.png' src="twice.png"><IMG/src=b.png>
       <script>el.innerHTML = '<img src="' + data + '">'; // @import x.css</script>
       <object data="c.svg"></object><p>1 < 2 and <3</p>`,
    ),
  ).toEqual(['a.png', 'b.png', 'c.svg']);
});

// The check runs on the Server's event loop: a page built to make it slow would stop every project.
it.each(['<img ', '<img a="', "<img a='<", '<!--', '<script>', '<style>@import ', '<a =', '< '])(
  'stays fast on a page of nothing but %j',
  (part) => {
    const page = part.repeat(Math.ceil((5 * 1024 * 1024) / part.length));
    const start = performance.now();
    externalPageResources(page);
    expect(performance.now() - start).toBeLessThan(5_000);
  },
);

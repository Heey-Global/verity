// Finds what a single page would have to load. The page comes from an agent and is checked on
// the Server's event loop, so this reads it once from start to end: a pattern that looks ahead
// for the end of a tag could be made to read the rest of the file again for every tag.

/** The attribute through which each element loads something. */
const LOADS: Readonly<Record<string, string>> = {
  script: 'src',
  img: 'src',
  source: 'src',
  video: 'src',
  audio: 'src',
  iframe: 'src',
  embed: 'src',
  object: 'data',
  link: 'href',
};
/** Their content is text: markup in a script is a string, not an element. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);

const isSpace = (char: string | undefined) => char !== undefined && /\s/u.test(char);

interface Tag {
  name: string;
  attributes: Map<string, string>;
  end: number;
}

/** Reads the tag whose name starts at `at`. */
function readTag(html: string, at: number): Tag {
  let index = at;
  const take = (stop: (char: string) => boolean): string => {
    const start = index;
    while (index < html.length && !stop(html[index]!)) index++;
    return html.slice(start, index);
  };
  const skipSpace = () => take((char) => !isSpace(char));
  const name = take((char) => isSpace(char) || char === '/' || char === '>').toLowerCase();
  const attributes = new Map<string, string>();
  for (;;) {
    take((char) => !isSpace(char) && char !== '/');
    if (index >= html.length || html[index] === '>') break;
    // A stray `=` is part of the name, so every round moves on.
    const start = index++;
    take((char) => isSpace(char) || char === '/' || char === '>' || char === '=');
    const attribute = html.slice(start, index).toLowerCase();
    skipSpace();
    let value = '';
    if (html[index] === '=') {
      index++;
      skipSpace();
      const quote = html[index];
      if (quote === '"' || quote === "'") {
        index++;
        value = take((char) => char === quote);
        index++;
      } else value = take((char) => isSpace(char) || char === '>');
    }
    if (!attributes.has(attribute)) attributes.set(attribute, value);
  }
  return { name, attributes, end: index + 1 };
}

/** References a self-contained page cannot load, so it would open with holes in it. */
export function externalPageResources(html: string): string[] {
  const found = new Set<string>();
  const add = (reference: string) => {
    const target = reference.trim();
    if (target && !/^(?:data:|blob:|#|about:)/iu.test(target)) found.add(target.slice(0, 120));
  };
  let index = 0;
  while ((index = html.indexOf('<', index)) !== -1) {
    if (html.startsWith('<!--', index)) {
      const end = html.indexOf('-->', index + 4);
      if (end === -1) break;
      index = end + 3;
      continue;
    }
    if (!/[a-z]/iu.test(html[index + 1] ?? '')) {
      index++;
      continue;
    }
    const { name, attributes, end } = readTag(html, index + 1);
    index = end;
    const loads = Object.hasOwn(LOADS, name) ? attributes.get(LOADS[name]!) : undefined;
    // Of links, only a stylesheet or preload is loaded; `rel=canonical` is not.
    if (
      loads !== undefined &&
      (name !== 'link' || /stylesheet|preload/iu.test(attributes.get('rel') ?? ''))
    )
      add(loads);
    if (!RAW_TEXT.has(name)) continue;
    const close = new RegExp(`</${name}`, 'giu');
    close.lastIndex = index;
    const text = html.slice(index, close.exec(html)?.index ?? html.length);
    index += text.length;
    if (name === 'style')
      for (const [, target] of text.matchAll(/@import\s+(?:url\()?["']?([^"')\s;]+)/giu))
        add(target!);
  }
  return [...found];
}

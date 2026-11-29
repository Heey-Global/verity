import sanitizeHtml from 'sanitize-html';

export const MAX_HTML_MOCKUP_BYTES = 2 * 1024 * 1024;

const resourcePolicy = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  'media-src data:',
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export const mockupPreviewPolicy = `${resourcePolicy}; sandbox; frame-ancestors 'self'`;

export class MockupPreviewLimitError extends Error {}

const options: sanitizeHtml.IOptions = {
  nonTextTags: ['script', 'style', 'textarea', 'option', 'xmp', 'title', 'iframe'],
  allowedTags: [
    ...sanitizeHtml.defaults.allowedTags,
    'button',
    'details',
    'figure',
    'figcaption',
    'img',
    'input',
    'label',
    'style',
    'summary',
  ],
  allowedAttributes: {
    '*': ['class', 'id', 'style', 'role', 'aria-*', 'lang', 'dir', 'hidden', 'title', 'data-*'],
    img: ['src', 'alt', 'width', 'height'],
    label: ['for'],
    input: ['type', 'name', 'value', 'checked', 'disabled'],
    button: ['disabled', 'type'],
    details: ['name', 'open'],
  },
  allowedSchemes: ['data'],
  allowProtocolRelative: false,
  allowVulnerableTags: true, // Inline CSS runs under the document's resource policy.
  transformTags: {
    input: (_tag, attributes) =>
      attributes.type === 'checkbox' || attributes.type === 'radio'
        ? { tagName: 'input', attribs: attributes }
        : { tagName: 'span', attribs: {} },
  },
};

function documentAttributes(attributes: Record<string, string>): string {
  return Object.entries(attributes)
    .filter(([name]) => /^(?:class|id|lang|dir|style|data-[a-z0-9_.:-]+)$/u.test(name))
    .map(
      ([name, value]) =>
        ` ${name}="${value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}"`,
    )
    .join('');
}

/** Elements the preview rebuilds itself or that carry no visible content. */
const DOCUMENT_TAGS = new Set(['html', 'head', 'body', 'meta', 'title']);
const allowedTags = new Set(options.allowedTags || []);
const DATA_URL = /^\s*data:/iu;
/** A CSS resource the preview's policy refuses: `url()` that is not data, or `@import`. */
// The lookahead sits right after `url(`, so no backtracking of the leading
// space can make a quoted data URL look external.
const EXTERNAL_CSS = /url\((?!\s*['"]?\s*data:)|@import\b/iu;

/**
 * Renders the sanitized preview and lists what the sanitizer or the resource
 * policy would silently leave out. Both come from the same parse, so the list
 * cannot drift from what the preview actually removes.
 */
function renderMockupPreview(html: string): { preview: string; losses: string[] } {
  const losses = new Set<string>();
  // The sanitizer drops a disallowed tag but keeps what it contains, so the
  // checks below still apply inside it; only the outermost disallowed tag is
  // named, so an inline <svg> reads as one loss rather than one per shape.
  let removedDepth = 0;
  let tags = 0;
  const openTags: string[] = [];
  const headStyles: string[] = [];
  let htmlAttributes = '';
  let bodyAttributes = '';
  const content = sanitizeHtml(html, {
    ...options,
    onOpenTag: (tag, attribs) => {
      if (++tags > 4096) throw new MockupPreviewLimitError('HTML mockup exceeds 4096 elements');
      openTags.push(tag);
      if (openTags.length > 64)
        throw new MockupPreviewLimitError('HTML mockup exceeds 64 levels of nesting');
      if (removedDepth > 0) removedDepth++;
      else if (!allowedTags.has(tag) && !DOCUMENT_TAGS.has(tag)) {
        losses.add(`<${tag.slice(0, 40)}>`);
        removedDepth = 1;
      }
      if (tag === 'img' && attribs.src !== undefined && !DATA_URL.test(attribs.src))
        losses.add('<img> with a src that is not a data: URL');
      // The sanitizer turns every other input into an empty span; a hidden one
      // showed nothing anyway.
      const type = (attribs.type ?? 'text').trim().toLowerCase();
      if (tag === 'input' && type !== 'checkbox' && type !== 'radio' && type !== 'hidden')
        losses.add(`<input type="${type.slice(0, 40)}">`);
      if (attribs.style !== undefined && EXTERNAL_CSS.test(attribs.style))
        losses.add('CSS url() or @import that is not a data: URL');
    },
    onCloseTag: () => {
      openTags.pop();
      if (removedDepth > 0) removedDepth--;
    },
    exclusiveFilter: (frame) => {
      if (frame.tag === 'style' && EXTERNAL_CSS.test(frame.text))
        losses.add('CSS url() or @import that is not a data: URL');
      if (frame.tag !== 'style' || openTags.at(-1) !== 'head') return false;
      // Keep only stylesheet text in the trusted head. Prevent it from ending
      // the new raw-text element when parsed again by the browser.
      headStyles.push(
        `<style>${frame.text.replace(/<(?=\/style(?:[\s/>]|$))/giu, '\\3c ')}</style>`,
      );
      return true;
    },
    transformTags: {
      ...options.transformTags,
      html: (tagName, attribs) => {
        htmlAttributes = documentAttributes(attribs);
        return { tagName, attribs };
      },
      body: (tagName, attribs) => {
        bodyAttributes = documentAttributes(attribs);
        return { tagName, attribs };
      },
    },
  });
  const preview = `<!doctype html><html${htmlAttributes}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="${resourcePolicy}">${headStyles.join('')}</head><body${bodyAttributes}>${content}</body></html>`;
  return { preview, losses: [...losses] };
}

export function mockupPreviewDocument(html: string): string {
  return renderMockupPreview(html).preview;
}

/** What a newly presented mockup would lose in the preview; empty when nothing. */
export function mockupPreviewLosses(html: string): string[] {
  return renderMockupPreview(html).losses;
}

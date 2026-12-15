import { spellOutBidiControls } from './bidi.js';

/**
 * A request's fields in words, for a tool no summariser understands.
 *
 * Approval cards used to fall back to the request as pretty-printed JSON. That
 * shows everything, but as `"send_email": true` and `"due": "2026-12-28T00:00:00Z"`:
 * a person deciding on it has to read a data format first. This keeps the
 * promise of the JSON — every field, every value, nothing shortened — and drops
 * the format: names become words, booleans Yes/No, timestamps local time, lists
 * numbered items and nested objects indented groups.
 *
 * Runs on the inputs least likely to be well formed and inside render, so it
 * never throws (see `permissionInputText` for the same contract).
 */
export type ReadableValue =
  | { kind: 'text'; text: string; code: boolean }
  | { kind: 'list'; items: ReadableValue[] }
  | { kind: 'fields'; fields: ReadableField[] };

export interface ReadableField {
  label: string;
  value: ReadableValue;
}

export interface ReadableFieldsOptions {
  /** IANA zone for timestamps; the device's own when omitted. */
  timeZone?: string;
}

/** Fields whose value runs or addresses something verbatim, so it reads in code type. */
const CODE_FIELDS = new Set([
  'command',
  'cmd',
  'args',
  'argv',
  'script',
  'code',
  'path',
  'file',
  'filepath',
  'filename',
  'cwd',
  'url',
  'uri',
  'pattern',
  'glob',
  'regex',
  'query',
  'sql',
  'id',
]);

/** Abbreviations that read wrong in sentence case. */
const UPPER_WORDS = new Set([
  'id',
  'ids',
  'url',
  'urls',
  'uri',
  'api',
  'http',
  'https',
  'ip',
  'dns',
  'ssh',
  'sql',
  'json',
  'html',
  'pdf',
  'cli',
  'mcp',
  'ui',
]);

/** Deep enough for any real tool input; a deeper value is said to be deeper, not dropped silently. */
const MAX_DEPTH = 12;

const ISO_INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/u;

/** `secretAlias`, `send_email`, `max-results` → "Secret alias", "Send email", "Max results". */
export function readableLabel(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
    .split(/[\s_\-.]+/u)
    .filter((word) => word.length > 0)
    .map((word) => (UPPER_WORDS.has(word.toLowerCase()) ? word.toUpperCase() : word.toLowerCase()));
  if (words.length === 0) return spellOutBidiControls(key.length > 0 ? key : '(unnamed)');
  const first = words[0] ?? '';
  words[0] = first === first.toUpperCase() ? first : first.charAt(0).toUpperCase() + first.slice(1);
  return spellOutBidiControls(words.join(' '));
}

function localTime(value: string, timeZone: string | undefined): string | null {
  if (!ISO_INSTANT.test(value)) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat('en-GB', {
      ...(timeZone ? { timeZone } : {}),
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(date);
  } catch {
    return null;
  }
}

function text(value: string, code: boolean): ReadableValue {
  return { kind: 'text', text: spellOutBidiControls(value), code };
}

function readable(
  value: unknown,
  key: string | undefined,
  depth: number,
  seen: Set<object>,
  options: ReadableFieldsOptions,
): ReadableValue {
  const code = key !== undefined && CODE_FIELDS.has(key.toLowerCase().replace(/[_-]/gu, ''));
  if (value === null) return text('None', false);
  if (value === undefined) return text('Not set', false);
  if (typeof value === 'boolean') return text(value ? 'Yes' : 'No', false);
  if (typeof value === 'number' || typeof value === 'bigint') return text(String(value), code);
  if (typeof value === 'string') {
    if (value.length === 0) return text('Empty', false);
    const time = code ? null : localTime(value, options.timeZone);
    return time === null ? text(value, code) : text(time, false);
  }
  if (typeof value !== 'object') return text(`<${typeof value}>`, false);
  if (seen.has(value)) return text('(the same value as above)', false);
  if (depth >= MAX_DEPTH) return text('(nested too deeply to show)', false);
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length === 0) return text('None', false);
      return {
        kind: 'list',
        items: value.map((item) => readable(item, key, depth + 1, seen, options)),
      };
    }
    const fields = fieldsOf(value as Record<string, unknown>, depth + 1, seen, options);
    return fields.length === 0 ? text('Empty', false) : { kind: 'fields', fields };
  } finally {
    seen.delete(value);
  }
}

function fieldsOf(
  record: Record<string, unknown>,
  depth: number,
  seen: Set<object>,
  options: ReadableFieldsOptions,
): ReadableField[] {
  return Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .map((key) => ({
      label: readableLabel(key),
      value: readable(record[key], key, depth, seen, options),
    }));
}

export function readableFields(
  input: unknown,
  options: ReadableFieldsOptions = {},
): ReadableField[] {
  try {
    if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
      const fields = fieldsOf(input as Record<string, unknown>, 0, new Set([input]), options);
      return fields.length > 0 ? fields : [{ label: 'Request', value: text('No details', false) }];
    }
    return [{ label: 'Request', value: readable(input, undefined, 0, new Set(), options) }];
  } catch {
    // A getter or Proxy that throws: say so rather than lose the card.
    return [{ label: 'Request', value: text('This request cannot be displayed.', false) }];
  }
}

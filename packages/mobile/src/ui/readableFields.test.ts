import { describe, expect, it } from 'vitest';

import { readableFields, readableLabel } from './readableFields.js';

describe('readableLabel', () => {
  it('turns field names into words', () => {
    expect(readableLabel('secretAlias')).toBe('Secret alias');
    expect(readableLabel('send_email')).toBe('Send email');
    expect(readableLabel('targetSessionId')).toBe('Target session ID');
    expect(readableLabel('apiURL')).toBe('API URL');
  });
});

describe('readableFields', () => {
  const zone = { timeZone: 'Europe/Berlin' };

  it('reads every field without JSON syntax', () => {
    const fields = readableFields(
      {
        customer: 'cus_4821',
        amount: 1250,
        sendEmail: true,
        due: '2026-12-28T09:30:00Z',
        lineItems: ['Consulting', 'Travel'],
        delivery: { recipient: 'books@example.com', copy: false },
        notes: null,
      },
      zone,
    );
    expect(fields.map((field) => field.label)).toEqual([
      'Customer',
      'Amount',
      'Send email',
      'Due',
      'Line items',
      'Delivery',
      'Notes',
    ]);
    expect(fields[2]?.value).toEqual({ kind: 'text', text: 'Yes', code: false });
    expect(fields[3]?.value).toEqual({ kind: 'text', text: '28 Dec 2026, 10:30', code: false });
    expect(fields[4]?.value).toMatchObject({
      kind: 'list',
      items: [{ text: 'Consulting' }, { text: 'Travel' }],
    });
    expect(fields[5]?.value).toMatchObject({
      kind: 'fields',
      fields: [
        { label: 'Recipient', value: { text: 'books@example.com' } },
        { label: 'Copy', value: { text: 'No' } },
      ],
    });
    expect(fields[6]?.value).toMatchObject({ text: 'None' });
    // Nothing of the raw format survives anywhere in the output.
    expect(JSON.stringify(fields)).not.toMatch(/\\"|\{\\|sendEmail/u);
  });

  it('keeps long values whole and commands verbatim', () => {
    const long = 'x'.repeat(5000);
    const fields = readableFields({ command: 'rm -rf build && npm ci', summary: long });
    expect(fields[0]?.value).toEqual({ kind: 'text', text: 'rm -rf build && npm ci', code: true });
    expect(fields[1]?.value).toEqual({ kind: 'text', text: long, code: false });
  });

  it('spells out bidi controls in names and values', () => {
    const fields = readableFields({ 'na‮me': 'va‮lue' });
    expect(fields[0]?.label).toContain('<U+202E>');
    expect(fields[0]?.value).toMatchObject({ text: 'va<U+202E>lue' });
  });

  it('never throws, whatever arrives', () => {
    const circular: Record<string, unknown> = { name: 'loop' };
    circular.self = circular;
    expect(readableFields(circular)[1]?.value).toMatchObject({ text: '(the same value as above)' });
    const hostile = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error('no');
        },
      },
    );
    expect(readableFields(hostile)).toEqual([
      {
        label: 'Request',
        value: { kind: 'text', text: 'This request cannot be displayed.', code: false },
      },
    ]);
    expect(readableFields('plain')).toEqual([
      { label: 'Request', value: { kind: 'text', text: 'plain', code: false } },
    ]);
    expect(readableFields({})[0]?.value).toMatchObject({ text: 'No details' });
    expect(readableFields({ big: 10n })[0]?.value).toMatchObject({ text: '10' });
  });

  it('repeats a shared value that is not a cycle', () => {
    const shared = { host: 'example.com' };
    const fields = readableFields({ a: shared, b: shared });
    expect(fields[1]?.value).toMatchObject({ kind: 'fields' });
  });
});

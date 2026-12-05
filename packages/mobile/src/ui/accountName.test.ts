import { describe, expect, it } from 'vitest';
import { accountDisplayName } from './accountName.js';

describe('accountDisplayName', () => {
  // Two unnamed accounts of one provider side by side must not both read
  // "Claude": a pick, a limit or a usage figure would point at either.
  it('tells unnamed accounts of one provider apart by their id', () => {
    const first = { id: '3f2a9c1e-0000-4000-8000-000000000001', label: null };
    const second = { id: '7b10d4aa-0000-4000-8000-000000000002', label: null };
    expect(accountDisplayName(first, 'Claude', true)).toBe('Claude (3f2a)');
    expect(accountDisplayName(second, 'Claude', true)).toBe('Claude (7b10)');
  });

  it('keeps a name of its own, and the provider alone for a single account', () => {
    expect(accountDisplayName({ id: '3f2a', label: 'Max 20x' }, 'Claude', true)).toBe('Max 20x');
    expect(accountDisplayName({ id: '3f2a9c1e', label: null }, 'Claude', false)).toBe('Claude');
    expect(accountDisplayName({ label: null }, 'Claude', true)).toBe('Claude');
    // An older server sends no label at all; it reads as having none.
    expect(accountDisplayName({ id: '3f2a9c1e' }, 'Claude', false)).toBe('Claude');
  });

  // Own or shared, an OpenCode provider reads as itself, not as "OpenCode":
  // the shared access and a person's own key must be told apart everywhere.
  it('calls an OpenCode provider after its host', () => {
    const shared = { id: 'a', label: null, baseUrl: 'https://openrouter.ai/api/v1' };
    expect(accountDisplayName(shared, 'OpenCode', false)).toBe('openrouter.ai');
    expect(
      accountDisplayName(
        { ...shared, baseUrl: 'https://api.example.com:8443/v1' },
        'OpenCode',
        false,
      ),
    ).toBe('example.com');
    expect(accountDisplayName({ ...shared, label: 'Team key' }, 'OpenCode', false)).toBe(
      'Team key',
    );
    expect(accountDisplayName({ ...shared, baseUrl: null }, 'OpenCode', false)).toBe('OpenCode');
  });
});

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
});

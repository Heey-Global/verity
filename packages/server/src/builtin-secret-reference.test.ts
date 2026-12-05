import { describe, expect, it } from 'vitest';

import {
  assertBrokeredDopplerBinding,
  brokeredDopplerBindingId,
  brokeredDopplerSnapshotApplies,
  brokeredSecretSource,
  currentDopplerGrantBindingIds,
  brokeredGrantBindingApplies,
  parseBrokeredDopplerBinding,
} from './brokered-doppler-binding.js';
import { referencedSnapshot } from './brokered-http-tool.js';
import {
  resolveSecretReference,
  secretReferenceNames,
  type ProjectBuiltinSecret,
  type ProjectDopplerBinding,
} from './doppler-secret-reference.js';
import { builtinSecretSources } from './project-secret-sources.js';

const doppler: ProjectDopplerBinding = {
  id: 'b1',
  connectionId: 'platform',
  dopplerProject: 'portal',
  dopplerConfig: 'prd',
  isDefault: true,
};
const [apiKey] = builtinSecretSources([
  {
    id: 'sec_1',
    name: 'API_KEY',
    version: 1,
    owner: { kind: 'project', projectId: 'p1' },
    usage: 'code',
  },
]) as [ProjectBuiltinSecret];
const rotated: ProjectBuiltinSecret = { ...apiKey, version: 2 };

describe('resolving a reference against built-in secrets (ADR 0035)', () => {
  it('prefers a built-in secret for a bare name and leaves the full form to Doppler', () => {
    expect(resolveSecretReference([doppler, apiKey], 'API_KEY')).toEqual({
      builtin: apiKey,
      name: 'API_KEY',
    });
    expect(resolveSecretReference([doppler, apiKey], 'OTHER')).toEqual({
      binding: doppler,
      name: 'OTHER',
    });
    expect(resolveSecretReference([doppler, apiKey], 'portal/prd/API_KEY')).toEqual({
      binding: doppler,
      name: 'API_KEY',
    });
  });

  it('resolves built-in secrets in a project without any Doppler binding', () => {
    expect(resolveSecretReference([apiKey], 'API_KEY').builtin).toBe(apiKey);
    expect(() => resolveSecretReference([apiKey], 'OTHER')).toThrow(
      'This project has no Doppler binding.',
    );
  });

  // Falling through would hand the agent a Doppler secret of the same name: a value
  // nobody approved under that name, chosen only because the right one was refused.
  it('refuses a built-in secret agents cannot use instead of falling back to Doppler', () => {
    const [personal] = builtinSecretSources([
      {
        id: 'sec_2',
        name: 'API_KEY',
        version: 1,
        owner: { kind: 'person', personId: 'u1' },
        usage: 'owner',
      },
    ]);
    expect(personal?.usable).toBe(false);
    expect(() => resolveSecretReference([doppler, personal!], 'API_KEY')).toThrow(
      'Secret `API_KEY` is stored in Verity for a single person; agents cannot use it.',
    );
    // Listing the Doppler name would offer the agent a reference that always fails.
    expect(
      secretReferenceNames([{ binding: doppler, names: ['API_KEY', 'DB_URL'] }], [personal!]),
    ).toEqual(['DB_URL']);
    // A rule this code does not know keeps the secret from agents.
    const [unknown] = builtinSecretSources([
      {
        id: 'sec_3',
        name: 'NEW_RULE',
        version: 1,
        owner: { kind: 'project', projectId: 'p1' },
        usage: 'admins' as never,
      },
    ]);
    expect(unknown?.usable).toBe(false);
  });

  it('lists built-in names first and a shadowed default-binding name once', () => {
    expect(
      secretReferenceNames(
        [
          { binding: doppler, names: ['API_KEY', 'DB_URL'] },
          { binding: { ...doppler, id: 'b2', dopplerConfig: 'stg', isDefault: false }, names: [] },
        ],
        [apiKey],
      ),
    ).toEqual(['API_KEY', 'DB_URL']);
  });
});

describe('approvals bound to a built-in secret version', () => {
  it('binds the secret id and version, and survives a round trip through storage', () => {
    const snapshot = referencedSnapshot([doppler, apiKey], ['API_KEY', 'DB_URL']);
    expect(snapshot.bindings).toContainEqual({
      bindingId: 'safe-secret:sec_1',
      storage: 'builtin',
      secretId: 'sec_1',
      name: 'API_KEY',
      version: 1,
    });
    expect(parseBrokeredDopplerBinding(JSON.stringify(snapshot))).toEqual(snapshot);
  });

  // A grant for one value must not carry over to the next: the person approved the
  // value they knew to be stored, not whatever replaces it later.
  it('ends exact approvals and standing grants when the value is replaced', () => {
    const approved = referencedSnapshot([apiKey], ['API_KEY']);
    expect(brokeredDopplerSnapshotApplies(approved, [apiKey])).toBe(true);
    expect(brokeredDopplerSnapshotApplies(approved, [rotated])).toBe(false);
    expect(brokeredDopplerSnapshotApplies(approved, [])).toBe(false);
    expect(() =>
      assertBrokeredDopplerBinding(referencedSnapshot([rotated], ['API_KEY']), approved),
    ).toThrow('changed after approval');

    const grantId = brokeredDopplerBindingId(approved);
    expect(grantId).toBe('safe-secret:sec_1@v1');
    expect(brokeredGrantBindingApplies(grantId, currentDopplerGrantBindingIds([apiKey]))).toBe(
      true,
    );
    expect(brokeredGrantBindingApplies(grantId, currentDopplerGrantBindingIds([rotated]))).toBe(
      false,
    );
  });

  it('keeps a mixed grant only while both of its sources are unchanged', () => {
    const approved = referencedSnapshot([doppler, apiKey], ['API_KEY', 'DB_URL']);
    const grantId = brokeredDopplerBindingId(approved);
    expect(
      brokeredGrantBindingApplies(grantId, currentDopplerGrantBindingIds([doppler, apiKey])),
    ).toBe(true);
    expect(
      brokeredGrantBindingApplies(grantId, currentDopplerGrantBindingIds([doppler, rotated])),
    ).toBe(false);
    expect(brokeredGrantBindingApplies(grantId, currentDopplerGrantBindingIds([apiKey]))).toBe(
      false,
    );
  });

  it('tells the approval card which sources the secrets come from', () => {
    expect(brokeredSecretSource(referencedSnapshot([apiKey], ['API_KEY']))).toEqual({
      project: '',
      config: '',
      builtin: true,
    });
    expect(
      brokeredSecretSource(referencedSnapshot([doppler, apiKey], ['API_KEY', 'DB_URL'])),
    ).toEqual({ project: 'portal', config: 'prd', builtin: true });
    // Doppler alone reads exactly as before built-in secrets existed.
    expect(brokeredSecretSource(referencedSnapshot([doppler], ['DB_URL']))).toEqual({
      project: 'portal',
      config: 'prd',
    });
  });

  it('refuses a stored snapshot whose id does not name its secret', () => {
    const snapshot = referencedSnapshot([apiKey], ['API_KEY']);
    const forged = JSON.stringify({
      bindings: [{ ...snapshot.bindings[0], bindingId: 'safe-secret:sec_9' }],
    });
    expect(() => parseBrokeredDopplerBinding(forged)).toThrow();
  });
});

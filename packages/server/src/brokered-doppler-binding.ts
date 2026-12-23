import { dopplerBindingGrantId, LEGACY_DOPPLER_CONNECTION_ID } from '@verity/store';
import { z } from 'zod';

import {
  BUILTIN_SOURCE_PREFIX,
  isBuiltinSource,
  type ApprovedBuiltinSecret,
  type ApprovedDopplerBinding,
  type ProjectSecretSource,
} from './doppler-secret-reference.js';

const bindingSchema = z
  .object({
    bindingId: z.string().min(1),
    connectionId: z.string().trim().min(1),
    tokenRevision: z.string().uuid().optional(),
    includesBareReference: z.literal(true).optional(),
    dopplerProject: z.string().trim().min(1),
    dopplerConfig: z.string().trim().min(1),
  })
  .strict();
/** A built-in secret at the version that was approved (ADR 0035). A new value is a new
 *  version, so an approval never carries over to a value nobody has seen it for. */
const builtinSchema = z
  .object({
    bindingId: z.string().startsWith(BUILTIN_SOURCE_PREFIX),
    storage: z.literal('builtin'),
    secretId: z.string().min(1),
    name: z.string().min(1),
    version: z.number().int().positive(),
  })
  .strict()
  .refine((entry) => entry.bindingId === `${BUILTIN_SOURCE_PREFIX}${entry.secretId}`);
const snapshotSchema = z
  .object({
    bindings: z
      .array(z.union([bindingSchema, builtinSchema]))
      .min(1)
      .max(16),
    /** The references a command receives as their value (ADR 0036), sorted; absent when
     *  none, so an approval of a call without plaintext keeps its earlier form. */
    plaintext: z.array(z.string().min(1)).min(1).max(16).optional(),
  })
  .strict()
  .refine(
    ({ plaintext }) =>
      plaintext === undefined || plaintext.every((ref, i) => i === 0 || plaintext[i - 1]! < ref),
  );

/** What an approval of a secret tool call is bound to (ADR 0031, ADR 0035, ADR 0036): the
 *  Doppler bindings and built-in secrets that call reads from, and which of its secrets
 *  a command receives in plaintext. */
export type BrokeredDopplerBinding = z.infer<typeof snapshotSchema>;
type SnapshotEntry = BrokeredDopplerBinding['bindings'][number];
type DopplerEntry = z.infer<typeof bindingSchema>;
type BuiltinEntry = z.infer<typeof builtinSchema>;
type EntryIdentity = Omit<DopplerEntry, 'bindingId'> | Omit<BuiltinEntry, 'bindingId'>;

function isBuiltinEntry<Entry extends SnapshotEntry | EntryIdentity>(
  entry: Entry,
): entry is Extract<Entry, { storage: 'builtin' }> {
  return 'storage' in entry && entry.storage === 'builtin';
}

/** The grant id of one built-in secret version. */
export function builtinGrantId(secret: { secretId: string; version: number }): string {
  return `${builtinGrantIdPrefix(secret.secretId)}${String(secret.version)}`;
}

/** Every version's grant ID starts with this, followed by the version number. */
export function builtinGrantIdPrefix(secretId: string): string {
  return `${BUILTIN_SOURCE_PREFIX}${secretId}@v`;
}

export function brokeredDopplerSnapshot(
  bindings: readonly (ApprovedDopplerBinding | ApprovedBuiltinSecret)[],
  plaintext: readonly string[] = [],
): BrokeredDopplerBinding {
  const sorted = [...new Set(plaintext)].sort();
  return snapshotSchema.parse({ bindings, ...(sorted.length === 0 ? {} : { plaintext: sorted }) });
}

/** The references an approval lets a command receive in plaintext (ADR 0036). */
export function snapshotPlaintext(snapshot: BrokeredDopplerBinding | undefined): readonly string[] {
  return snapshot?.plaintext ?? [];
}

/** Whether a call may be covered by, and may create, a reusable grant: a secret tool.
 *  A plaintext call is covered only by a session grant for exactly its plaintext set,
 *  which the grant store keys on; a plain grant never covers it. */
export function reusableSecretConsent(toolName: string): boolean {
  return toolName === 'verity_http_request' || toolName === 'verity_secret_run';
}

/** Whether an approval's snapshot string lets a command receive plaintext. Such an
 *  approval is confirmed by the app that showed the warning and reaches at most the
 *  approving session, for exactly the same plaintext set (ADR 0036 Amendment 1). */
export function snapshotHasPlaintext(snapshot: string | undefined): boolean {
  return (
    snapshot !== undefined && snapshotPlaintext(tryParseBrokeredDopplerBinding(snapshot)).length > 0
  );
}

/** Obsolete receipts without a binding row ID must be submitted again. */
export function parseBrokeredDopplerBinding(snapshot: string): BrokeredDopplerBinding {
  return snapshotSchema.parse(JSON.parse(snapshot));
}

export function tryParseBrokeredDopplerBinding(
  snapshot: string,
): BrokeredDopplerBinding | undefined {
  try {
    return parseBrokeredDopplerBinding(snapshot);
  } catch {
    return undefined;
  }
}

/** The pre-0242 authority for the same migrated source, for denial and replay checks only. */
export function legacyDopplerApprovalSnapshot(
  snapshot: string,
  options?: { includeRotated?: boolean },
): string | undefined {
  const current = tryParseBrokeredDopplerBinding(snapshot);
  const binding = current?.bindings[0];
  // An approval from before plaintext approvals never covers plaintext.
  if (
    current?.bindings.length !== 1 ||
    current.plaintext !== undefined ||
    binding === undefined ||
    isBuiltinEntry(binding) ||
    binding?.connectionId !== LEGACY_DOPPLER_CONNECTION_ID ||
    (binding.tokenRevision !== undefined && options?.includeRotated !== true)
  )
    return undefined;
  return JSON.stringify({
    dopplerProject: binding.dopplerProject,
    dopplerConfig: binding.dopplerConfig,
  });
}

/**
 * The id grants are kept under. A call reading one binding uses that binding's id,
 * so a grant for `API_KEY` in one config never covers `billing/dev/API_KEY` in
 * another; a call reading several uses an id for exactly that set.
 */
export function brokeredDopplerBindingId(snapshot: { bindings: readonly EntryIdentity[] }): string {
  const ids = [
    ...new Set(
      snapshot.bindings.map((binding) => {
        if (isBuiltinEntry(binding)) return builtinGrantId(binding);
        const id = dopplerBindingGrantId(binding);
        return snapshot.bindings.length > 1 && binding.includesBareReference
          ? defaultDopplerGrantMember(id)
          : id;
      }),
    ),
  ].sort();
  if (ids.length === 1) return ids[0]!;
  return `${BINDING_SET_PREFIX}${ids.join(',')}`;
}

const BINDING_SET_PREFIX = 'project-doppler-set:';

export function defaultDopplerGrantMember(bindingId: string): string {
  return `default:${bindingId}`;
}

function brokeredDopplerApplicabilityId(snapshot: BrokeredDopplerBinding): string {
  const bindingId = brokeredDopplerBindingId(snapshot);
  const only = snapshot.bindings.length === 1 ? snapshot.bindings[0] : undefined;
  return only !== undefined && !isBuiltinEntry(only) && only.includesBareReference
    ? defaultDopplerGrantMember(bindingId)
    : bindingId;
}

/** Grant ids the project's current sources still honour. A built-in secret counts at its
 *  current version and only while agents may use it. */
export function currentDopplerGrantBindingIds(
  bindings: readonly ProjectSecretSource[],
): ReadonlySet<string> {
  return new Set(
    bindings.flatMap((binding) => {
      if (isBuiltinSource(binding))
        return binding.usable
          ? [builtinGrantId({ secretId: binding.secretId, version: binding.version })]
          : [];
      const id = dopplerBindingGrantId(binding);
      return binding.isDefault ? [id, defaultDopplerGrantMember(id)] : [id];
    }),
  );
}

export function brokeredGrantBindingMembers(bindingId: string): string[] {
  return bindingId.startsWith(BINDING_SET_PREFIX)
    ? bindingId.slice(BINDING_SET_PREFIX.length).split(',')
    : [bindingId];
}

/**
 * Whether a grant's binding id still names bindings of the project, given the ids
 * of its current bindings. A set id lists its members, so it applies only while
 * every one of them is still bound.
 */
export function brokeredGrantBindingApplies(
  bindingId: string,
  current: ReadonlySet<string>,
): boolean {
  if (!bindingId.startsWith(BINDING_SET_PREFIX)) return current.has(bindingId);
  const members = brokeredGrantBindingMembers(bindingId);
  return members.length > 1 && members.every((member) => current.has(member));
}

export function brokeredDopplerSnapshotApplies(
  approved: BrokeredDopplerBinding,
  bindings: readonly ProjectSecretSource[],
): boolean {
  const ids = new Set(approved.bindings.map(({ bindingId }) => bindingId));
  const current = bindings.filter(({ id }) => ids.has(id));
  return (
    current.length === ids.size &&
    brokeredGrantBindingApplies(
      brokeredDopplerApplicabilityId(approved),
      currentDopplerGrantBindingIds(current),
    )
  );
}

/** Key and binding order carry no meaning; only the bound sources do. */
function canonicalSnapshot(snapshot: BrokeredDopplerBinding): string {
  const { bindings, plaintext } = snapshotSchema.parse(snapshot);
  const sorted = [...bindings].sort((a, b) =>
    a.bindingId < b.bindingId ? -1 : a.bindingId > b.bindingId ? 1 : 0,
  );
  // A different plaintext set is a different approval: a destination removed since then
  // would otherwise send a value the person approved as a placeholder.
  return JSON.stringify(plaintext === undefined ? sorted : { bindings: sorted, plaintext });
}

export function assertBrokeredDopplerBinding(
  current: BrokeredDopplerBinding | undefined,
  approved: BrokeredDopplerBinding | undefined,
): asserts current is BrokeredDopplerBinding {
  if (current === undefined) throw new Error('project Doppler binding is unavailable');
  if (approved !== undefined && canonicalSnapshot(current) !== canonicalSnapshot(approved)) {
    throw new Error('Doppler access changed after approval; submit the operation again');
  }
}

/**
 * For a command about to run: the same sources as approved, and plaintext only for
 * secrets the approval named as plaintext (ADR 0036). Fewer is fine, since a secret that
 * gained a destination since then goes out as a placeholder instead.
 */
export function assertApprovedPlaintext(
  current: BrokeredDopplerBinding | undefined,
  approved: BrokeredDopplerBinding | undefined,
): asserts current is BrokeredDopplerBinding {
  if (current === undefined || approved === undefined)
    return assertBrokeredDopplerBinding(current, approved);
  assertBrokeredDopplerBinding({ bindings: current.bindings }, { bindings: approved.bindings });
  const allowed = new Set(snapshotPlaintext(approved));
  if (snapshotPlaintext(current).some((reference) => !allowed.has(reference)))
    throw new Error(
      'A secret would go out in plaintext although the approval did not allow that, for ' +
        'example because it lost its destinations. Nothing ran and no secret value was ' +
        'exposed; submit the command again.',
    );
}

/**
 * Where an approval card says the secrets come from. One binding reads as its
 * project and config; several are listed as `project/config` with no config of
 * their own, which the card renders as the list alone. `builtin` says that secrets
 * stored in Verity are among them; with no binding, project and config stay empty.
 */
export function brokeredSecretSource(snapshot: BrokeredDopplerBinding): {
  project: string;
  config: string;
  builtin?: true;
} {
  const doppler = snapshot.bindings.filter(
    (entry): entry is DopplerEntry => !isBuiltinEntry(entry),
  );
  const builtin = doppler.length < snapshot.bindings.length ? { builtin: true as const } : {};
  const [only, ...rest] = doppler;
  if (only !== undefined && rest.length === 0)
    return { project: only.dopplerProject, config: only.dopplerConfig, ...builtin };
  return {
    project: doppler.map((b) => `${b.dopplerProject}/${b.dopplerConfig}`).join(', '),
    config: '',
    ...builtin,
  };
}

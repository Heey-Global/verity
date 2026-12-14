import { createHash } from 'node:crypto';
import {
  DEVICE_APPROVAL_CLOCK_SKEW_SECONDS,
  brokeredHttpRequestAliases,
  brokeredHttpRequestSchema,
  canonicalJson,
  cliApprovalSecrets,
  devServerApprovalSecrets,
  deviceApprovalRequestPreimage,
  managedDevServerApprovalRequestSchema,
  httpApprovalSecrets,
  secretApprovalCardSchema,
  secretApprovalNeedsDevice,
  trustedCliRequestSchema,
  type DeviceSignedApproval,
  type SecretApprovalCard,
  type SecretApprovalEntry,
  type SecretProtection,
} from '@verity/secret-contracts';
import type { EventStore } from '@verity/store';

import { resolveSecretReference, type ProjectSecretSource } from './doppler-secret-reference.js';
import { DopplerSecretResolutionError } from './doppler-secret-resolver.js';
import type { SecretDestinationPolicy } from './secret-destination-policy.js';
import { secretRunDelivery, type SecretDeliveryEntry } from './secret-run-delivery.js';

/**
 * Device-signed approvals of protected secrets (ADR 0038) on the Server's side: what a
 * card tells the app about the built-in secrets it names, the check of a decision, and
 * the signed statement held between that decision and the run it allows.
 *
 * None of this is the security boundary. The Safe checks every signature against its own
 * registry and records; the Server only refuses early, with a message the app can show,
 * what the Safe would refuse anyway.
 */

/** The keys the Server adds to a card's input; none of them is part of the request. */
const PRESENTATION_KEYS = ['secretDestination', 'secretDelivery', 'secretApproval'] as const;

export function cardRequest(input: unknown): Record<string, unknown> {
  const request = { ...(input as Record<string, unknown>) };
  for (const key of PRESENTATION_KEYS) delete request[key];
  return request;
}

/** The name a managed dev server's start goes by where a card's tool would (ADR 0038). */
export const MANAGED_DEV_SERVER_APPROVAL = 'managed_dev_server';

function aliasesOf(toolName: string, request: unknown): string[] | undefined {
  if (toolName === MANAGED_DEV_SERVER_APPROVAL) {
    const parsed = managedDevServerApprovalRequestSchema.safeParse(request);
    return parsed.success
      ? parsed.data.secretBindings.map((binding) => binding.secretAlias)
      : undefined;
  }
  if (toolName === 'verity_http_request') {
    const parsed = brokeredHttpRequestSchema.safeParse(request);
    return parsed.success ? [...brokeredHttpRequestAliases(parsed.data)] : undefined;
  }
  if (toolName === 'verity_secret_run') {
    const parsed = trustedCliRequestSchema.safeParse(request);
    return parsed.success ? parsed.data.secrets.map((secret) => secret.secretAlias) : undefined;
  }
  return undefined;
}

/** The Safe's fingerprint of a stored value: SHA-256 of its ciphertext's canonical JSON. */
export function storedValueSha256(value: { keyId: string; nonce: string; ciphertext: string }) {
  const { keyId, nonce, ciphertext } = value;
  return createHash('sha256').update(canonicalJson({ keyId, nonce, ciphertext })).digest('hex');
}

export interface SignedSecretApprovalDeps {
  store: Pick<EventStore, 'safeSecrets'>;
  getProjectBindings: (projectId: string) => Promise<readonly ProjectSecretSource[]>;
  /** The Safe's protection state of one secret, read from the Safe itself. */
  protectionOf: (ownerProjectId: string, secretId: string) => Promise<SecretProtection>;
  /** Where each secret of a command goes, which a `cli` statement signs. */
  destinations: Pick<SecretDestinationPolicy, 'destinationsOf'>;
  now?: () => number;
}

/** The built-in secret an alias names; none for Doppler or a reference to nothing. */
function builtinOf(sources: readonly ProjectSecretSource[], alias: string) {
  try {
    return resolveSecretReference(sources, alias).builtin;
  } catch (error) {
    // Its run fails on its own; the other secrets of the request still count.
    if (error instanceof DopplerSecretResolutionError) return undefined;
    throw error;
  }
}

/** The Safe did not say whether a secret is protected. */
class SecretProtectionUnknownError extends Error {}

/**
 * The card's `secretApproval` for a request, or undefined when it names no built-in
 * secret or cannot be read. Doppler references are left out: they cannot be protected.
 */
export async function secretApprovalCard(
  deps: Omit<SignedSecretApprovalDeps, 'destinations'>,
  projectId: string,
  toolName: string,
  request: unknown,
): Promise<SecretApprovalCard | undefined> {
  const aliases = aliasesOf(toolName, request);
  if (aliases === undefined) return undefined;
  const sources = await deps.getProjectBindings(projectId);
  const secrets: SecretApprovalEntry[] = [];
  for (const alias of new Set(aliases)) {
    const builtin = builtinOf(sources, alias);
    if (builtin === undefined) continue;
    // A shared secret is owned, fingerprinted and protected in its home project.
    const secret = await deps.store.safeSecrets.getAvailable(projectId, builtin.secretId);
    // Gone or no longer shared: its use fails anyway, and the others still count.
    if (secret === undefined) continue;
    let protection: SecretProtection;
    try {
      protection = await deps.protectionOf(secret.projectId, secret.id);
    } catch (cause) {
      throw new SecretProtectionUnknownError('secret protection unknown', { cause });
    }
    secrets.push({
      alias,
      secretId: secret.id,
      version: secret.version,
      ownerProjectId: secret.projectId,
      valueSha256: storedValueSha256(secret),
      protection,
    });
  }
  if (secrets.length === 0) return undefined;
  // What the app parses. A card it would refuse is not written, and a decision on it
  // treats its protection as unknown.
  const card = secretApprovalCardSchema.safeParse({ projectId, secrets });
  if (!card.success) throw new SecretProtectionUnknownError('secret approval card invalid');
  return card.data;
}

export type SignedDecisionCheck =
  { ok: true } | { ok: false; status: 400 | 409; code: string; error: string };

const refused = (status: 400 | 409, code: string, error: string): SignedDecisionCheck => ({
  ok: false,
  status,
  code,
  error,
});

/**
 * Whether an allow may decide a card: a protected secret needs a statement for exactly
 * this request, allowed once and unedited. The card is derived again from the request,
 * so a stale or forged `secretApproval` in the event changes nothing.
 */
export async function checkSignedDecision(
  deps: SignedSecretApprovalDeps,
  input: {
    projectId: string;
    toolName: string;
    request: unknown;
    approval: DeviceSignedApproval | undefined;
    scope: string | undefined;
    edited: boolean;
  },
): Promise<SignedDecisionCheck> {
  let card: SecretApprovalCard | undefined;
  let unknown = false;
  try {
    card = await secretApprovalCard(deps, input.projectId, input.toolName, input.request);
  } catch {
    // Without the Safe's or the store's answer the Server cannot tell. Once is still
    // fine: the Safe refuses an unsigned use of a protected secret when the run reaches
    // it. A standing grant is not, since a protected secret could never use it.
    unknown = true;
  }
  if (
    unknown &&
    (input.approval !== undefined || (input.scope !== undefined && input.scope !== 'once'))
  )
    return refused(
      409,
      'secret_protection_unknown',
      'Could not read whether this secret is protected. Allow it once, or try again.',
    );
  const needed = card !== undefined && secretApprovalNeedsDevice(card);
  if (!needed && input.approval === undefined) return { ok: true };
  if (input.scope !== undefined && input.scope !== 'once')
    return refused(400, 'device_approval_once_only', 'A protected secret is allowed once only.');
  // The Safe signs and serves a protected request only when it holds every secret.
  let mixed: boolean;
  try {
    mixed = needed && (await namesDoppler(deps, input.projectId, input.toolName, input.request));
  } catch {
    return refused(
      409,
      'secret_protection_unknown',
      'Could not read whether this secret is protected. Try again.',
    );
  }
  if (mixed)
    return refused(
      409,
      'device_approval_mixed',
      'A protected secret can only share a request with other secrets stored in Verity. Nothing ran.',
    );
  // A reference to nothing, or a stored secret no longer available: nothing to sign for.
  const described = new Set(card?.secrets.map((secret) => secret.alias));
  if (needed && (aliasesOf(input.toolName, input.request) ?? []).some((a) => !described.has(a)))
    return refused(
      409,
      'secret_unavailable',
      'A secret this request names is not available. Nothing ran.',
    );
  if (input.edited)
    return refused(400, 'device_approval_edited', 'A signed approval covers the shown request.');
  if (input.approval === undefined)
    return refused(
      409,
      'device_approval_required',
      'Approve this request in the Verity app on your approval device. Nothing ran.',
    );
  const now = (deps.now ?? Date.now)();
  if (Date.parse(input.approval.statement.expiresAt) <= now)
    return refused(409, 'device_approval_expired', 'The approval expired. Nothing ran.');
  // The Safe allows the same skew; a later start would also be held for longer.
  if (
    Date.parse(input.approval.statement.issuedAt) >
    now + DEVICE_APPROVAL_CLOCK_SKEW_SECONDS * 1000
  )
    return refused(
      409,
      'device_approval_clock',
      'The approval was signed in the future. Check this device’s time. Nothing ran.',
    );
  let delivery: SecretDeliveryEntry[] | undefined;
  if (input.approval.statement.kind === 'cli') {
    const parsed = trustedCliRequestSchema.safeParse(input.request);
    try {
      delivery = parsed.success
        ? await secretRunDelivery(
            deps.destinations,
            await deps.getProjectBindings(input.projectId),
            parsed.data,
          )
        : undefined;
    } catch {
      return refused(
        409,
        'secret_protection_unknown',
        'Could not read where this command’s secrets go. Try again.',
      );
    }
  }
  if (
    card === undefined ||
    !(() => {
      try {
        return statementMatches(card, input.toolName, input.request, input.approval, delivery);
      } catch {
        return false;
      }
    })()
  )
    return refused(
      409,
      'device_approval_stale',
      'The request or its secrets changed. Open the request again. Nothing ran.',
    );
  return { ok: true };
}

const SECRET_TOOLS: ReadonlySet<string> = new Set(['verity_http_request', 'verity_secret_run']);

/** Where the decision route finds the card an allow answers. */
export interface CardLookup {
  projectOf(sessionId: string): Promise<string | null | undefined>;
  /** The card's permission event, with the Server's presentation in its input. */
  liveCard(sessionId: string, toolUseId: string): Promise<{ tool: string; input: unknown } | null>;
  /** A saved card, answered by its record's ID. */
  savedCard(
    sessionId: string,
    toolUseId: string,
  ): Promise<{ toolName: string; canonicalInput: string } | null | undefined>;
}

/**
 * {@link checkSignedDecision} for the card an allow answers. A card of another tool is
 * answered as before. A secret card the Server cannot find or read could name a
 * protected secret, so only a plain allow once passes: the Safe refuses its unsigned use.
 */
export async function checkCardDecision(
  deps: SignedSecretApprovalDeps,
  lookup: CardLookup,
  sessionId: string,
  toolUseId: string,
  decision: { approval: DeviceSignedApproval | undefined; scope?: string; edited: boolean },
): Promise<SignedDecisionCheck> {
  const plain = decision.approval === undefined;
  const unreadable = (): SignedDecisionCheck =>
    plain && (decision.scope === undefined || decision.scope === 'once')
      ? { ok: true }
      : refused(
          409,
          'secret_protection_unknown',
          'Could not read this request. Allow it once, or try again.',
        );
  // Whether the card is known to be a secret card; only then can its protection matter.
  let secret = false;
  try {
    const event = await lookup.liveCard(sessionId, toolUseId);
    // Read first, so a later failure never reaches a card of another tool.
    if (event !== null && !SECRET_TOOLS.has(event.tool) && plain) return { ok: true };
    let card: { tool: string; input: unknown } | undefined;
    if (event !== null) {
      secret = SECRET_TOOLS.has(event.tool);
      card = { tool: event.tool, input: cardRequest(event.input) };
    } else {
      // Saved cards are secret cards only, so failing to read one is failing on one.
      secret = true;
      const saved = await lookup.savedCard(sessionId, toolUseId);
      secret = saved != null;
      if (saved != null)
        card = { tool: saved.toolName, input: cardRequest(JSON.parse(saved.canonicalInput)) };
    }
    // No such card: the conductor answers 404 as it always did. A statement is not taken.
    if (card === undefined) return plain ? { ok: true } : unreadable();
    const projectId = await lookup.projectOf(sessionId);
    if (projectId == null) return unreadable();
    return await checkSignedDecision(deps, {
      projectId,
      toolName: card.tool,
      request: card.input,
      approval: decision.approval,
      scope: decision.scope,
      edited: decision.edited,
    });
  } catch {
    return secret || !plain ? unreadable() : { ok: true };
  }
}

/** Whether a request names a Doppler secret; a reference to nothing is not one. */
async function namesDoppler(
  deps: SignedSecretApprovalDeps,
  projectId: string,
  toolName: string,
  request: unknown,
): Promise<boolean> {
  const sources = await deps.getProjectBindings(projectId);
  return (aliasesOf(toolName, request) ?? []).some((alias) => {
    try {
      return resolveSecretReference(sources, alias).binding !== undefined;
    } catch (error) {
      if (error instanceof DopplerSecretResolutionError) return false;
      throw error;
    }
  });
}

function statementMatches(
  card: SecretApprovalCard,
  toolName: string,
  request: unknown,
  { statement }: DeviceSignedApproval,
  delivery: readonly SecretDeliveryEntry[] | undefined,
): boolean {
  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
  const byEnv = (a: { env: string }, b: { env: string }) => a.env.localeCompare(b.env);
  if (statement.kind === 'dev-server' && toolName === MANAGED_DEV_SERVER_APPROVAL) {
    const parsed = managedDevServerApprovalRequestSchema.safeParse(request);
    if (!parsed.success || statement.projectId !== card.projectId) return false;
    const signed = statement.secrets.map((entry) =>
      entry.delivery === 'placeholder'
        ? { ...entry, destinations: [...entry.destinations].sort() }
        : entry,
    );
    return (
      statement.requestSha256 ===
        sha256(deviceApprovalRequestPreimage('dev-server', parsed.data)) &&
      canonicalJson(signed.sort(byEnv)) ===
        canonicalJson(devServerApprovalSecrets(card, parsed.data).sort(byEnv))
    );
  }
  if (statement.kind === 'cli' && toolName === 'verity_secret_run') {
    const parsed = trustedCliRequestSchema.safeParse(request);
    if (!parsed.success || delivery === undefined || statement.projectId !== card.projectId)
      return false;
    const signed = statement.secrets.map((entry) =>
      entry.delivery === 'placeholder'
        ? { ...entry, destinations: [...entry.destinations].sort() }
        : entry,
    );
    return (
      statement.requestSha256 === sha256(deviceApprovalRequestPreimage('cli', parsed.data)) &&
      canonicalJson(signed.sort(byEnv)) ===
        canonicalJson(cliApprovalSecrets(card, parsed.data, delivery).sort(byEnv))
    );
  }
  if (statement.kind !== 'http' || toolName !== 'verity_http_request') return false;
  const parsed = brokeredHttpRequestSchema.safeParse(request);
  if (!parsed.success || statement.projectId !== card.projectId) return false;
  const byAlias = (a: { alias: string }, b: { alias: string }) => a.alias.localeCompare(b.alias);
  return (
    statement.host === new URL(parsed.data.url).hostname &&
    statement.requestSha256 ===
      createHash('sha256')
        .update(deviceApprovalRequestPreimage('http', parsed.data))
        .digest('hex') &&
    canonicalJson([...statement.secrets].sort(byAlias)) ===
      canonicalJson([...httpApprovalSecrets(card, parsed.data)].sort(byAlias))
  );
}

/**
 * Signed statements between the decision and the run, keyed by session and card. Only a
 * statement {@link checkSignedDecision} matched to its card is held, and its schema
 * bounds its lifetime by kind (5 minutes for a web request). Held in memory until the
 * statement expires: a restart loses them, and the Safe then refuses the
 * run, which the person answers with a new approval.
 */
/** More open signed decisions than any person answers within a statement's lifetime. */
const SIGNED_APPROVALS_HELD_MAX = 1024;
/** One session's share, so a single session cannot fill the Server's. */
const SIGNED_APPROVALS_SESSION_MAX = 32;

export function createSignedApprovalHold(now: () => number = Date.now) {
  const held = new Map<string, DeviceSignedApproval>();
  const key = (sessionId: string, cardId: string) => JSON.stringify([sessionId, cardId]);
  const live = (approval: DeviceSignedApproval) => Date.parse(approval.statement.expiresAt) > now();
  return {
    /**
     * `busy` when another allow of this card holds a statement still: that one decides.
     * `full` when this session, or the Server, holds as many as it keeps.
     */
    hold(
      this: void,
      sessionId: string,
      cardId: string,
      approval: DeviceSignedApproval,
    ): 'held' | 'busy' | 'full' {
      for (const [entry, value] of held) if (!live(value)) held.delete(entry);
      if (held.has(key(sessionId, cardId))) return 'busy';
      const prefix = JSON.stringify([sessionId, '']).slice(0, -3);
      const ofSession = [...held.keys()].filter((entry) => entry.startsWith(prefix)).length;
      if (held.size >= SIGNED_APPROVALS_HELD_MAX || ofSession >= SIGNED_APPROVALS_SESSION_MAX)
        return 'full';
      held.set(key(sessionId, cardId), approval);
      return 'held';
    },
    /** The statement for this card, once: a second run of the same card gets none. */
    take(this: void, sessionId: string, cardId: string): DeviceSignedApproval | undefined {
      for (const [entry, value] of held) if (!live(value)) held.delete(entry);
      const approval = held.get(key(sessionId, cardId));
      held.delete(key(sessionId, cardId));
      return approval !== undefined && live(approval) ? approval : undefined;
    },
    /** Drops `approval` only if it is still the one held: a concurrent allow that won
     *  the card keeps its own statement. */
    drop(this: void, sessionId: string, cardId: string, approval: DeviceSignedApproval): void {
      if (held.get(key(sessionId, cardId)) === approval) held.delete(key(sessionId, cardId));
    },
  };
}
export type SignedApprovalHold = ReturnType<typeof createSignedApprovalHold>;

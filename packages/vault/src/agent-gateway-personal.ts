import { createHash } from 'node:crypto';

import type {
  AgentGatewayCodexLogin,
  AgentGatewayPersonalConfiguration,
  CodexCredentialUpdate,
} from './agent-gateway-control.js';
import { CodexCredentialAuthority } from './codex-credential-authority.js';
import { CodexCredentialSpill } from './codex-credential-spill.js';

/**
 * Whose provider login serves one request: the instance login, the person's own,
 * or none at all.
 */
export type PersonalCredential<T> =
  { kind: 'instance' } | { kind: 'own'; value: T } | { kind: 'none' };

interface PersonCodex {
  /** The person its rotations are reported for. */
  userId: string;
  sourceRevision: string;
  authority: CodexCredentialAuthority;
  spill: CodexCredentialSpill;
}

/** One person's accounts of one provider: the default, and every account by id. */
interface Accounts<T> {
  default?: T;
  byId: Map<string, T>;
}

interface Person {
  claude: Accounts<string>;
  codex: Accounts<PersonCodex>;
  opencode: Accounts<{ baseUrl: string; apiKey: string }>;
}

const digest = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Where a rotated Codex login waits for the Server's acknowledgement: one
 *  account's, or a person's default from a Server that does not name accounts. */
const updateKey = (userId: string, connectionId: string | undefined): string =>
  connectionId === undefined ? `u:${userId}` : `c:${connectionId}`;

/**
 * The gateway's per-person provider logins (ADR 0023 §3, §3a). A person's own
 * accounts serve every sandbox of theirs; the instance login serves only the
 * person it belonged to (the administrator) and sandboxes without a person.
 * Anyone else without a login of their own gets nothing — never another
 * person's account.
 *
 * A turn may name one of its person's accounts. A named account is served only
 * when it is that person's; otherwise the turn gets nothing, never their default
 * and never the instance login, so a turn never runs on an account other than
 * the one it was started on.
 *
 * Until a Server sends a personal section, every peer keeps the instance login:
 * such a Server routes only the administrator's sandboxes.
 */
export class AgentGatewayPersonalCredentials {
  private instanceUserId: string | undefined;
  private people = new Map<string, Person>();
  private readonly pending = new Map<string, CodexCredentialUpdate>();

  /** `spillKey` is the account id, or the person's id for a default the Server
   *  did not name (the path every spill had before accounts). */
  constructor(private readonly codexSpillPathFor: (spillKey: string) => string) {}

  /** Whether a personal section is installed, so the instance login is no longer
   *  everyone's. */
  get enforced(): boolean {
    return this.instanceUserId !== undefined;
  }

  /**
   * `userId` is the peer's person: `null` for a sandbox without one, `undefined`
   * when the peer could not be identified at all. `connectionId` is the account
   * the turn's bearer names; absent for the person's default.
   */
  servesInstance(userId: string | null): boolean {
    return this.instanceUserId === undefined || userId === null || userId === this.instanceUserId;
  }

  claude(userId: string | null | undefined, connectionId?: string): PersonalCredential<string> {
    return this.pick(userId, connectionId, (person) => person.claude);
  }

  codex(
    userId: string | null | undefined,
    connectionId?: string,
  ): PersonalCredential<CodexCredentialAuthority> {
    const choice = this.pick(userId, connectionId, (person) => person.codex);
    return choice.kind === 'own' ? { kind: 'own', value: choice.value.authority } : choice;
  }

  opencode(
    userId: string | null | undefined,
    connectionId?: string,
  ): PersonalCredential<{ baseUrl: string; apiKey: string }> {
    return this.pick(userId, connectionId, (person) => person.opencode);
  }

  /** Whether any person's own Codex or OpenCode login needs the Codex listener. */
  needsCodexListener(): boolean {
    return [...this.people.values()].some(
      (person) =>
        person.codex.default !== undefined ||
        person.codex.byId.size > 0 ||
        person.opencode.default !== undefined ||
        person.opencode.byId.size > 0,
    );
  }

  count(): number {
    return this.people.size;
  }

  readCodexUpdate(): CodexCredentialUpdate | undefined {
    return this.pending.values().next().value;
  }

  ackCodexUpdate(
    userId: string,
    sourceRevision: string,
    updatedRevision: string,
    connectionId?: string,
  ): void {
    const key = updateKey(userId, connectionId);
    const update = this.pending.get(key);
    if (
      update?.userId === userId &&
      update.sourceRevision === sourceRevision &&
      update.updatedRevision === updatedRevision
    )
      this.pending.delete(key);
  }

  /**
   * Install the personal section. Revocation takes effect before any spill I/O,
   * so a failing disk can never keep a withdrawn login in service.
   */
  async configure(next: AgentGatewayPersonalConfiguration | undefined): Promise<void> {
    const previous = this.people;
    const previousCodex = new Map<string, PersonCodex>();
    for (const person of previous.values()) {
      for (const codex of [person.codex.default, ...person.codex.byId.values()])
        if (codex !== undefined) previousCodex.set(codex.spill.path, codex);
    }
    const people = new Map<string, Person>();
    const kept = new Set<PersonCodex>();
    const spillWrites: Array<() => Promise<void>> = [];
    for (const entry of next?.people ?? []) {
      const person: Person = {
        claude: { byId: new Map() },
        codex: { byId: new Map() },
        opencode: { byId: new Map() },
      };
      if (entry.claude !== undefined) {
        person.claude.default = entry.claude.accessToken;
        if (entry.claude.connectionId !== undefined)
          person.claude.byId.set(entry.claude.connectionId, entry.claude.accessToken);
      }
      if (entry.opencode !== undefined) person.opencode.default = { ...entry.opencode };
      for (const { connectionId, baseUrl, apiKey } of entry.openCodeAccounts ?? [])
        person.opencode.byId.set(connectionId, { baseUrl, apiKey });
      const codexLogins: Array<
        { connectionId?: string; isDefault: boolean } & AgentGatewayCodexLogin
      > = [];
      if (entry.codex !== undefined) codexLogins.push({ ...entry.codex, isDefault: true });
      for (const account of entry.accounts ?? []) {
        if ('claude' in account)
          person.claude.byId.set(account.connectionId, account.claude.accessToken);
        else
          codexLogins.push({
            ...account.codex,
            connectionId: account.connectionId,
            isDefault: false,
          });
      }
      if (next !== undefined) {
        for (const login of codexLogins) {
          const codex = await this.codexFor(
            entry.userId,
            login.connectionId,
            login,
            next.unsealKey,
            previousCodex,
            spillWrites,
          );
          if (codex === undefined) continue;
          kept.add(codex);
          if (login.isDefault) person.codex.default = codex;
          if (login.connectionId !== undefined) person.codex.byId.set(login.connectionId, codex);
        }
      }
      people.set(entry.userId, person);
    }
    this.instanceUserId = next?.instanceUserId;
    this.people = people;
    for (const [key, update] of this.pending) {
      const person = update.userId === undefined ? undefined : people.get(update.userId);
      const codex =
        update.connectionId === undefined
          ? person?.codex.default
          : person?.codex.byId.get(update.connectionId);
      if (codex?.sourceRevision !== update.sourceRevision) this.pending.delete(key);
    }
    const errors: unknown[] = [];
    for (const write of spillWrites) await write().catch((error: unknown) => errors.push(error));
    // By path, not by authority: a new sign-in of the same account writes the
    // same file, which must survive its predecessor.
    const keptPaths = new Set([...kept].map((codex) => codex.spill.path));
    for (const codex of previousCodex.values()) {
      if (!keptPaths.has(codex.spill.path))
        await codex.spill.clear().catch((error: unknown) => errors.push(error));
    }
    if (errors.length > 0)
      throw new AggregateError(errors, 'Agent gateway personal Codex spill failed');
  }

  private async codexFor(
    userId: string,
    connectionId: string | undefined,
    source: AgentGatewayCodexLogin & { isDefault: boolean },
    unsealKey: string,
    previous: ReadonlyMap<string, PersonCodex>,
    spillWrites: Array<() => Promise<void>>,
  ): Promise<PersonCodex | undefined> {
    // The authority rotates the refresh token; the Server's copy is stale until it
    // acknowledges the update. Keep the live authority for the same source, and
    // after a restart recover the rotated login from this account's spill — or,
    // for an account the Server names for the first time, from the person's
    // spill of the time before accounts.
    const path = this.codexSpillPathFor(connectionId ?? userId);
    const current = previous.get(path);
    // Only for the same person: an account that moved to someone else starts a
    // fresh authority whose rotations are reported for them.
    if (current?.sourceRevision === source.sourceRevision && current.userId === userId)
      return current;
    const spill = new CodexCredentialSpill(path);
    let recovered = await spill.read(unsealKey).catch(() => undefined);
    // Before accounts a person had one Codex login, now their default; no other
    // account ever had that spill.
    if (
      recovered?.sourceRevision !== source.sourceRevision &&
      connectionId !== undefined &&
      source.isDefault
    ) {
      const legacy = previous.get(this.codexSpillPathFor(userId));
      if (legacy?.sourceRevision === source.sourceRevision && legacy.userId === userId)
        return legacy;
      const older = await new CodexCredentialSpill(this.codexSpillPathFor(userId))
        .read(unsealKey)
        .catch(() => undefined);
      if (older?.sourceRevision === source.sourceRevision) recovered = older;
    }
    const recoveredJson =
      recovered?.sourceRevision === source.sourceRevision ? recovered.authJson : undefined;
    const recoverable = recoveredJson !== undefined;
    const authJson = recoveredJson ?? source.authJson;
    const key = updateKey(userId, connectionId);
    const pendingUpdate = (updated: string): CodexCredentialUpdate => ({
      userId,
      ...(connectionId === undefined ? {} : { connectionId }),
      sourceRevision: source.sourceRevision,
      updatedRevision: digest(updated),
      authJson: updated,
    });
    let authority: CodexCredentialAuthority;
    try {
      authority = new CodexCredentialAuthority(authJson, {
        persist: async (updated) => {
          await spill.write(unsealKey, source.sourceRevision, updated);
          this.pending.set(key, pendingUpdate(updated));
        },
      });
    } catch {
      // An unusable login serves nobody; the person signs in again.
      return undefined;
    }
    if (recoveredJson !== undefined && recoveredJson !== source.authJson) {
      this.pending.set(key, pendingUpdate(recoveredJson));
      spillWrites.push(() => spill.write(unsealKey, source.sourceRevision, recoveredJson));
    } else if (!recoverable) {
      spillWrites.push(() => spill.write(unsealKey, source.sourceRevision, authJson));
    }
    return { userId, sourceRevision: source.sourceRevision, authority, spill };
  }

  private pick<T>(
    userId: string | null | undefined,
    connectionId: string | undefined,
    accounts: (person: Person) => Accounts<T>,
  ): PersonalCredential<T> {
    if (this.instanceUserId === undefined)
      // Without a personal section nothing names accounts; a bearer that does
      // came from somewhere else and gets nothing.
      return connectionId === undefined ? { kind: 'instance' } : { kind: 'none' };
    if (userId === undefined) return { kind: 'none' };
    if (userId === null)
      return connectionId === undefined ? { kind: 'instance' } : { kind: 'none' };
    const person = this.people.get(userId);
    const own = person === undefined ? undefined : accounts(person);
    if (connectionId !== undefined) {
      const value = own?.byId.get(connectionId);
      return value === undefined ? { kind: 'none' } : { kind: 'own', value };
    }
    if (own?.default !== undefined) return { kind: 'own', value: own.default };
    return userId === this.instanceUserId ? { kind: 'instance' } : { kind: 'none' };
  }
}

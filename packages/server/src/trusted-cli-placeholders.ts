import {
  SECRET_PLACEHOLDER_MAX_TTL_SECONDS,
  secretDestinationsSchema,
  type SecretPlaceholderIssue,
} from '@verity/secret-contracts';
import {
  SecretPlaceholderRefusedError,
  SecretSafeOutdatedError,
  SecretSafeUnavailableError,
} from '@verity/vault';

import type { DopplerPerson } from './doppler-credential.js';
import type { ProjectSecretSource } from './doppler-secret-reference.js';
import type { BrokeredHttpProjectBinding } from './brokered-http-tool.js';
import type { SecretPlaceholderSafe } from './secret-access.js';
import type { SecretDestinationPolicy } from './secret-destination-policy.js';
import {
  placeholderSecretKeyOf,
  type PlaceholderHold,
  type SecretPlaceholderLeases,
} from './secret-placeholder-leases.js';

/**
 * A secret with destinations reaches a trusted CLI command or a managed dev server as a
 * placeholder, never as its value (ADR 0036). The message is for the agent and the app:
 * it names the references and the missing component, never a value, and says that
 * nothing ran.
 */
export class SecretPlaceholderUnavailableError extends Error {
  constructor(references: readonly string[], reason: string, outcome = 'Nothing ran') {
    super(
      `${references.join(', ')} ${references.length === 1 ? 'has' : 'have'} destinations, so ` +
        `${references.length === 1 ? 'it is' : 'they are'} delivered only as placeholders, ` +
        `but ${reason}. ${outcome} and no secret value was exposed.`,
    );
    this.name = 'SecretPlaceholderUnavailableError';
  }
}

/** What one run received as placeholders. */
export interface SecretPlaceholderDelivery {
  /** The placeholder for each reference that has destinations. */
  readonly placeholders: ReadonlyMap<string, string>;
  /** For `secret_used`: each placeholder reference with the destinations it is bound to. */
  readonly delivered: readonly { reference: string; destinations: readonly string[] }[];
  /** Revokes every placeholder of the run. Never throws. */
  release(): Promise<void>;
}

const NONE: SecretPlaceholderDelivery = {
  placeholders: new Map(),
  delivered: [],
  release: () => Promise.resolve(),
};

/**
 * Placeholders checked and described but not yet issued, for a run whose Safe issues them
 * itself together with its values (a signed release, ADR 0038).
 */
export interface PreparedSecretPlaceholders {
  /** The issue request for each reference that has destinations. */
  readonly requests: ReadonlyMap<string, SecretPlaceholderIssue>;
  readonly delivered: SecretPlaceholderDelivery['delivered'];
  /** Keeps a placeholder the Safe issued for `reference` alive until {@link release}. */
  hold: (reference: string, placeholder: string) => void;
  /** Revokes every placeholder held. Never throws. */
  release: () => Promise<void>;
}

/** For a composition whose secrets have no destinations, such as the Doppler canary. */
export const NO_SECRET_PLACEHOLDERS: Pick<TrustedCliPlaceholders, 'deliver' | 'prepare'> = {
  deliver: () => Promise.resolve(NONE),
  prepare: () => Promise.resolve(undefined),
};

export type TrustedCliPlaceholders = ReturnType<typeof createTrustedCliPlaceholders>;

interface PlaceholderDeps {
  destinations: Pick<SecretDestinationPolicy, 'destinationsOf'>;
  safe: Pick<SecretPlaceholderSafe, 'issue' | 'assertAvailable'>;
  leases: SecretPlaceholderLeases;
}

export function createTrustedCliPlaceholders(
  deps: PlaceholderDeps & {
    /**
     * Whether the project's Sandbox starts placeholder runs behind its egress connector:
     * its runner supervisor reports `secretPlaceholderVersion`. An older one would ignore
     * the request for a proxy and send the placeholder straight to the provider.
     */
    sandboxSupportsPlaceholders: (projectId: string) => Promise<boolean>;
    /** SHA-256 of the client certificate the project's Sandbox presents to the egress
     *  gateway; undefined when it has none. */
    peerFingerprint: (projectId: string) => Promise<string | undefined>;
  },
) {
  const placeholders = createSecretPlaceholders(deps);
  const forCli = (
    input: Omit<SecretPlaceholderDeliverInput, 'purpose' | 'sandbox'>,
  ): SecretPlaceholderDeliverInput => ({
    ...input,
    purpose: 'cli',
    sandbox: {
      supportsPlaceholders: () => deps.sandboxSupportsPlaceholders(input.projectId),
      peerFingerprint: () => deps.peerFingerprint(input.projectId),
    },
  });
  return {
    deliver: (input: Omit<SecretPlaceholderDeliverInput, 'purpose' | 'sandbox'>) =>
      placeholders.deliver(forCli(input)),
    prepare: (input: Omit<SecretPlaceholderDeliverInput, 'purpose' | 'sandbox'>) =>
      placeholders.prepare(forCli(input)),
  };
}

export interface SecretPlaceholderDeliverInput {
  projectId: string;
  person: DopplerPerson;
  bindings: readonly BrokeredHttpProjectBinding[];
  references: readonly string[];
  purpose: 'cli' | 'dev-server';
  /** The Sandbox the placeholders go to. */
  sandbox: {
    /** Whether it starts the process behind its egress connector. */
    supportsPlaceholders(): Promise<boolean>;
    /** SHA-256 of the client certificate it presents to the egress gateway; undefined
     *  when it has none. */
    peerFingerprint(): Promise<string | undefined>;
  };
  /** Ends a placeholder at its next renewal once this says the holder is gone, for
   *  holders that can end without the Server releasing them. */
  live?: () => Promise<boolean>;
  /** How a refusal ends its message, after the reason. */
  outcome?: string;
  /** Called when one of the placeholders ends before the delivery is released. */
  onEnded?: () => void;
}

export function createSecretPlaceholders(deps: PlaceholderDeps) {
  /**
   * Checks that every reference with destinations can be delivered as a placeholder and
   * describes how; undefined when none has destinations. Issues nothing.
   */
  async function prepare(
    input: SecretPlaceholderDeliverInput,
  ): Promise<PreparedSecretPlaceholders | undefined> {
    const refuse = (references: readonly string[], reason: string) =>
      new SecretPlaceholderUnavailableError(references, reason, input.outcome);
    const sources: readonly ProjectSecretSource[] = input.bindings;
    const unique = [...new Set(input.references)];
    const destinations = await deps.destinations.destinationsOf(sources, unique);
    const bound = unique.flatMap((reference) => {
      const list = destinations.get(reference) ?? [];
      if (list.length === 0) return [];
      const parsed = secretDestinationsSchema.safeParse(list);
      // A stored list that no longer parses still means "never in plaintext".
      if (!parsed.success)
        throw refuse(
          [reference],
          'its stored destinations are not valid; someone who manages the project can ' +
            'review them in the secret’s settings',
        );
      return [{ reference, destinations: parsed.data }];
    });
    if (bound.length === 0) return undefined;
    const references = bound.map(({ reference }) => reference);

    try {
      await deps.safe.assertAvailable();
    } catch (error) {
      // An outage is not a version mismatch: each gets its own remedy.
      if (error instanceof SecretSafeOutdatedError)
        throw refuse(
          references,
          'the Secret Safe service cannot issue placeholders; update the agent gateway ' +
            'container to the same release as the Server',
        );
      if (error instanceof SecretSafeUnavailableError)
        throw refuse(references, 'the Secret Safe service is unreachable');
      throw error;
    }
    let supported = false;
    try {
      supported = await input.sandbox.supportsPlaceholders();
    } catch {
      // An unreachable supervisor is reported like an outdated one: nothing can run.
    }
    if (!supported)
      throw refuse(
        references,
        "this project's Sandbox cannot run commands with placeholders yet; " +
          'update the Sandbox to the same release as the Server',
      );
    // A lookup that fails is a Sandbox without a usable identity, not an internal error.
    const peerFingerprint = await input.sandbox.peerFingerprint().catch(() => undefined);
    if (peerFingerprint === undefined)
      throw refuse(references, "this project's Sandbox has no egress identity to exchange them");

    const holds: PlaceholderHold[] = [];
    const requests = new Map<string, SecretPlaceholderIssue>();
    const secretKeys = new Map<string, string>();
    for (const { reference, destinations: list } of bound) {
      // Before issuing, so nothing can fail between issuing and holding.
      secretKeys.set(reference, placeholderSecretKeyOf(sources, reference));
      requests.set(reference, {
        purpose: input.purpose,
        projectId: input.projectId,
        peerFingerprint,
        destinations: list,
        ttlSeconds: SECRET_PLACEHOLDER_MAX_TTL_SECONDS,
      });
    }
    return {
      requests,
      delivered: bound,
      hold(reference, placeholder) {
        holds.push(
          deps.leases.hold({
            secretKey: secretKeys.get(reference)!,
            placeholder,
            ...(input.onEnded === undefined ? {} : { onEnded: input.onEnded }),
            currentDestinations: async () =>
              input.live !== undefined && !(await input.live())
                ? []
                : ((await deps.destinations.destinationsOf(sources, [reference])).get(reference) ??
                  []),
          }),
        );
      },
      release: async () => {
        await Promise.allSettled(holds.map(async (hold) => hold.release()));
      },
    };
  }

  return {
    prepare,
    /**
     * Issues a placeholder for every reference with destinations; references without
     * any are left to plaintext delivery. Refuses rather than fall back to plaintext
     * when the Safe or the Sandbox cannot carry a placeholder.
     */
    async deliver(input: SecretPlaceholderDeliverInput): Promise<SecretPlaceholderDelivery> {
      const prepared = await prepare(input);
      if (prepared === undefined) return NONE;
      const refuse = (references: readonly string[], reason: string) =>
        new SecretPlaceholderUnavailableError(references, reason, input.outcome);
      const placeholders = new Map<string, string>();
      try {
        for (const [reference, request] of prepared.requests) {
          const issued = await deps.safe
            .issue(input.bindings, { reference, person: input.person, request })
            .catch((error: unknown) => {
              // Doppler failures keep their own agent-facing message.
              if (error instanceof SecretPlaceholderRefusedError)
                throw refuse(
                  [reference],
                  "the Secret Safe service refused to issue one for this project's Sandbox",
                );
              // The Safe went away or was replaced after the availability check.
              if (error instanceof SecretSafeUnavailableError)
                throw refuse([reference], 'the Secret Safe service is unreachable');
              throw error;
            });
          prepared.hold(reference, issued.placeholder);
          placeholders.set(reference, issued.placeholder);
        }
      } catch (error) {
        await prepared.release();
        throw error;
      }
      return { placeholders, delivered: prepared.delivered, release: prepared.release };
    },
  };
}

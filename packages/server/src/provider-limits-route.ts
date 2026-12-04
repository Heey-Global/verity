import type { RateLimitAccount, RateLimitState } from '@verity/events';
import type { FastifyInstance } from 'fastify';

import { viewerId } from './view-state-routes.js';

interface ProviderLimitsProbe {
  getLimits(): Promise<RateLimitState[]>;
}

export interface ProviderLimitsRouteDeps {
  claudeUsage: ProviderLimitsProbe;
  codexUsage: ProviderLimitsProbe;
  /**
   * The probes of `viewer`'s own accounts (ADR 0023 §3). Absent, or answering
   * undefined, keeps the instance probes — whose accounts were the
   * administrator's.
   */
  probesFor?: (
    viewer: string,
  ) => Promise<AccountLimitsProbe[] | undefined> | AccountLimitsProbe[] | undefined;
}

/** One account's quota probe; `account` labels its windows when set. */
export interface AccountLimitsProbe {
  probe: ProviderLimitsProbe;
  account?: RateLimitAccount;
}

/** Registers the combined account-global quota view for configured providers. */
export function registerProviderLimitsRoute(
  app: FastifyInstance,
  deps: ProviderLimitsRouteDeps,
): void {
  app.get('/provider-limits', async (request): Promise<RateLimitState[]> => {
    const probes = (await deps.probesFor?.(viewerId(request))) ?? [
      { probe: deps.claudeUsage },
      { probe: deps.codexUsage },
    ];
    const limits = await Promise.all(
      probes.map(async ({ probe, account }) =>
        (await probe.getLimits()).map((limit) =>
          account === undefined ? limit : { ...limit, account },
        ),
      ),
    );
    return limits.flat();
  });
}

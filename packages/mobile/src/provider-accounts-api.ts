import { z } from 'zod';

import type { TransportRequestInit } from './api.js';
import {
  agentLoginResponseSchema,
  signInStateSchema,
  type AgentLogin,
  type AgentLoginProvider,
  type ProviderConnectionKind,
} from './people-api.js';
export type { SignInState } from './people-api.js';

// Several AI accounts per person, and the managed accounts an administrator
// signs in and hands to one person each (ADR 0023 §3a). `VerityClient` carries
// these calls as `providerAccounts`
// (docs/adr/0029-module-boundaries-and-file-size.md). No credential ever
// crosses this boundary.

/** Which of a person's accounts a quota reading belongs to. */
export const rateLimitAccountSchema = z.object({
  /** Absent for the administrator's instance sign-in. */
  id: z.string().optional(),
  label: z.string().nullable(),
  managed: z.boolean(),
  isDefault: z.boolean(),
});
export type RateLimitAccount = z.infer<typeof rateLimitAccountSchema>;

/** A managed account as its administrator sees it. */
export const managedProviderAccountSchema = z.object({
  id: z.string(),
  provider: z.enum(['claude', 'codex']),
  label: z.string().nullable(),
  assignee: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  signIn: signInStateSchema,
  updatedAt: z.string(),
});
export type ManagedProviderAccount = z.infer<typeof managedProviderAccountSchema>;

const managedProviderAccountsSchema = z.object({
  accounts: z.array(managedProviderAccountSchema),
  /** Every active person an account can go to; absent from older servers. */
  people: z.array(z.object({ id: z.string(), name: z.string().nullable() })).default([]),
});
export type ManagedProviderAccounts = z.infer<typeof managedProviderAccountsSchema>;

/** Which account a sign-in is for: another one, or one to sign in again. */
export type AccountSignIn = 'add' | { connectionId: string };

type Request = (path: string, init: TransportRequestInit) => Promise<Response>;

const json = (method: string, body: unknown): TransportRequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const account = (id: string) => encodeURIComponent(id);

export function providerAccountsClient(request: Request) {
  return {
    /** Starts a sign-in that adds one of the person's own accounts, or renews one. */
    startOwnLogin: async (
      provider: AgentLoginProvider,
      target: AccountSignIn,
    ): Promise<AgentLogin> => {
      const res = await request(
        `/me/provider-connections/${provider}/login`,
        json('POST', { account: target === 'add' ? 'add' : target.connectionId }),
      );
      return agentLoginResponseSchema.parse(await res.json()).login;
    },

    /** The account the person's new sessions start on; `null` gives an
     *  administrator their instance sign-in back. */
    setDefault: async (provider: ProviderConnectionKind, connectionId: string | null) => {
      await request(`/me/provider-connections/${provider}/default`, json('PUT', { connectionId }));
    },

    renameOwn: async (connectionId: string, label: string | null): Promise<void> => {
      await request(
        `/me/provider-connections/accounts/${account(connectionId)}`,
        json('PATCH', { label }),
      );
    },

    /** Removes one of the person's own accounts; a managed one is the administrator's. */
    removeOwn: async (connectionId: string): Promise<void> => {
      await request(`/me/provider-connections/accounts/${account(connectionId)}`, {
        method: 'DELETE',
      });
    },

    /** The administrator's managed accounts and the people they can go to. */
    listManaged: async (): Promise<ManagedProviderAccounts> => {
      const res = await request('/managed-provider-accounts', { method: 'GET' });
      return managedProviderAccountsSchema.parse(await res.json());
    },

    /** Signs in a new managed account, or one again. The login is read through
     *  the administrator's own login calls. */
    startManagedLogin: async (
      provider: AgentLoginProvider,
      target: AccountSignIn,
    ): Promise<AgentLogin> => {
      const res = await request(
        `/managed-provider-accounts/${provider}/login`,
        target === 'add' ? { method: 'POST' } : json('POST', { account: target.connectionId }),
      );
      return agentLoginResponseSchema.parse(await res.json()).login;
    },

    renameManaged: async (connectionId: string, label: string | null): Promise<void> => {
      await request(
        `/managed-provider-accounts/${account(connectionId)}`,
        json('PATCH', { label }),
      );
    },

    /** Gives the account to one person, or keeps it free with `null`. Turns
     *  running on it for someone else stop. */
    assignManaged: async (connectionId: string, userId: string | null): Promise<void> => {
      await request(
        `/managed-provider-accounts/${account(connectionId)}/assignee`,
        json('PUT', { userId }),
      );
    },

    removeManaged: async (connectionId: string): Promise<void> => {
      await request(`/managed-provider-accounts/${account(connectionId)}`, { method: 'DELETE' });
    },
  };
}

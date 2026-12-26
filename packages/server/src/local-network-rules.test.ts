import { describe, expect, it } from 'vitest';
import {
  daemonNameServers,
  localNetworkRules,
  nameServers,
  parseLocalNetworkState,
  parseRefusedAttempts,
  type LocalNetworkState,
} from './local-network-rules.js';

const state = (change: Partial<LocalNetworkState> = {}): LocalNetworkState => ({
  sandboxes: ['br-aaaaaaaaaaaa'],
  builds: ['verity-bk0'],
  buildResolvers: [],
  sandboxResolvers: [],
  allowed: [],
  ...change,
});
const allowance = {
  bridge: 'br-aaaaaaaaaaaa',
  address: '100.101.20.7',
  protocol: 'tcp' as const,
  port: 445,
  expiresAt: null,
};
const set = (rules: string, name: string) =>
  rules.split('\n').find((line) => line.trim().startsWith(`set ${name} `)) ?? '';

describe('local network rules', () => {
  it('refuses values that could change the nft script', () => {
    for (const change of [
      { sandboxes: ['br-a"; flush ruleset; "'] },
      { sandboxes: ['a-name-that-is-too-long'] },
      { buildResolvers: ['1.1.1.1 } }'] },
      { allowed: [{ ...allowance, address: 'fe80::1%eth0' }] },
      { allowed: [{ ...allowance, address: 'nas.example' }] },
      { allowed: [{ ...allowance, port: 0 }] },
      { allowed: [{ ...allowance, protocol: 'icmp' }] },
    ])
      expect(() => parseLocalNetworkState({ ...state(), ...change })).toThrow();
    expect(parseLocalNetworkState({ ...state(), allowed: [allowance] }).allowed).toHaveLength(1);
  });

  // An exception for established connections would keep a revoked connection open, and
  // nothing else in the rules would show it.
  it('never exempts connections the sandbox opened itself', () => {
    const rules = localNetworkRules(state(), 0);
    expect(rules).not.toMatch(/ct state/u);
    expect(rules).toContain('ct direction reply accept');
  });

  it('gives one-time approvals a kernel timeout and drops lapsed ones', () => {
    const rules = localNetworkRules(
      state({
        allowed: [
          { ...allowance, expiresAt: 61_000 },
          { ...allowance, port: 22, expiresAt: 500 },
        ],
      }),
      1_000,
    );
    expect(set(rules, 'allowed4')).toContain(
      '"br-aaaaaaaaaaaa" . 100.101.20.7 . tcp . 445 timeout 60s',
    );
    expect(set(rules, 'allowed4')).not.toContain('. 22');
  });

  // nft rejects the whole transaction when one element appears twice.
  it('merges approvals for the same target into the longest one', () => {
    const rules = localNetworkRules(
      state({ allowed: [{ ...allowance, expiresAt: 61_000 }, allowance] }),
      0,
    );
    expect(set(rules, 'allowed4').match(/445/gu)).toHaveLength(1);
    expect(set(rules, 'allowed4')).not.toContain('timeout 6');
  });

  it('ignores approvals for a network it does not guard', () => {
    const rules = localNetworkRules(
      state({ allowed: [{ ...allowance, bridge: 'br-bbbbbbbbbbbb' }] }),
      0,
    );
    expect(set(rules, 'allowed4')).not.toContain('elements');
  });

  // The Server image has no /etc/protocols. Reading only names there would block devices
  // without ever showing the card that allows them.
  it('reads protocols that nft lists by number', () => {
    const listed = (protocol: unknown) =>
      parseRefusedAttempts({
        nftables: [
          { set: { elem: [{ elem: { val: { concat: ['br-a', '10.0.0.1', protocol, 53] } } }] } },
        ],
      }).map((entry) => entry.protocol);
    expect([listed(6), listed(17), listed(1)]).toEqual([['tcp'], ['udp'], []]);
  });

  // Without this, a configured VPN resolver would cost sandboxes all name resolution.
  it('lets each kind of network reach its own configured name servers', () => {
    const rules = localNetworkRules(
      state({ buildResolvers: ['192.168.1.1'], sandboxResolvers: ['100.100.100.100'] }),
      0,
    );
    expect(set(rules, 'resolvers4')).toContain(
      '{ "verity-bk0" . 192.168.1.1, "br-aaaaaaaaaaaa" . 100.100.100.100 }',
    );
  });

  it('reads refused attempts and skips what it does not know', () => {
    expect(
      parseRefusedAttempts({
        nftables: [
          { metainfo: {} },
          {
            set: {
              elem: [
                {
                  elem: { val: { concat: ['br-aaaaaaaaaaaa', '192.168.1.40', 'tcp', 5432] } },
                },
                { elem: { val: { concat: ['br-aaaaaaaaaaaa', 'x', 'tcp', 1] } } },
                'odd',
              ],
            },
          },
        ],
      }),
    ).toEqual([
      { bridge: 'br-aaaaaaaaaaaa', address: '192.168.1.40', protocol: 'tcp', port: 5432 },
    ]);
  });

  it('reads the name servers Docker itself is configured with', () => {
    expect(daemonNameServers('{"dns":["100.100.100.100","bad",7]}')).toEqual(['100.100.100.100']);
    expect(daemonNameServers('{"runtimes":{}}')).toEqual([]);
  });

  it('leaves the loopback stub out of the name servers for builds', () => {
    expect(nameServers('search lan\nnameserver 127.0.0.53\nnameserver 192.168.1.1\n')).toEqual([
      '192.168.1.1',
    ]);
  });
});

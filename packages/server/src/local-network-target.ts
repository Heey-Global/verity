import { isIP } from 'node:net';
import { canonicalEgressTarget, type EgressTarget } from '@verity/store';
import {
  isForbiddenHttpMcpAddress,
  isInternalMcpUpstreamAddress,
  isRefusedMcpUpstreamAddress,
} from './http-mcp-proxy.js';

/**
 * Whether a target is a device on the operator's own network or VPN that a person may allow.
 * Only addresses qualify: the block works on packets, and a name could move to another device.
 * Loopback, link-local with the cloud metadata address and VPN service addresses never do.
 */
export function isLocalNetworkTarget(input: EgressTarget): boolean {
  const { host } = canonicalEgressTarget(input);
  return (
    isIP(host) !== 0 && isInternalMcpUpstreamAddress(host) && !isRefusedMcpUpstreamAddress(host)
  );
}

/** What a refused attempt may ask for: a local device, or this host by its public address. */
export function mayRequestLocalAccess(input: EgressTarget): boolean {
  const { host } = canonicalEgressTarget(input);
  return isLocalNetworkTarget(input) || (isIP(host) !== 0 && !isForbiddenHttpMcpAddress(host));
}

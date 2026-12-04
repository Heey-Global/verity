import { describe, expect, it } from 'vitest';

import {
  networkShareIsMutation,
  decodeNetworkSharePath,
  escapedNetworkSharePath,
  networkShareCommitsResult,
} from './network-share-request.js';

describe('network share results that survive late cancellation', () => {
  it('keeps published transfers', () => {
    // A late cancellation turning a published download into a failure makes the
    // agent retry into "already exists"; keeping any other result would report an
    // uncommitted change as done.
    expect(networkShareCommitsResult('verity_network_shares', { action: 'download' })).toBe(true);
    expect(networkShareCommitsResult('verity_network_shares', { action: 'upload' })).toBe(true);
    for (const action of ['read', 'list', 'create', 'update', 'rename', 'move', 'delete'])
      expect(networkShareCommitsResult('verity_network_shares', { action })).toBe(false);
    expect(networkShareCommitsResult('verity_drive_upload', { action: 'download' })).toBe(false);
    expect(networkShareCommitsResult('verity_network_shares', null)).toBe(false);
    expect(networkShareCommitsResult('verity_network_shares', undefined)).toBe(false);
  });
});

it('only advertises escaped paths within the decoded length limit', () => {
  const maxLength = ('\uF022'.repeat(255) + '/').repeat(4);
  expect(decodeNetworkSharePath(escapedNetworkSharePath(maxLength)!)).toBe(maxLength);
  expect(escapedNetworkSharePath(maxLength + 'a')).toBeUndefined();
});

it('lets read-only people follow and cancel their own transfers', () => {
  // Classed as changes, both would need write access and strand a read-only download.
  expect(networkShareIsMutation({ action: 'transfer_status' })).toBe(false);
  expect(networkShareIsMutation({ action: 'transfer_cancel' })).toBe(false);
  expect(networkShareIsMutation({ action: 'upload' })).toBe(true);
});

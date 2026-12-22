import { describe, expect, it } from 'vitest';

import { createDockerSessionGrants, isDockerReadRequest } from './docker-session-grants.js';
import {
  DOCKER_CHANGE_OPERATIONS,
  DOCKER_READ_OPERATIONS,
  dockerToolRequestSchema,
} from './docker-tool-request.js';

const read = { operation: 'list_images' };

describe('docker session grants', () => {
  it('covers only the answering person, in the session they answered in', () => {
    const grants = createDockerSessionGrants();
    expect(grants.covers('s1', 'ada', read)).toBe(false);
    grants.grant('s1', 'ada', 'reads');
    expect(grants.covers('s1', 'ada', read)).toBe(true);
    // Another person's turn, a turn without a person, or another session needs its own card.
    expect(grants.covers('s1', 'bob', read)).toBe(false);
    expect(grants.covers('s1', undefined, read)).toBe(false);
    expect(grants.covers('s2', 'ada', read)).toBe(false);
  });

  // A session answer on a change card is consent to that change, not to Docker writes;
  // keyed loosely, restarting one container would allow stopping every other.
  it('covers a change only when the same change was allowed, never a malformed request', () => {
    const grants = createDockerSessionGrants();
    const restart = { operation: 'restart_container', container: 'web' };
    grants.offer('s1', 'call-1', 'verity_docker', restart);
    const allowance = grants.offered('s1', 'call-1')!;
    grants.grant('s1', 'ada', 'reads');
    expect(grants.covers('s1', 'ada', restart)).toBe(false);
    grants.grant('s1', 'ada', allowance);
    expect(grants.covers('s1', 'ada', { container: 'web', operation: 'restart_container' })).toBe(
      true,
    );
    expect(grants.covers('s1', 'ada', { operation: 'restart_container', container: 'db' })).toBe(
      false,
    );
    expect(grants.covers('s1', 'ada', { operation: 'stop_container', container: 'web' })).toBe(
      false,
    );
    expect(grants.covers('s1', 'ada', { operation: 'list_images', extra: true })).toBe(false);
    // A change allowance never stands in for reads either.
    const other = createDockerSessionGrants();
    other.grant('s1', 'ada', allowance);
    expect(other.covers('s1', 'ada', read)).toBe(false);
  });

  it('notes pending Docker cards with what their session answer allows, until withdrawn', () => {
    const grants = createDockerSessionGrants();
    const withdraw = grants.offer('s1', 'call-1', 'verity_docker', read);
    grants.offer('s1', 'call-2', 'verity_docker', { operation: 'stop_container', container: 'c' });
    grants.offer('s1', 'call-3', 'verity_gmail', read);
    grants.offer('s1', 'call-4', 'verity_docker', { operation: 'unknown' });
    expect(grants.offered('s1', 'call-1')).toBe('reads');
    expect(grants.offered('s1', 'call-2')).toMatch(/^change:/);
    expect(grants.offered('s1', 'call-3')).toBeUndefined();
    expect(grants.offered('s1', 'call-4')).toBeUndefined();
    withdraw();
    expect(grants.offered('s1', 'call-1')).toBeUndefined();
  });

  // The read list is what a grant covers. An operation in neither list would be served under
  // a grant if this check ever widened to "not a change"; an operation in both, likewise.
  it('classifies every schema operation as exactly one of read or change', () => {
    const operations = dockerToolRequestSchema.options.map(
      (option) => option.shape.operation.value,
    );
    for (const operation of operations)
      expect(
        DOCKER_READ_OPERATIONS.has(operation) !== DOCKER_CHANGE_OPERATIONS.has(operation),
      ).toBe(true);
    expect(isDockerReadRequest({ operation: 'read_disk_usage' })).toBe(true);
  });
});

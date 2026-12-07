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
    grants.grant('s1', 'ada');
    expect(grants.covers('s1', 'ada', read)).toBe(true);
    // Another person's turn, a turn without a person, or another session needs its own card.
    expect(grants.covers('s1', 'bob', read)).toBe(false);
    expect(grants.covers('s1', undefined, read)).toBe(false);
    expect(grants.covers('s2', 'ada', read)).toBe(false);
  });

  it('never covers a change or a request it cannot read', () => {
    const grants = createDockerSessionGrants();
    grants.grant('s1', 'ada');
    expect(grants.covers('s1', 'ada', { operation: 'exec', container: 'c', command: ['id'] })).toBe(
      false,
    );
    expect(grants.covers('s1', 'ada', { operation: 'restart_container', container: 'c' })).toBe(
      false,
    );
    expect(grants.covers('s1', 'ada', { operation: 'list_images', extra: true })).toBe(false);
  });

  it('notes only pending read cards, until they are withdrawn', () => {
    const grants = createDockerSessionGrants();
    const withdraw = grants.offer('s1', 'call-1', 'verity_docker', read);
    grants.offer('s1', 'call-2', 'verity_docker', { operation: 'stop_container', container: 'c' });
    grants.offer('s1', 'call-3', 'verity_gmail', read);
    expect(grants.offered('s1', 'call-1')).toBe(true);
    expect(grants.offered('s1', 'call-2')).toBe(false);
    expect(grants.offered('s1', 'call-3')).toBe(false);
    withdraw();
    expect(grants.offered('s1', 'call-1')).toBe(false);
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

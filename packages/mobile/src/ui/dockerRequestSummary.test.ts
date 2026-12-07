import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { dockerRequestSummary, quoteDockerCommand } from './dockerRequestSummary.js';
import { permissionSummary } from './permissionSummary.js';

/** The server's own lists, read from its source: the app must not offer a session
 *  allowance for an operation the server would never let one cover, nor hide it. */
function serverOperations(name: 'DOCKER_READ_OPERATIONS' | 'DOCKER_CHANGE_OPERATIONS'): string[] {
  const source = readFileSync(
    new URL('../../../server/src/docker-tool-request.ts', import.meta.url),
    'utf8',
  );
  const body = new RegExp(`${name}[^=]*= new Set\\(\\[([^\\]]*)\\]`, 'u').exec(source)?.[1];
  if (body === undefined) throw new Error(`${name} not found`);
  return [...body.matchAll(/'([a-z_]+)'/gu)].map((match) => match[1] ?? '');
}

function requestFor(operation: string): Record<string, unknown> {
  if (operation === 'exec') return { operation, container: 'web', command: ['df', '-h'] };
  if (operation.endsWith('_container') || operation === 'read_logs' || operation === 'read_stats')
    return { operation, container: 'web' };
  return { operation };
}

describe('dockerRequestSummary', () => {
  it('offers the session allowance for exactly the operations the server reads', () => {
    const reads = serverOperations('DOCKER_READ_OPERATIONS');
    const changes = serverOperations('DOCKER_CHANGE_OPERATIONS');
    expect(reads.length).toBeGreaterThan(0);
    expect(changes).toContain('exec');
    for (const operation of reads)
      expect(dockerRequestSummary(requestFor(operation))?.readOnly, operation).toBe(true);
    for (const operation of changes)
      expect(dockerRequestSummary(requestFor(operation))?.readOnly, operation).toBe(false);
  });

  it('shows the exec arguments exactly as they run', () => {
    const summary = dockerRequestSummary({
      operation: 'exec',
      container: 'web',
      command: ['sh', '-c', 'rm -rf /tmp/x'],
      timeoutSeconds: 90,
    });
    expect(summary).toMatchObject({
      title: 'Run command',
      container: 'web',
      command: ['sh', '-c', 'rm -rf /tmp/x'],
      readOnly: false,
    });
    expect(summary?.detail).toContain('90 seconds');
  });

  // The card is the only guard on `exec`; arguments that read alike would let a command run
  // that the approver did not see.
  it('keeps argument boundaries visible', () => {
    expect(quoteDockerCommand(['ls', 'a b'])).not.toBe(quoteDockerCommand(['ls', 'a', 'b']));
    expect(quoteDockerCommand(['sh', '-c', 'rm -rf /tmp/x'])).toBe("sh -c 'rm -rf /tmp/x'");
    expect(quoteDockerCommand(['echo', "it's"])).toBe("echo 'it'\\''s'");
    expect(quoteDockerCommand(['printf', 'a\nrm -rf /'])).toBe("printf $'a\\nrm -rf /'");
    expect(quoteDockerCommand(['true', ''])).toBe("true ''");
    expect(quoteDockerCommand(['echo', 'a\u2028b'])).toBe("echo $'a\\u2028b'");
    expect(
      dockerRequestSummary({ operation: 'exec', container: 'web', command: ['ls', 'a b'] })
        ?.commandLine,
    ).toBe("docker exec web ls 'a b'");
  });

  it('describes the log window and line count', () => {
    expect(
      dockerRequestSummary({
        operation: 'read_logs',
        container: 'verity-server',
        tail: 50,
        window: { since: '2026-12-07T10:00:00Z' },
      })?.detail,
    ).toBe('From 2026-12-07T10:00:00Z until now · up to 50 lines');
  });

  it('leaves requests it does not recognise to the generic card', () => {
    expect(dockerRequestSummary({ operation: 'prune' })).toBeNull();
    expect(dockerRequestSummary({ operation: 'read_logs' })).toBeNull();
    expect(dockerRequestSummary({ operation: 'exec', container: 'web', command: 'ls' })).toBeNull();
    expect(dockerRequestSummary('list_containers')).toBeNull();
    // A field the card does not show must not run unseen behind a card that looks complete.
    expect(
      dockerRequestSummary({ operation: 'exec', container: 'web', command: ['id'], user: 'root' }),
    ).toBeNull();
  });

  it('titles the inbox entry from the same summary', () => {
    expect(
      permissionSummary('verity_docker', { operation: 'restart_container', container: 'db' }),
    ).toMatchObject({
      title: 'Docker: Restart container?',
      lines: [{ kind: 'text', text: 'Container db' }],
    });
  });
});

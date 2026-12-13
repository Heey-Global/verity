import { deviceApprovalStatementSchema, type EmergencyStopState } from '@verity/secret-contracts';
import { describe, expect, it, vi } from 'vitest';

import type { TransportRequestInit } from './api.js';
import { safeEmergencyStopClient } from './safe-emergency-api.js';
import { emergencyResumeStatement } from './secret-use-approval.js';

const stopped: Extract<EmergencyStopState, { stopped: true }> = {
  projectId: 'shop',
  stopped: true,
  sequence: 7,
  since: '2026-12-13T14:32:00Z',
  cause: { kind: 'canary', secretId: 'secret-backup' },
};
const answer = (body: unknown) =>
  vi.fn<(path: string, init: TransportRequestInit) => Promise<Response>>(
    async () => new Response(JSON.stringify(body)),
  );

describe('safeEmergencyStopClient', () => {
  it('reads, stops and resumes the stop of the project in the path', async () => {
    const request = answer(stopped);
    const client = safeEmergencyStopClient(request);
    await expect(client.get('shop')).resolves.toEqual(stopped);
    await expect(client.stop('shop')).resolves.toEqual(stopped);
    const approval = { statement: {}, signature: 'sig' } as never;
    await client.resume('shop', approval);
    expect(request.mock.calls.map(([path, init]) => [path, init.method])).toEqual([
      ['/projects/shop/safe-secrets/emergency-stop', 'GET'],
      ['/projects/shop/safe-secrets/emergency-stop', 'POST'],
      ['/projects/shop/safe-secrets/emergency-stop/resume', 'POST'],
    ]);
    expect(JSON.parse(request.mock.calls[2]?.[1].body as string)).toEqual({ approval });
  });

  // A state for another project would put that project's stop number on this page, and
  // a resume signed from it would name a stop the person never saw.
  it('refuses a state for another project', async () => {
    const client = safeEmergencyStopClient(answer({ ...stopped, projectId: 'website' }));
    await expect(client.get('shop')).rejects.toThrow('another project');
  });
});

describe('emergencyResumeStatement', () => {
  it('names the number and cause of the stop the person saw, as the Safe parses it', () => {
    const statement = emergencyResumeStatement(stopped, {
      safe: 'a'.repeat(64),
      signerKeyId: 'c'.repeat(64),
      now: Date.parse('2026-12-13T14:40:00.400Z'),
      random: (bytes: number) => new Uint8Array(bytes).fill(7),
    });
    expect(deviceApprovalStatementSchema.parse(statement)).toEqual(statement);
    expect(statement).toMatchObject({
      kind: 'resume',
      projectId: 'shop',
      stopSequence: 7,
      cause: stopped.cause,
    });
  });
});

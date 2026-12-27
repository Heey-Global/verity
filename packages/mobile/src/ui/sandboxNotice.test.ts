import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  networkProtectionUnreachable,
  parseStorageShortfall,
  sandboxNotice,
  sandboxNoticeSubtitle,
  sandboxWarningKind,
} from './sandboxNotice.js';

/** A refusal as a server before the growth breakdown reported it. */
const LEGACY =
  'devcontainer build failed at 2026-12-14 17:10 UTC: Build storage admission rejected: available 43 GiB and 51475107 free inodes; requires 42 GiB estimated growth plus 10 GiB reserve and 2000000 free inodes. Dependency operations hold 25769803776 bytes and 1000000 inodes. Retry after capacity is available or configure an estimate supported by bounded build measurements. Data volume breakdown is not yet complete. Reclamation removed 0 container(s) and 0 image(s) (0.0 GiB apparent upper bound; exclusive layer bytes unavailable), plus 0.0 GiB of build cache. Filesystem free-space change: -0.8 GiB (includes concurrent activity). Protected: 40.0 GiB apparent image bytes pinned by 20 stopped container(s). Retained: No newer image in the managed repository; Stopped-container grace period (1 days); Relay generation still has a sandbox.';

describe('storage shortfall', () => {
  it('reads an older refusal and splits its total into operation and installs', () => {
    expect(parseStorageShortfall(LEGACY)).toEqual({
      availableGiB: 43,
      neededGiB: 52,
      parts: [
        { label: 'This operation', gib: 18 },
        { label: 'Dependency installs', gib: 24 },
        { label: 'Kept free as reserve', gib: 10 },
      ],
      reclaimed: { containers: 0, images: 0, buildCacheGiB: 0 },
    });
  });

  it('reads the growth breakdown, keeping a part it cannot name', () => {
    const shortfall = parseStorageShortfall(
      'Build storage admission rejected: available 20 GiB and 9 free inodes; requires 34 GiB estimated growth plus 10 GiB reserve and 5 free inodes. Estimated growth: 18 GiB for this operation, 4 GiB for the image build in progress, 8 GiB for earlier build attempts, 3 GiB for dependency operations, 1 GiB for snapshots. Retry later.',
    );
    expect(shortfall?.parts).toEqual([
      { label: 'This operation', gib: 18 },
      { label: 'Image build in progress', gib: 4 },
      { label: 'Earlier build attempts', gib: 8 },
      { label: 'Dependency installs', gib: 3 },
      { label: 'snapshots', gib: 1 },
      { label: 'Kept free as reserve', gib: 10 },
    ]);
    expect(shortfall?.neededGiB).toBe(44);
    expect(shortfall?.reclaimed).toBeUndefined();
  });

  it('shows one figure when the operation is the only reservation', () => {
    expect(
      parseStorageShortfall(
        'Build storage admission rejected: available 20 GiB and 9 free inodes; requires 18 GiB estimated growth plus 10 GiB reserve and 5 free inodes.',
      )?.parts,
    ).toEqual([
      { label: 'This operation', gib: 18 },
      { label: 'Kept free as reserve', gib: 10 },
    ]);
  });

  it('presents no breakdown from figures that do not add up', () => {
    // 30 GiB held by installs cannot be part of a 20 GiB total: a subtraction
    // would show a negative need for the operation itself.
    expect(
      parseStorageShortfall(
        `Build storage admission rejected: available 5 GiB and 9 free inodes; requires 20 GiB estimated growth plus 10 GiB reserve and 5 free inodes. Dependency operations hold ${String(30 * 1024 ** 3)} bytes and 1 inodes.`,
      )?.parts,
    ).toEqual([
      { label: 'This operation', gib: 20 },
      { label: 'Kept free as reserve', gib: 10 },
    ]);
  });

  it('reads a message that repeats its opening words in time linear in its length', () => {
    // A pattern with a wildcard between two anchors rescans the rest of the
    // message from every repetition: quadratic, and seconds for a message a
    // server could send. Nothing else would show that — the result is the same.
    const refusal =
      'Build storage admission rejected: available 20 GiB and 9 free inodes; requires 18 GiB estimated growth plus 10 GiB reserve and 5 free inodes. ';
    const hostile =
      refusal +
      'Estimated growth: -'.repeat(200_000) +
      'Reclamation removed 0 container(s) and 0 image(s)'.repeat(200_000);
    const started = performance.now();
    const shortfall = parseStorageShortfall(hostile);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(shortfall?.availableGiB).toBe(20);
    expect(shortfall?.reclaimed).toBeUndefined();
  });

  it('reads no cleanup figures from a reclamation line it cannot parse', () => {
    const refusal =
      'Build storage admission rejected: available 20 GiB and 9 free inodes; requires 18 GiB estimated growth plus 10 GiB reserve and 5 free inodes. ';
    for (const line of [
      'Reclamation removed 2 container(s) and 1 image(s), plus many GiB of build cache.',
      'Reclamation removed some container(s) and 1 image(s), plus 2.5 GiB of build cache.',
      'Reclamation removed 2 container(s) and 1 image(s) and 2.5 GiB of build cache.',
    ])
      expect(parseStorageShortfall(refusal + line)?.reclaimed).toBeUndefined();
    expect(
      parseStorageShortfall(
        `${refusal}Reclamation removed 2 container(s) and 1 image(s) (9.0 GiB apparent), plus 2.5 GiB of build cache.`,
      )?.reclaimed,
    ).toEqual({ containers: 2, images: 1, buildCacheGiB: 2.5 });
  });

  it('is absent for anything that is not a storage refusal', () => {
    expect(parseStorageShortfall('Sandbox image build failed: exit code 1')).toBeUndefined();
    expect(parseStorageShortfall('')).toBeUndefined();
  });
});

describe('sandbox notice', () => {
  it('summarizes a refused rebuild without the raw message', () => {
    const notice = sandboxNotice('rebuild', LEGACY, { running: true });
    expect(notice.title).toBe('Rebuild failed');
    expect(notice.reason).toBe('not enough storage');
    expect(notice.occurredAt?.toISOString()).toBe('2026-12-14T17:10:00.000Z');
    expect(notice.summary).toBe(
      'The server had too little free storage, so nothing was started. Your sandbox keeps running as before.',
    );
    // The detail is the server's message, unchanged, for whoever needs it.
    expect(notice.detail).toBe(LEGACY);
    expect(sandboxNotice('rebuild', LEGACY).summary).not.toContain('keeps running');
  });

  it('still reports a message it does not recognize', () => {
    const message = 'Sandbox image build failed: feature install exited 1. See the build log.';
    const notice = sandboxNotice('start', message);
    expect(notice).toEqual({
      kind: 'start',
      title: 'Start failed',
      summary: 'Sandbox image build failed: feature install exited 1.',
      detail: message,
    });
    // No recognized cause: the line starts the server's own first sentence.
    expect(sandboxNoticeSubtitle(notice)).toBe('feature install exited 1.');
    // Servers released before the sandbox naming still open with "devcontainer";
    // left unstripped, the subtitle would repeat that prefix instead of the cause.
    expect(
      sandboxNoticeSubtitle(
        sandboxNotice('start', message.replace('Sandbox image', 'devcontainer')),
      ),
    ).toBe('feature install exited 1.');
    expect(sandboxNoticeSubtitle(sandboxNotice('action', ''))).toBe('tap for details');
    expect(sandboxNoticeSubtitle(sandboxNotice('action', `${'long '.repeat(40)}.`))).toHaveLength(
      80,
    );
  });

  it('tells a failed image build from any other server warning', () => {
    // The current server's wording and the one stored by older servers alike;
    // missing either, a failed rebuild would lose its retry.
    expect(sandboxWarningKind(LEGACY)).toBe('rebuild');
    expect(sandboxWarningKind('Sandbox image build failed at 2026-12-24 08:57 UTC: exit 1')).toBe(
      'rebuild',
    );
    // Without the stamp it is not the rebuild's failure: offering a rebuild
    // without cache as its retry would run an action nobody asked for.
    expect(sandboxWarningKind('Sandbox image build failed: exit 1')).toBe('warning');
    expect(sandboxWarningKind('devcontainer build failed: exit 1')).toBe('warning');
    // A warning about something else must not read as a rebuild that never ran.
    const warning = 'Runner supervisor is disabled after boundary attestation failed.';
    expect(sandboxWarningKind(warning)).toBe('warning');
    expect(sandboxNotice(sandboxWarningKind(warning), warning).title).toBe('Sandbox warning');
  });

  it('ignores a time it cannot read instead of failing to render', () => {
    const notice = sandboxNotice('update', 'pull failed.', { occurredAt: new Date('not a date') });
    expect(notice.occurredAt).toBeUndefined();
    expect(sandboxNoticeSubtitle(notice)).toBe('pull failed.');
  });

  it('shows a total that is the sum of the rows under it', () => {
    // 18.2 + 3.1 GiB is 22 GiB rounded once, but its rows read 19 and 4.
    const shortfall = parseStorageShortfall(
      'Build storage admission rejected: available 20 GiB and 9 free inodes; requires 22 GiB estimated growth plus 10 GiB reserve and 5 free inodes. Estimated growth: 19 GiB for this operation, 4 GiB for dependency operations.',
    );
    expect(shortfall?.neededGiB).toBe(33);
  });

  it('names the cause of a storage refusal whose figures were cut off', () => {
    const notice = sandboxNotice('updateRetry', 'Build storage admission rejected', {
      occurredAt: new Date('2026-11-10T12:34:00Z'),
    });
    expect(notice.title).toBe('Retrying after a failed update');
    expect(notice.storage).toBeUndefined();
    expect(sandboxNoticeSubtitle(notice, new Date('2026-11-12T00:00:00Z'), 'UTC')).toBe(
      '10 Nov, 12:34 · not enough storage',
    );
  });

  it('shortens a long first sentence and keeps a verification notice whole', () => {
    const long = `${'word '.repeat(80)}end.`;
    expect(sandboxNotice('action', long).summary).toHaveLength(220);
    expect(sandboxNotice('verification', long).summary).toBe(long);
  });

  it('names the time of day for today and the date otherwise', () => {
    const notice = sandboxNotice('rebuild', LEGACY);
    expect(sandboxNoticeSubtitle(notice, new Date('2026-12-14T20:00:00Z'), 'UTC')).toBe(
      'Today 17:10 · not enough storage',
    );
    expect(sandboxNoticeSubtitle(notice, new Date('2026-12-16T09:00:00Z'), 'UTC')).toBe(
      '14 Dec, 17:10 · not enough storage',
    );
    expect(sandboxNoticeSubtitle(notice, new Date('2027-01-02T09:00:00Z'), 'UTC')).toBe(
      '14 Dec 2026, 17:10 · not enough storage',
    );
    // The reader's day decides, not the server's: 17:10 UTC is already the 15th in Tokyo.
    expect(sandboxNoticeSubtitle(notice, new Date('2026-12-14T20:00:00Z'), 'Asia/Tokyo')).toBe(
      'Today 02:10 · not enough storage',
    );
  });
});

it.each([
  'internal error',
  'upstream unavailable',
  'project session 123 is busy',
  'project 123 has a running dev server',
])('keeps %s in technical details only', (message) => {
  const notice = sandboxNotice('action', message);
  expect(notice.detail).toBe(message);
  expect(notice.summary).not.toContain(message);
  expect(sandboxNoticeSubtitle(notice)).not.toContain(message);
});

it('matches busy only after session on the same line', () => {
  const summary = (message: string) => sandboxNotice('action', message).summary;
  expect(summary('SESSION x is BUSY')).toContain('A session is still running');
  expect(summary('session x\nbusy')).not.toContain('A session is still running');
  expect(summary('busy ' + 'session '.repeat(5000))).not.toContain('A session is still running');
});

describe('unreachable network protection', () => {
  it('recognizes the server message and the raw command older servers stored', async () => {
    // Read from the server: a reworded message would silently become a generic failure.
    const source = await readFile(
      new URL('../../../server/src/project-egress-health.ts', import.meta.url),
      'utf8',
    );
    const message = /PROJECT_EGRESS_UNREACHABLE_MESSAGE =\s+'([^']+)'/u.exec(source)?.[1];
    expect(message).toBeDefined();
    expect(networkProtectionUnreachable(message)).toBe(true);
    expect(
      networkProtectionUnreachable(
        'docker start failed: Host control start failed (service_unreachable); execution outcome may be unknown',
      ),
    ).toBe(true);
    expect(networkProtectionUnreachable('docker start failed: no such image')).toBe(false);
    expect(networkProtectionUnreachable(null)).toBe(false);
  });
});

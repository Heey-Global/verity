import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CaptureLog } from './capture-log.js';
import { CompactProgress } from './compact-progress.js';

const MINUTE = 60_000;
let lines: () => Record<string, unknown>[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  lines = () => warn.mock.calls.map(([line]) => JSON.parse(String(line)) as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('leaves a trace of stage, progress and server load while a capture runs', () => {
  const progress = new CompactProgress();
  const log = new CaptureLog('scheduled', () => progress);
  log.stage('files');
  vi.advanceTimersByTime(2 * MINUTE);
  log.stage('git');
  log.stage('git');
  progress.copied(5000n);
  progress.observe({
    type: 'file',
    path: 'workspaces/private/name',
    size: 7,
    digest: '',
    mode: 0o600,
  });
  vi.advanceTimersByTime(4 * MINUTE);
  log.stage('files');
  vi.advanceTimersByTime(MINUTE);
  log.end('failed');
  log.end('complete');
  log.stage('publication');
  vi.advanceTimersByTime(60 * MINUTE);
  expect(lines().map(({ event, stage }) => [event, stage])).toEqual([
    ['backup-capture-started', 'preparation'],
    ['backup-capture-stage', 'files'],
    ['backup-capture-stage', 'git'],
    ['backup-capture-progress', 'git'],
    ['backup-capture-stage', 'files'],
    ['backup-capture-ended', 'files'],
  ]);
  expect(lines()[3]).toMatchObject({
    kind: 'scheduled',
    elapsedSeconds: 300,
    repositories: 1,
    copiedBytes: '5000',
    files: 1,
    bytes: '7',
    loopDelayMaxMs: expect.any(Number) as number,
    rssBytes: expect.any(Number) as number,
  });
  // Both spells of a stage count, so a long run can be attributed.
  expect(lines().at(-1)).toMatchObject({
    outcome: 'failed',
    stageSeconds: { files: 180, git: 240 },
  });
  expect(new Set(lines().map(({ run }) => run)).size).toBe(1);
  expect(JSON.stringify(lines())).not.toContain('private');
});
it('stops logging stages that flap, but still reports the end', () => {
  const log = new CaptureLog('manual', () => undefined);
  for (let i = 0; i < 500; i++) log.stage(i % 2 ? 'files' : 'git');
  log.end('complete');
  expect(lines()).toHaveLength(52);
  expect(lines().at(-1)).toMatchObject({ event: 'backup-capture-ended', outcome: 'complete' });
});

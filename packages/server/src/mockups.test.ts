import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMPLETE_MOCKUPS_FOCUSED_TOOL, IMPLEMENT_PLAN_DISPLAY } from '@verity/events';
import { EventStore, MOCKUP_HTML_ATTACHMENT } from '@verity/store';
import { Conductor, type Backend, type RunTurnOptions } from '@verity/session';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerAttachmentRoute } from './attachment-route.js';
import {
  HTML_MOCKUP_VIEWPORTS,
  createSessionMockups,
  mockupImage,
  nextMockupRound,
  presentMockupsRequestSchema,
  registerMockupRoutes,
  type SessionMockupActions,
} from './mockups.js';
import type { PlanningDeps } from './planning.js';

/** A minimal PNG header: signature, IHDR length and type, then width and height. */
function png(width: number, height: number, salt = 0): Buffer {
  const bytes = Buffer.alloc(33 + salt);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

/** SOI, an APP0 segment to skip, then a baseline frame header (SOF0). */
function jpeg(width: number, height: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  const sof = Buffer.alloc(11);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(9, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
}

describe('presentMockupsRequestSchema', () => {
  it('requires exactly one file path per screen', () => {
    for (const input of [{}, { path: 'image.png', htmlPath: 'demo.html' }]) {
      expect(
        presentMockupsRequestSchema.safeParse({ screens: [{ name: 'Demo', ...input }] }).success,
      ).toBe(false);
    }
  });
});

describe('mockupImage', () => {
  it('reads the size of PNG and JPEG images', () => {
    expect(mockupImage(png(786, 1704))).toEqual({
      mediaType: 'image/png',
      width: 786,
      height: 1704,
    });
    // The APP0 segment comes first: a reader that took the first segment as the
    // frame would report its bytes as the size and stretch the screen.
    expect(mockupImage(jpeg(1440, 900))).toEqual({
      mediaType: 'image/jpeg',
      width: 1440,
      height: 900,
    });
  });

  it.each([png(0, 100), png(100, 0), jpeg(0, 100), jpeg(100, 0)])(
    'rejects zero image dimensions',
    (bytes) => {
      expect(() => mockupImage(bytes)).toThrow(/positive/);
    },
  );

  it('refuses anything else', () => {
    expect(() => mockupImage(Buffer.from('<svg/>'))).toThrow(/PNG or JPEG/);
  });
});

describe('nextMockupRound', () => {
  const screen = (name: string, attachment: string) => ({
    name,
    attachment,
    mediaType: 'image/png' as const,
    width: 1,
    height: 1,
  });

  it('keeps a mark only for an unchanged image', () => {
    const round = nextMockupRound(
      {
        state: 'pending',
        revision: 3,
        screens: [
          { ...screen('Home', 'a'), verdict: 'approved' },
          { ...screen('Spec', 'b'), verdict: 'discarded' },
          { ...screen('Viewer', 'c'), verdict: 'approved' },
          { ...screen('Help', 'd'), verdict: 'discarded' },
        ],
      },
      [screen('Home', 'a'), screen('Spec', 'b2'), screen('Viewer', 'c2'), screen('Help', 'd')],
    );
    expect(round.revision).toBe(4);
    expect(round.state).toBe('pending');
    // A revised image is a new screen to look at, even where the old one was
    // approved; a discarded image presented again unchanged must not read as new.
    expect(round.screens.map((s) => [s.name, s.verdict])).toEqual([
      ['Home', 'approved'],
      ['Spec', 'open'],
      ['Viewer', 'open'],
      ['Help', 'discarded'],
    ]);
  });

  it('keeps the review open even when every screen is unchanged and approved', () => {
    // Approval marks never end the review; only the user in the chat does.
    const round = nextMockupRound(
      { state: 'pending', revision: 1, screens: [{ ...screen('Home', 'a'), verdict: 'approved' }] },
      [screen('Home', 'a')],
    );
    expect(round.state).toBe('pending');
  });
});

let ctx: TestDb;
let store: EventStore;
let worktree: string;
let app: FastifyInstance;
let mockups: SessionMockupActions;
let dispatchTurn: ReturnType<typeof vi.fn<PlanningDeps['dispatchTurn']>>;

beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  store = new EventStore(ctx.db);
  worktree = mkdtempSync(join(tmpdir(), 'verity-mockups-'));
  writeFileSync(join(worktree, 'home.png'), png(393, 852));
  writeFileSync(join(worktree, 'spec.png'), png(393, 852, 1));
  await store.createSession({ sessionId: 's1', worktree, model: 'm' });
  dispatchTurn = vi.fn<PlanningDeps['dispatchTurn']>(async () => ({
    queued: false,
    accepted: true,
  }));
  mockups = createSessionMockups({ eventStore: store, dispatchTurn });
  app = Fastify();
  registerMockupRoutes(app, { mockups });
  registerAttachmentRoute(app, {
    getAttachment: (hash, maxBytes) => store.getAttachment(hash, maxBytes),
  });
});
afterEach(async () => {
  await app.close();
  rmSync(worktree, { recursive: true, force: true });
});

const present = () =>
  mockups.present('s1', {
    screens: [
      { name: 'Home', path: 'home.png' },
      { name: 'Spec', path: 'spec.png' },
    ],
  });
const post = (payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: '/sessions/s1/mockups', payload });
const queuedTurns = () => ctx.db.selectFrom('queued_turns').selectAll().execute();

describe('presenting mockups', () => {
  it('serves HTML snapshots as inert downloads on the API origin', async () => {
    const html = '<!doctype html><title>Mockup</title>';
    const hash = await store.putAttachment('text/html', Buffer.from(html).toString('base64'));
    const res = await app.inject({ method: 'GET', url: `/attachments/${hash}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/html');
    expect(res.headers['content-disposition']).toBe('attachment; filename="mockup.html"');
    expect(res.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.body).toBe(html);
  });

  it('preserves generic uploads labeled with the reserved mockup MIME type', async () => {
    const bytes = Buffer.from('use an ordinary attachment');
    const hash = await store.putAttachment(MOCKUP_HTML_ATTACHMENT, bytes.toString('base64'));
    const response = await app.inject(`/attachments/${hash}`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/octet-stream');
    expect(response.rawPayload).toEqual(bytes);
  });

  it('refuses to preview an oversized HTML attachment uploaded outside review', async () => {
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 1);
    const hash = await store.putAttachment(MOCKUP_HTML_ATTACHMENT, bytes.toString('base64'), 's1');
    expect((await app.inject(`/sessions/s1/mockup-attachments/${hash}`)).statusCode).toBe(404);
  });

  it('snapshots a mixed HTML and image round', async () => {
    const html =
      '<!doctype html><html><head><title>Demo</title></head><body>Original</body></html>';
    const path = join(worktree, 'demo.html');
    writeFileSync(path, html);
    const generic = await store.putAttachment(
      'application/octet-stream',
      Buffer.from(html).toString('base64'),
    );
    const request = presentMockupsRequestSchema.parse({
      screens: [
        { name: 'Demo', htmlPath: 'demo.html' },
        { name: 'Home', path: 'home.png' },
      ],
    });
    const round = await mockups.present('s1', request);
    writeFileSync(path, html.replace('Original', 'Changed'));
    const htmlAttachment = round.screens[0]!.attachment;
    expect(htmlAttachment).not.toBe(generic);
    expect((await app.inject(`/attachments/${htmlAttachment}`)).statusCode).toBe(404);
    expect(
      (await app.inject(`/sessions/other/mockup-attachments/${htmlAttachment}`)).statusCode,
    ).toBe(404);
    const preview = await app.inject(`/sessions/s1/mockup-attachments/${htmlAttachment}`);
    expect(preview.statusCode).toBe(200);
    expect(preview.body).toContain('Original');
    expect(round.screens.map((screen) => screen.mediaType)).toEqual(['text/html', 'image/png']);
    expect(await store.getAttachment(round.screens[0]!.attachment)).toEqual({
      mediaType: MOCKUP_HTML_ATTACHMENT,
      bytes: Buffer.from(html),
    });
    expect((await store.getSession('s1'))?.mockupReview).toEqual(round);
  });

  it('lays an HTML screen out in its viewport, a phone screen unless asked otherwise', async () => {
    const html = '<!doctype html><html><body>Screen</body></html>';
    writeFileSync(join(worktree, 'phone.html'), html);
    writeFileSync(join(worktree, 'wide.html'), html.replace('Screen', 'Wide'));
    const round = await mockups.present(
      's1',
      presentMockupsRequestSchema.parse({
        screens: [
          { name: 'Phone', htmlPath: 'phone.html' },
          { name: 'Wide', htmlPath: 'wide.html', viewport: 'desktop' },
        ],
      }),
    );
    expect(round.screens.map(({ width, height }) => ({ width, height }))).toEqual([
      HTML_MOCKUP_VIEWPORTS.phone,
      HTML_MOCKUP_VIEWPORTS.desktop,
    ]);
    expect(
      presentMockupsRequestSchema.safeParse({
        screens: [{ name: 'Tablet', htmlPath: 'phone.html', viewport: 'tablet' }],
      }).success,
    ).toBe(false);
  });

  it('refuses an HTML screen the preview would show with holes, naming the fix', async () => {
    writeFileSync(
      join(worktree, 'icons.html'),
      '<!doctype html><html><body><svg viewBox="0 0 1 1"><rect/></svg>Icons</body></html>',
    );
    await expect(
      mockups.present(
        's1',
        presentMockupsRequestSchema.parse({ screens: [{ name: 'Icons', htmlPath: 'icons.html' }] }),
      ),
    ).rejects.toThrow(
      /mockup "Icons" uses content the preview removes: <svg>.*data:image\/svg\+xml/,
    );
    // The refusal names a bounded list, however many distinct tags the file has.
    writeFileSync(
      join(worktree, 'many.html'),
      `<!doctype html><html><body>${Array.from({ length: 30 }, (_, i) => `<x-tag${String(i)}></x-tag${String(i)}>`).join('')}</body></html>`,
    );
    const refusal = await mockups
      .present(
        's1',
        presentMockupsRequestSchema.parse({ screens: [{ name: 'Many', htmlPath: 'many.html' }] }),
      )
      .then(
        () => 'presented',
        (error: unknown) => (error instanceof Error ? error.message : 'not an Error'),
      );
    expect(refusal.match(/<x-tag/g)).toHaveLength(10);
    expect(refusal).toContain(', …. ');
    // Nothing half-presented: the refused file opens no round.
    expect((await store.getSession('s1'))?.mockupReview).toBeUndefined();
  });

  it('preserves a generic upload of the same bytes after HTML publication', async () => {
    const html = '<!doctype html><title>Demo</title>';
    writeFileSync(join(worktree, 'demo.html'), html);
    const round = await mockups.present('s1', {
      screens: [{ name: 'Demo', htmlPath: 'demo.html' }],
    });
    const generic = await store.putAttachment(
      'application/octet-stream',
      Buffer.from(html).toString('base64'),
    );
    expect(generic).not.toBe(round.screens[0]!.attachment);
    expect(await store.getAttachment(generic)).toEqual({
      mediaType: 'application/octet-stream',
      bytes: Buffer.from(html),
    });
  });

  it.each([
    ['missing doctype', Buffer.from('<p>Draft</p>'), /doctype/],
    ['invalid UTF-8', Buffer.from([0xff]), /utf-8/i],
    ['oversized document', Buffer.alloc(2 * 1024 * 1024 + 1), /2 MiB/],
  ])('refuses HTML with %s before publishing a round', async (_label, bytes, error) => {
    writeFileSync(join(worktree, 'demo.html'), bytes);
    await expect(
      mockups.present('s1', {
        screens: [{ name: 'Demo', htmlPath: 'demo.html' }],
      }),
    ).rejects.toThrow(error);
    expect((await store.getSession('s1'))?.mockupReview).toBeUndefined();
  });

  it('rejects a presentation overtaken by a planning restart', async () => {
    const put = store.putAttachment.bind(store);
    vi.spyOn(store, 'putAttachment').mockImplementationOnce(async (...args) => {
      await store.startSessionPlanning('s1');
      return put(...args);
    });
    await expect(present()).rejects.toThrow(/planning changed/);
    expect((await store.getSession('s1'))?.mockupReview).toBeUndefined();
  });

  it('snapshots each image so the round survives a rewritten file', async () => {
    const round = await present();
    expect(round).toMatchObject({ state: 'pending', revision: 1 });
    writeFileSync(join(worktree, 'home.png'), png(10, 10));
    const stored = await store.getAttachment(round.screens[0]!.attachment);
    expect(stored?.mediaType).toBe('image/png');
    expect(mockupImage(stored!.bytes)).toMatchObject({ width: 393, height: 852 });
    expect((await store.getSession('s1'))?.mockupReview).toEqual(round);
  });

  it('replaces the round under review with a revision', async () => {
    await present();
    writeFileSync(join(worktree, 'spec.png'), png(393, 852, 2));
    const next = await mockups.present('s1', { screens: [{ name: 'Spec', path: 'spec.png' }] });
    // A screen left out of the revision is gone from the review, not kept beside it.
    expect(next.revision).toBe(2);
    expect(next.screens.map((screen) => screen.name)).toEqual(['Spec']);
  });

  it.each([
    ['an absolute path', '/etc/passwd', /must be relative/],
    ['a path out of the worktree', '../outside.png', /inside the session worktree/],
  ])('refuses %s', async (_label, path, error) => {
    await expect(mockups.present('s1', { screens: [{ name: 'Home', path }] })).rejects.toThrow(
      error,
    );
    expect((await store.getSession('s1'))?.mockupReview).toBeUndefined();
  });

  it('refuses a symlink that leaves the worktree', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'verity-mockups-outside-'));
    writeFileSync(join(outside, 'secret.png'), png(1, 1));
    symlinkSync(join(outside, 'secret.png'), join(worktree, 'link.png'));
    try {
      await expect(
        mockups.present('s1', { screens: [{ name: 'Home', path: 'link.png' }] }),
      ).rejects.toThrow();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('POST /sessions/:id/mockups', () => {
  it('ends a review manually without changing its screens or starting implementation', async () => {
    await present();
    await mockups.decide('s1', 1, 'Spec', { verdict: 'discarded' });
    const before = (await store.getSession('s1'))!.mockupReview!;
    const response = await post({ action: 'complete', revision: before.revision });
    expect(response.statusCode).toBe(200);
    expect(response.json().mockupReview).toEqual({ ...before, state: 'approved' });
    expect((await store.getSession('s1'))?.mockupReview).toEqual({ ...before, state: 'approved' });
    expect(await store.getAttachment(before.screens[0]!.attachment)).toBeDefined();
    expect(await queuedTurns()).toEqual([]);
    // A retry from the same device must succeed without reopening the review.
    expect((await post({ action: 'complete', revision: before.revision })).statusCode).toBe(200);
    expect(await queuedTurns()).toEqual([]);
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('cannot close a new round from an old review or a retry of its completion', async () => {
    await present();
    await post({ action: 'complete', revision: 1 });
    const next = await present();
    const response = await post({ action: 'complete', revision: 1 });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('stale');
    expect((await store.getSession('s1'))?.mockupReview).toEqual(next);
  });

  it.each([
    { action: 'complete' },
    { action: 'complete', revision: -1 },
    { action: 'complete', revision: 1, verdict: 'approved' },
  ])('requires an explicit revision-bound completion request: %j', async (payload) => {
    const before = await present();
    expect((await post(payload)).statusCode).toBe(400);
    expect((await store.getSession('s1'))?.mockupReview).toEqual(before);
  });

  it('only marks screens, even when every screen is approved', async () => {
    await present();
    for (const screen of ['Home', 'Spec']) {
      const response = await post({ action: 'mark', revision: 1, screen, verdict: 'approved' });
      expect(response.statusCode).toBe(200);
      expect(response.json().mockupReview.state).toBe('pending');
    }
    // The user starts the build in the chat; a mark that queued a turn would
    // start it behind their back.
    expect(await queuedTurns()).toEqual([]);
    expect((await store.getSession('s1'))?.mockupReview?.state).toBe('pending');
  });

  it('discards a screen and takes the mark back', async () => {
    await present();
    const discarded = await post({
      action: 'mark',
      revision: 1,
      screen: 'Spec',
      verdict: 'discarded',
    });
    expect(discarded.json().mockupReview.screens[1]).toMatchObject({ verdict: 'discarded' });
    await post({ action: 'mark', revision: 1, screen: 'Spec', verdict: 'approved' });
    await post({ action: 'mark', revision: 1, screen: 'Spec', verdict: 'open' });
    expect((await store.getSession('s1'))?.mockupReview?.screens[1]?.verdict).toBe('open');
  });

  it('keeps every mark when devices decide at once', async () => {
    const names = Array.from({ length: 8 }, (_, index) => `Screen ${String(index)}`);
    for (const index of names.keys())
      writeFileSync(join(worktree, `${String(index)}.png`), png(10, 10, index));
    await mockups.present('s1', {
      screens: names.map((name, index) => ({ name, path: `${String(index)}.png` })),
    });
    await Promise.all(
      names.map((screen, index) =>
        post({
          action: 'mark',
          revision: 1,
          screen,
          verdict: index % 2 === 0 ? 'approved' : 'discarded',
        }),
      ),
    );
    // pglite serializes transactions on its single connection, so the row lock
    // itself is only exercised when the suite runs against a shared PostgreSQL.
    expect((await store.getSession('s1'))?.mockupReview?.screens.map((s) => s.verdict)).toEqual(
      names.map((_, index) => (index % 2 === 0 ? 'approved' : 'discarded')),
    );
  });

  it.each([
    [{ action: 'mark', revision: 0, screen: 'Home', verdict: 'approved' }, 409, 'stale'],
    [{ action: 'mark', revision: 1, screen: 'Nope', verdict: 'approved' }, 409, 'unknownScreen'],
    // Earlier app versions send comments and a send action; neither may touch the round.
    [
      { action: 'mark', revision: 1, screen: 'Home', verdict: 'comment', comment: 'Bigger' },
      400,
      'invalid',
    ],
    [{ action: 'send', revision: 1 }, 400, 'invalid'],
    // Legacy approvals authorize implementation; never accept them as mere marks.
    [{ action: 'decide', revision: 1, screen: 'Home', verdict: 'approved' }, 400, 'invalid'],
  ])('refuses %j', async (payload, status, code) => {
    const round = await present();
    const response = await post(payload);
    expect(response.statusCode).toBe(status);
    expect(response.json().code).toBe(code);
    expect((await store.getSession('s1'))?.mockupReview).toEqual(round);
    expect(await queuedTurns()).toEqual([]);
  });

  it('refuses marks once the review has ended', async () => {
    await present();
    expect((await mockups.complete('s1')).ok).toBe(true);
    const response = await post({ action: 'mark', revision: 1, screen: 'Home', verdict: 'open' });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('notPending');
  });

  it('revokes the previous review when planning restarts', async () => {
    await present();
    expect(await store.startSessionPlanning('s1')).toBe(true);
    const response = await post({
      action: 'mark',
      revision: 1,
      screen: 'Home',
      verdict: 'approved',
    });
    expect(response.statusCode).toBe(409);
    expect((await store.getSession('s1'))?.mockupReview).toBeUndefined();
  });

  it('answers 404 for an unknown session', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/sessions/missing/mockups',
      payload: { action: 'mark', revision: 1, screen: 'Home', verdict: 'approved' },
    });
    expect(response.statusCode).toBe(404);
  });
});

describe('"Implement plan" in the review', () => {
  const plan = '## Mockups\n- **Home** — x\n- **Spec** — y\n## Steps\n1. Build it';

  async function acceptPlan(markdown = plan) {
    await store.setSessionPlanning('s1', 'active');
    await store.presentSessionPlan('s1', markdown);
    await store.setSessionPlanning('s1', 'implemented');
  }

  it('ends the round and starts exactly one implementation turn with the marks', async () => {
    await acceptPlan();
    await present();
    await mockups.decide('s1', 1, 'Home', { verdict: 'approved' });
    await mockups.decide('s1', 1, 'Spec', { verdict: 'discarded' });
    const response = await post({ action: 'implement', revision: 1 });
    expect(response.statusCode).toBe(200);
    expect(response.json().mockupReview.state).toBe('approved');
    expect((await store.getSession('s1'))?.mockupReview?.state).toBe('approved');
    expect(dispatchTurn).toHaveBeenCalledTimes(1);
    const [sessionId, prompt, opts, dispatchOpts] = dispatchTurn.mock.calls[0]!;
    expect(sessionId).toBe('s1');
    expect(prompt).toContain('- Home: approved\n- Spec: discarded');
    expect(prompt).toContain(`Approved plan (revision 1):\n${plan}`);
    // The review has ended already; the agent must not try to end it again.
    expect(prompt).toContain(`Do not call \`${COMPLETE_MOCKUPS_FOCUSED_TOOL}\``);
    expect(opts).toEqual({});
    expect(dispatchOpts).toEqual({
      displayPrompt: IMPLEMENT_PLAN_DISPLAY,
      queueBehindActiveTurn: true,
    });

    // A retry, or the same tap from a second device, must not start the work twice.
    const retry = await post({ action: 'implement', revision: 1 });
    expect(retry.statusCode).toBe(200);
    expect(dispatchTurn).toHaveBeenCalledTimes(1);
  });

  it('sends the plan only with its own round, never with a later one', async () => {
    await acceptPlan();
    await present();
    expect((await store.getSession('s1'))?.mockupReview?.plan).toBe(true);
    expect((await post({ action: 'implement', revision: 1 })).statusCode).toBe(200);
    expect(dispatchTurn.mock.calls[0]![1]).toContain('Approved plan');

    // planning_plan outlives the plan's work; a round the agent presents later in
    // the session must not carry it, or "Implement" would start the plan again.
    await present();
    expect((await store.getSession('s1'))?.mockupReview?.plan).toBeUndefined();
    expect((await post({ action: 'implement', revision: 2 })).statusCode).toBe(200);
    expect(dispatchTurn).toHaveBeenCalledTimes(2);
    expect(dispatchTurn.mock.calls[1]![1]).not.toContain('Approved plan');
  });

  it('keeps a later round apart from the plan even when its turn fails to start', async () => {
    await acceptPlan();
    await present();
    expect((await post({ action: 'implement', revision: 1 })).statusCode).toBe(200);
    await present();
    dispatchTurn.mockResolvedValueOnce({ queued: false, accepted: false });
    expect((await post({ action: 'implement', revision: 2 })).statusCode).toBe(409);
    // Reopening that round must not reopen the plan's ended mockup half.
    expect((await store.getSession('s1'))?.mockupReview?.plan).toBeUndefined();
    expect((await post({ action: 'implement', revision: 2 })).statusCode).toBe(200);
    expect(dispatchTurn.mock.calls.at(-1)![1]).not.toContain('Approved plan');
  });

  it('never ties a round to a plan without mockups or to a discarded plan', async () => {
    await acceptPlan('## Steps\n1. Build it');
    await present();
    expect((await store.getSession('s1'))?.mockupReview?.plan).toBeUndefined();
    await store.setSessionPlanning('s1', 'discarded');
    await present();
    expect((await store.getSession('s1'))?.mockupReview?.plan).toBeUndefined();
  });

  it('keeps a reopened round with its plan, so a second tap still sends it', async () => {
    await acceptPlan();
    await present();
    dispatchTurn.mockResolvedValueOnce({ queued: false, accepted: false });
    expect((await post({ action: 'implement', revision: 1 })).statusCode).toBe(409);
    expect((await store.getSession('s1'))?.mockupReview?.plan).toBe(true);
    expect((await post({ action: 'implement', revision: 1 })).statusCode).toBe(200);
    expect(dispatchTurn.mock.calls[1]![1]).toContain('Approved plan');
  });

  it('refuses a late tap on a round that ended without building', async () => {
    await acceptPlan();
    await present();
    // Another device ended the review with "End review without building".
    expect((await mockups.complete('s1', 1)).ok).toBe(true);
    const response = await post({ action: 'implement', revision: 1 });
    // A 200 here would close the sheet as if the build had started.
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('ended');
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('answers about the round before asking for a model', async () => {
    const noModel = createSessionMockups({
      eventStore: store,
      dispatchTurn,
      modelForApprover: async () => null,
    });
    await present();
    await present();
    // A stale or repeated tap from someone without a model is about the round.
    expect(await noModel.implement('s1', 1, { userId: 'u1' })).toEqual({
      ok: false,
      code: 'stale',
    });
    expect(await mockups.implement('s1', 2)).toMatchObject({ ok: true });
    expect(await noModel.implement('s1', 2, { userId: 'u1' })).toMatchObject({ ok: true });
    expect(dispatchTurn).toHaveBeenCalledTimes(1);
    await present();
    await expect(noModel.implement('s1', 3, { userId: 'u1' })).rejects.toThrow(/model/);
    expect((await store.getSession('s1'))?.mockupReview?.state).toBe('pending');
  });

  it('answers a session without a review as not pending, not as missing', async () => {
    expect(await mockups.implement('s1', 1)).toEqual({ ok: false, code: 'notPending' });
  });

  it("lets the agent skip a plan's mockups before presenting any", async () => {
    // Without a plan there is nothing to skip, and nothing to end.
    expect((await mockups.complete('s1')).ok).toBe(false);
    await acceptPlan();
    const skipped = await mockups.complete('s1');
    expect(skipped).toMatchObject({ ok: true, review: { state: 'approved', screens: [] } });
    // The ended round moves the progress bar on to Code; a later round is not the plan's.
    expect((await store.getSession('s1'))?.mockupReview?.state).toBe('approved');
    await present();
    expect((await store.getSession('s1'))?.mockupReview?.plan).toBeUndefined();
    if (skipped.ok) expect(mockups.completedNote(skipped.review)).toMatch(/skipped/);
  });

  it('refuses a stale round without starting anything', async () => {
    await present();
    const next = await present();
    const response = await post({ action: 'implement', revision: 1 });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('stale');
    expect((await store.getSession('s1'))?.mockupReview).toEqual(next);
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('opens the round again when the turn cannot start, so the button stays', async () => {
    dispatchTurn.mockResolvedValueOnce({ queued: false, accepted: false });
    const before = await present();
    const response = await post({ action: 'implement', revision: 1 });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('notStarted');
    expect((await store.getSession('s1'))?.mockupReview).toEqual(before);

    dispatchTurn.mockRejectedValueOnce(new Error('dispatch failed'));
    expect((await post({ action: 'implement', revision: 1 })).statusCode).toBe(500);
    expect((await store.getSession('s1'))?.mockupReview).toEqual(before);
  });

  it('runs the implementation for the authenticated user who tapped it', async () => {
    const authed = Fastify();
    authed.decorateRequest('localUserId', null);
    authed.addHook('onRequest', async (request) => {
      request.localUserId = 'u1';
    });
    registerMockupRoutes(authed, { mockups });
    try {
      await present();
      const response = await authed.inject({
        method: 'POST',
        url: '/sessions/s1/mockups',
        payload: { action: 'implement', revision: 1 },
      });
      expect(response.statusCode).toBe(200);
      expect(dispatchTurn).toHaveBeenCalledWith(
        's1',
        expect.any(String),
        {},
        expect.objectContaining({ initiatedBy: { userId: 'u1' } }),
      );
    } finally {
      await authed.close();
    }
  });
});

describe('completing the review', () => {
  it('ends the review with its marks and starts no work itself', async () => {
    await present();
    await mockups.decide('s1', 1, 'Spec', { verdict: 'discarded' });
    const result = await mockups.complete('s1');
    expect(result).toMatchObject({ ok: true, review: { state: 'approved' } });
    const review = (await store.getSession('s1'))?.mockupReview;
    expect(review?.state).toBe('approved');
    expect(review?.screens.map((screen) => screen.verdict)).toEqual(['open', 'discarded']);
    expect(await queuedTurns()).toEqual([]);
  });

  it('answers that nothing is waiting without a review', async () => {
    expect(await mockups.complete('s1')).toEqual({ ok: false, code: 'notPending' });
    await present();
    await mockups.complete('s1');
    expect(await mockups.complete('s1')).toEqual({ ok: false, code: 'notPending' });
  });

  it('reopens a review an earlier version left revising for marks and completion', async () => {
    await present();
    await ctx.db.updateTable('sessions').set({ mockup_review: 'revising' }).execute();
    expect((await store.getSession('s1'))?.mockupReview?.state).toBe('pending');
    expect((await mockups.decide('s1', 1, 'Home', { verdict: 'approved' })).ok).toBe(true);
    expect((await mockups.complete('s1')).ok).toBe(true);
  });
});

describe('mockup review through the real conductor', () => {
  const conductors: Conductor[] = [];
  afterEach(async () => {
    for (const conductor of conductors.splice(0)) {
      await vi.waitFor(() => expect(conductor.isBusy('s1')).toBe(false));
      await conductor.drainOnShutdown();
    }
  });

  // Claude keeps the system prompt of a conversation's first request, so marks that
  // arrive only there on a later turn never reach the agent while this stays green.
  function liveConductor() {
    const runs: RunTurnOptions[] = [];
    const backend: Backend = {
      runnerSupervisorBackend: 'claude-acp',
      run: async (opts) => {
        runs.push(opts);
        await opts.store.appendEvent(opts.storeSessionId ?? 's1', {
          t: 'result',
          usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
          stopReason: 'end_turn',
        });
        return { sessionId: 's1', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({ store, backend, worktreeExists: async () => true });
    conductors.push(conductor);
    return { runs, conductor };
  }

  it('hands the current marks to the agent with the user message', async () => {
    const { runs, conductor } = liveConductor();
    await present();
    await mockups.decide('s1', 1, 'Home', { verdict: 'approved' });
    await mockups.decide('s1', 1, 'Spec', { verdict: 'discarded' });
    // Marks alone start nothing; the next turn is the user's chat message.
    expect(runs).toHaveLength(0);
    await conductor.dispatchTurn('s1', 'Spec bitte mit größerem Titel.');
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]?.prompt).toContain('- Home: approved');
    expect(runs[0]?.prompt).toContain('- Spec: discarded');
    expect(runs[0]?.appendSystemPrompt).not.toContain('## Mockup review');

    await mockups.complete('s1');
    await vi.waitFor(() => expect(conductor.isBusy('s1')).toBe(false));
    await conductor.dispatchTurn('s1', 'Weiter.');
    await vi.waitFor(() => expect(runs).toHaveLength(2));
    // An ended review must not keep telling the agent to wait.
    expect(runs[1]?.prompt).not.toContain('## Mockup review');
    expect(runs[1]?.appendSystemPrompt).not.toContain('## Mockup review');
  });
});

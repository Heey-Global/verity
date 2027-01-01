// Design module: the agent presents rendered mockups and the user marks each screen
// as approved or discarded, then discusses them in the chat. Marks only record the
// user's opinion and never start a turn. The review's "Implement plan" ends it and
// starts the rest of the plan in one step; a user who says so in the chat instead
// has the agent end the review before it goes on. Files are copied into the
// attachment store when presented, so a round in the chat keeps showing what was
// reviewed after the files change.
import { IMPLEMENT_PLAN_DISPLAY, implementAfterMockupsPrompt } from '@verity/events';
import {
  MOCKUP_HTML_ATTACHMENT,
  type EventStore,
  type MockupScreenRecord,
  type MockupVerdict,
  type SessionMockups,
} from '@verity/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_HTML_MOCKUP_BYTES, mockupPreviewLosses } from './mockup-preview.js';
import { approverTurn, type PlanningDeps } from './planning.js';
import { readWorktreeFile } from './worktree-file.js';

const MAX_MOCKUP_SCREENS = 12;
const MAX_MOCKUP_BYTES = 15 * 1024 * 1024;
const screenName = z.string().trim().min(1).max(80);
const screenPath = z.string().trim().min(1).max(1_000);

export const presentMockupsRequestSchema = z
  .object({
    screens: z
      .array(
        z.union([
          z.object({ name: screenName, path: screenPath }).strict(),
          z
            .object({
              name: screenName,
              htmlPath: screenPath,
              viewport: z.enum(['phone', 'desktop']).optional(),
            })
            .strict(),
        ]),
      )
      .min(1)
      .max(MAX_MOCKUP_SCREENS)
      .refine(
        (screens) => new Set(screens.map((screen) => screen.name)).size === screens.length,
        'screen names must be unique',
      ),
  })
  .strict();

export type PresentMockupsRequest = z.infer<typeof presentMockupsRequestSchema>;

/** Enough to act on without echoing a whole document into the error. */
const MAX_LISTED_LOSSES = 10;

/** The fixed screen an HTML mockup is laid out in; the app scales it like a picture. */
export const HTML_MOCKUP_VIEWPORTS = {
  phone: { width: 393, height: 852 },
  desktop: { width: 1280, height: 800 },
} as const;

type HtmlMockupViewport = keyof typeof HTML_MOCKUP_VIEWPORTS;

function mockupHtml(
  name: string,
  bytes: Buffer,
  viewport: HtmlMockupViewport = 'phone',
): Pick<MockupScreenRecord, 'mediaType' | 'width' | 'height'> {
  const html = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!/^\s*<!doctype html\s*>/iu.test(html)) {
    throw new Error('an HTML mockup must start with <!doctype html>');
  }
  // The preview drops these without a trace, so the user would review a screen
  // with holes in it. Refuse it while the agent can still fix the file.
  const losses = mockupPreviewLosses(html);
  if (losses.length > 0) {
    throw new Error(
      `mockup "${name}" uses content the preview removes: ${losses.slice(0, MAX_LISTED_LOSSES).join(', ')}` +
        `${losses.length > MAX_LISTED_LOSSES ? ', …' : ''}. ` +
        'Embed every image, icon and font as a data: URL (an SVG as ' +
        '<img src="data:image/svg+xml;base64,…">), put stylesheets in a <style> element, ' +
        'and draw text fields and menus with styled elements or checkboxes, radios and <details>.',
    );
  }
  return { mediaType: 'text/html', ...HTML_MOCKUP_VIEWPORTS[viewport] };
}

/** Pixel size from the image header: PNG's IHDR, or the first JPEG frame header. */
export function mockupImage(
  bytes: Buffer,
): Pick<MockupScreenRecord, 'mediaType' | 'width' | 'height'> {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return validMockupSize({
      mediaType: 'image/png',
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
    });
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 <= bytes.length && bytes[offset] === 0xff) {
      const marker = bytes[offset + 1]!;
      const length = bytes.readUInt16BE(offset + 2);
      // SOF0–SOF15 carry the frame size; C4 (DHT), C8 (JPG) and CC (DAC) do not.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return validMockupSize({
          mediaType: 'image/jpeg',
          height: bytes.readUInt16BE(offset + 5),
          width: bytes.readUInt16BE(offset + 7),
        });
      if (length < 2) break;
      offset += 2 + length;
    }
  }
  throw new Error('a mockup must be a PNG or JPEG image');
}
function validMockupSize(image: Pick<MockupScreenRecord, 'mediaType' | 'width' | 'height'>) {
  if (image.width <= 0 || image.height <= 0) throw new Error('mockup dimensions must be positive');
  return image;
}
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** The next round: new screens open for review, except a screen that is unchanged
 *  from the round before, which keeps its mark. A discarded screen presented
 *  unchanged therefore stays discarded and never turns into an approval. */
export function nextMockupRound(
  current: SessionMockups,
  screens: readonly Omit<MockupScreenRecord, 'verdict'>[],
): SessionMockups {
  const next = screens.map((screen): MockupScreenRecord => {
    const before = current.screens.find((old) => old.name === screen.name);
    const kept = before !== undefined && before.attachment === screen.attachment;
    return { ...screen, verdict: kept ? before.verdict : 'open' };
  });
  return { state: 'pending', revision: current.revision + 1, screens: next };
}

export type MockupDecision = { verdict: MockupVerdict };

export type MockupActionResult =
  | { ok: true; review: SessionMockups }
  | {
      ok: false;
      code: 'notFound' | 'stale' | 'notPending' | 'unknownScreen' | 'notStarted' | 'ended';
    };

export interface MockupDeps {
  eventStore: Pick<EventStore, 'getSession' | 'updateSessionMockups' | 'putAttachment'>;
  /** Starts the turn the review's "Implement plan" asks for. */
  dispatchTurn?: PlanningDeps['dispatchTurn'];
  modelForApprover?: PlanningDeps['modelForApprover'];
}

export function createSessionMockups(deps: MockupDeps) {
  const store = deps.eventStore;

  return {
    completedNote: completedMockupsNote,
    presentedNote: presentedMockupsNote,

    /** Snapshot the files and open a new round. Answers the stored round. */
    async present(sessionId: string, request: PresentMockupsRequest): Promise<SessionMockups> {
      const session = await store.getSession(sessionId);
      if (!session) throw new Error('session not found');
      const screens: Omit<MockupScreenRecord, 'verdict'>[] = [];
      for (const screen of request.screens) {
        const html = 'htmlPath' in screen;
        const bytes = await readWorktreeFile(
          session.worktree,
          html ? screen.htmlPath : screen.path,
          {
            label: `mockup "${screen.name}" ${html ? 'htmlPath' : 'path'}`,
            maxBytes: html ? MAX_HTML_MOCKUP_BYTES : MAX_MOCKUP_BYTES,
            tooLarge: `mockup "${screen.name}" exceeds ${html ? '2 MiB' : '15 MB'}`,
          },
        );
        const format = html ? mockupHtml(screen.name, bytes, screen.viewport) : mockupImage(bytes);
        const attachment = await store.putAttachment(
          html ? MOCKUP_HTML_ATTACHMENT : format.mediaType,
          bytes.toString('base64'),
          html ? sessionId : undefined,
        );
        screens.push({ name: screen.name, attachment, ...format });
      }
      const stored = await store.updateSessionMockups(
        sessionId,
        (current) => nextMockupRound(current, screens),
        session.planningRevision,
      );
      if (!stored) throw new Error('session missing or planning changed while preparing mockups');
      return stored;
    },

    /** Record one screen's mark. A mark never starts work, not even the last approval. */
    async decide(
      sessionId: string,
      revision: number,
      name: string,
      decision: MockupDecision,
    ): Promise<MockupActionResult> {
      let failure: MockupActionResult | undefined;
      const stored = await store.updateSessionMockups(sessionId, (current) => {
        if (current.revision !== revision) failure = { ok: false, code: 'stale' };
        else if (current.state !== 'pending') failure = { ok: false, code: 'notPending' };
        else if (!current.screens.some((screen) => screen.name === name))
          failure = { ok: false, code: 'unknownScreen' };
        if (failure) return undefined;
        return {
          ...current,
          screens: current.screens.map((screen) =>
            screen.name === name ? { ...screen, verdict: decision.verdict } : screen,
          ),
        };
      });
      if (!stored) return failure ?? { ok: false, code: 'notFound' };
      return { ok: true, review: stored };
    },

    /** End a review without changing its marks or starting work. A device supplies
     *  the revision it saw so a new round cannot be closed by an old screen. */
    async complete(sessionId: string, revision?: number): Promise<MockupActionResult> {
      let failure: MockupActionResult | undefined;
      const stored = await store.updateSessionMockups(sessionId, (current) => {
        if (revision !== undefined && current.revision !== revision) {
          failure = { ok: false, code: 'stale' };
          return undefined;
        }
        // Retrying the same device request is safe, but the agent's existing
        // no-revision call still reports that there was nothing left to close.
        if (revision !== undefined && current.state === 'approved') return current;
        // The agent skips a plan's mockups before presenting any (the user said so
        // in the chat): an ended round without screens closes the plan's half, so
        // the progress bar moves on to Code.
        if (revision === undefined && current.planOpen && current.state !== 'pending')
          return { state: 'approved', revision: current.revision + 1, screens: [] };
        if (current.state !== 'pending' && current.state !== 'revising') {
          failure = { ok: false, code: 'notPending' };
          return undefined;
        }
        return { ...current, state: 'approved' };
      });
      if (!stored) return failure ?? { ok: false, code: 'notFound' };
      return { ok: true, review: stored };
    },

    /**
     * "Implement plan" in the review: end the round and start the rest of the plan
     * as one step. Only the request that ends the round starts a turn, so a retry
     * or a second device answers with the ended round and starts nothing. When the
     * turn cannot start, the round opens again, so the button is not lost.
     */
    async implement(
      sessionId: string,
      revision: number,
      initiatedBy?: { userId: string },
      useInstanceOwner?: boolean,
    ): Promise<MockupActionResult> {
      const dispatchTurn = deps.dispatchTurn;
      if (!dispatchTurn) throw new Error('mockup review cannot start work without a dispatcher');
      const session = await store.getSession(sessionId);
      if (!session) return { ok: false, code: 'notFound' };
      if (!session.mockupReview) return { ok: false, code: 'notPending' };
      // Answer a stale or ended round before asking for a model, so a late tap gets
      // the answer about the round and not one about the person's model choice.
      const early = endedImplement(session.mockupReview, revision);
      if (early) return early;
      // Before the round ends: a missing model must leave the review in place.
      const { model, turnUser } = await approverTurn(
        deps,
        session,
        initiatedBy,
        useInstanceOwner,
        'Choose an available model before implementing this plan.',
      );
      let failure: MockupActionResult | undefined;
      let ended = false;
      let ofPlan = false;
      const stored = await store.updateSessionMockups(sessionId, (current) => {
        const early = endedImplement(current, revision);
        if (early?.ok) return current;
        if (early) failure = early;
        else if (current.state !== 'pending' && current.state !== 'revising')
          failure = { ok: false, code: 'notPending' };
        if (failure) return undefined;
        ended = true;
        ofPlan = current.plan === true;
        return { ...current, state: 'approved', implemented: true };
      });
      if (!stored) return failure ?? { ok: false, code: 'notFound' };
      if (!ended) return { ok: true, review: stored };
      const reopen = () =>
        store.updateSessionMockups(sessionId, (current) =>
          current.revision === revision && current.state === 'approved'
            ? {
                ...current,
                state: 'pending',
                implemented: false,
                ...(ofPlan ? { plan: true as const } : {}),
              }
            : undefined,
        );
      // Only the plan's own round carries it: a later round in the session would
      // otherwise start a plan that was already carried out or discarded.
      const plan =
        ofPlan && session.planningPlan != null && session.planningRevision !== undefined
          ? { revision: session.planningRevision, markdown: session.planningPlan }
          : undefined;
      let accepted: boolean;
      try {
        const result = await dispatchTurn(
          sessionId,
          implementAfterMockupsPrompt(stored.screens, plan),
          model === undefined ? {} : { model },
          {
            displayPrompt: IMPLEMENT_PLAN_DISPLAY,
            queueBehindActiveTurn: true,
            ...(turnUser === undefined ? {} : { initiatedBy: { userId: turnUser } }),
          },
        );
        accepted = result.accepted !== false;
      } catch (error) {
        await reopen();
        throw error;
      }
      if (!accepted) {
        await reopen();
        return { ok: false, code: 'notStarted' };
      }
      return { ok: true, review: stored };
    },
  };
}

/** What "Implement plan" answers without starting anything: a round that moved on,
 *  its own retry (the round it already ended), or a round ended without building. */
function endedImplement(current: SessionMockups, revision: number): MockupActionResult | undefined {
  if (current.revision !== revision) return { ok: false, code: 'stale' };
  if (current.state !== 'approved') return undefined;
  return current.implemented ? { ok: true, review: current } : { ok: false, code: 'ended' };
}

/** The chat renders the round from this result, so it keeps showing what was presented
 *  after later rounds replace the session's review. */
function presentedMockupsNote(review: SessionMockups) {
  return {
    presented: true,
    mockupRevision: review.revision,
    screens: review.screens,
    note: 'Verity shows the mockups in the chat; the user marks each screen and explains in the chat. End your turn now and do not implement the rest of the plan until the user starts it with "Implement plan" in the review or tells you in the chat to implement.',
  };
}

/** What the agent hears after ending the review, or after skipping a plan's mockups. */
function completedMockupsNote(review: SessionMockups): string {
  return review.screens.length === 0
    ? "The plan's mockups are skipped. Continue implementing the plan as the user asked."
    : 'The mockup review has ended. Continue implementing as the user asked, keeping the approved screens and leaving out discarded ones.';
}

export type SessionMockupActions = ReturnType<typeof createSessionMockups>;

const sessionParams = z.object({ id: z.string().min(1) });
const decideBody = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('mark'),
      revision: z.number().int().nonnegative(),
      screen: z.string().min(1).max(80),
      verdict: z.enum(['approved', 'discarded', 'open']),
    })
    .strict(),
  z
    .object({
      action: z.literal('complete'),
      revision: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      action: z.literal('implement'),
      revision: z.number().int().nonnegative(),
    })
    .strict(),
]);

const ERRORS: Record<Exclude<MockupActionResult, { ok: true }>['code'], [number, string]> = {
  notFound: [404, 'session not found'],
  stale: [409, 'The mockups were updated. Please review the current ones.'],
  notPending: [409, 'These mockups are not waiting for review.'],
  unknownScreen: [409, 'This screen is not part of the current mockups.'],
  notStarted: [409, 'The implementation could not start. Please try again.'],
  // Neutral: the agent may have ended it on an "implement" in the chat and be
  // building already, so the text must not ask for the work a second time.
  ended: [409, 'This review has already ended. Check the chat before asking for the build.'],
};

/** `POST /sessions/:id/mockups` — mark a screen, end the current review, or
 * end it with "Implement plan". Only `implement` starts work: marks and `complete`
 * never queue a turn. */
export function registerMockupRoutes(
  app: FastifyInstance,
  deps: { mockups: SessionMockupActions; authEnabled?: (() => boolean) | undefined },
): void {
  app.post('/sessions/:id/mockups', async (request, reply) => {
    const { id } = sessionParams.parse(request.params);
    const body = decideBody.safeParse(request.body);
    if (!body.success) {
      reply.code(400);
      return {
        error: 'Mark a screen, or end or implement the current review, with its revision.',
        code: 'invalid',
      };
    }
    const { data } = body;
    const result =
      data.action === 'implement'
        ? await deps.mockups.implement(
            id,
            data.revision,
            request.localUserId ? { userId: request.localUserId } : undefined,
            deps.authEnabled?.() === false,
          )
        : data.action === 'complete'
          ? await deps.mockups.complete(id, data.revision)
          : await deps.mockups.decide(id, data.revision, data.screen, { verdict: data.verdict });
    if (!result.ok) {
      const [status, error] = ERRORS[result.code];
      reply.code(status);
      return { error, code: result.code };
    }
    return { mockupReview: result.review };
  });
}

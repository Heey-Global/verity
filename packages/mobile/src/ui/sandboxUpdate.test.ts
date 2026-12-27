import { describe, expect, it } from 'vitest';

import { inboxItems, inboxView } from './inbox.js';
import { projectCardState } from './projectCardState.js';
import type { ProjectRecord, SandboxUpdate } from '../api.js';
import {
  isSecuritySandboxUpdate,
  sandboxUpdateAlertMessage,
  sandboxUpdateBlockedDetail,
  sandboxUpdateBlockedInboxMessage,
  sandboxUpdateIndicator,
  sandboxUpdateLastFailure,
  sandboxUpdateNeedsAttention,
  sandboxUpdateProgress,
  sandboxUpdateSummary,
} from './sandboxUpdate.js';
import { sandboxUpdateSchema } from '../sandbox-update-schema.js';

function update(overrides: Partial<SandboxUpdate> = {}): SandboxUpdate {
  return {
    state: 'available',
    kind: 'normal',
    category: 'software',
    reason: null,
    current: 'old',
    target: 'new',
    currentVersion: null,
    currentRevision: null,
    targetVersion: null,
    targetRevision: null,
    selfRepair: 'converging',
    turnBlocked: false,
    blockedBy: [],
    lastRepairFailure: null,
    ...overrides,
  };
}

describe('sandboxUpdateNeedsAttention', () => {
  it('stays silent while Verity is still rebuilding the sandbox', () => {
    // The regression this guards: every Server restart re-creates the whole
    // fleet, so `available` alone would raise a flag on every project after
    // every update.
    expect(sandboxUpdateNeedsAttention(update({ selfRepair: 'converging' }))).toBe(false);
  });

  it('reports a sandbox whose automatic repair keeps failing', () => {
    expect(sandboxUpdateNeedsAttention(update({ selfRepair: 'stalled' }))).toBe(true);
  });

  it('reports a failed rebuild even when no container remains to inspect', () => {
    expect(sandboxUpdateNeedsAttention(update({ state: 'unknown', selfRepair: 'stalled' }))).toBe(
      true,
    );
  });

  it('reports an update a live turn has been holding off', () => {
    // The silent failure this guards: a project running an agent loop defers the
    // recreate on every reconcile tick, forever and by design. Read through
    // `selfRepair` alone this is indistinguishable from the fleet-wide minute
    // after a Server update — so the operator is shown "Verity is rebuilding
    // this sandbox" about a rebuild that will not start until they cancel the
    // turn, and the one case where there IS something to do is the one case that
    // draws nothing.
    expect(
      sandboxUpdateNeedsAttention(update({ turnBlocked: true, selfRepair: 'converging' })),
    ).toBe(true);
  });

  it('says nothing about an up-to-date or missing status', () => {
    expect(sandboxUpdateNeedsAttention(update({ state: 'current', selfRepair: 'stalled' }))).toBe(
      false,
    );
    expect(sandboxUpdateNeedsAttention(update({ state: 'current', turnBlocked: true }))).toBe(
      false,
    );
    expect(sandboxUpdateNeedsAttention(undefined)).toBe(false);
  });
});

describe('isSecuritySandboxUpdate', () => {
  it('accepts either the category or the older kind field', () => {
    expect(isSecuritySandboxUpdate(update({ category: 'security' }))).toBe(true);
    expect(isSecuritySandboxUpdate(update({ category: null, kind: 'security' }))).toBe(true);
    expect(isSecuritySandboxUpdate(update())).toBe(false);
    expect(isSecuritySandboxUpdate(undefined)).toBe(false);
  });

  it('lets the category overrule the older kind rather than or-ing the two', () => {
    // A Server that sets both is the newer one, and its `category` is the finer
    // verdict. Or-ing them would let `kind: 'security'` — which the old checker
    // set for anything it could not tell apart — re-flag an update the new field
    // deliberately classified as ordinary.
    expect(isSecuritySandboxUpdate(update({ category: 'software', kind: 'security' }))).toBe(false);
    expect(isSecuritySandboxUpdate(update({ category: 'configuration', kind: 'security' }))).toBe(
      false,
    );
    expect(isSecuritySandboxUpdate(update({ category: 'security', kind: 'normal' }))).toBe(true);
  });
});

describe('sandboxUpdateSummary', () => {
  it('has nothing to say about a current sandbox', () => {
    expect(sandboxUpdateSummary(update({ state: 'current' }))).toBeNull();
    expect(sandboxUpdateSummary(undefined)).toBeNull();
  });

  it('separates "Verity is on it" from "Verity gave up"', () => {
    expect(sandboxUpdateSummary(update({ selfRepair: 'converging' }))).toContain('rebuilding');
    expect(sandboxUpdateSummary(update({ selfRepair: 'stalled' }))).toContain('stuck');
  });

  it('explains a stalled repair whose missing container makes image state unknown', () => {
    expect(sandboxUpdateSummary(update({ state: 'unknown', selfRepair: 'stalled' }))).toContain(
      'could not be rebuilt',
    );
  });

  it('names a missed security fix as such in both states', () => {
    expect(sandboxUpdateSummary(update({ category: 'security' }))).toContain('Security update');
    expect(sandboxUpdateSummary(update({ category: 'security', selfRepair: 'stalled' }))).toContain(
      'Security update stuck',
    );
  });

  it('tells the operator what to do about a turn-blocked update instead of calling it stuck', () => {
    // The Server raises `selfRepair: 'stalled'` alongside `turnBlocked` — the
    // enum has no member of its own, so the existing glyph keeps working on
    // installed apps. Falling through to the `stalled` wording would therefore
    // describe a rebuild that has failed, which is the opposite of what happened:
    // nothing failed, and the operator holds the only thing that would move it.
    const blocked = sandboxUpdateSummary(
      update({ turnBlocked: true, blockedBy: ['turn'], selfRepair: 'stalled' }),
    );
    expect(blocked).toBe('Update waiting for a turn to finish — cancel it to update now');
    expect(blocked).not.toContain('stuck');
    expect(
      sandboxUpdateSummary(
        update({
          turnBlocked: true,
          blockedBy: ['turn'],
          selfRepair: 'stalled',
          category: 'security',
        }),
      ),
    ).toBe('Security update waiting for a turn to finish — cancel it to update now');
  });
});

describe('sandboxUpdateIndicator', () => {
  it('draws nothing while Verity is still rebuilding the sandbox', () => {
    // The regression the whole change exists to prevent: an icon on every project
    // for the first minute after every Server update.
    expect(sandboxUpdateIndicator(update({ selfRepair: 'converging' }))).toBeUndefined();
    expect(sandboxUpdateIndicator(update({ state: 'current' }))).toBeUndefined();
    expect(sandboxUpdateIndicator(update({ state: 'unknown' }))).toBeUndefined();
    expect(sandboxUpdateIndicator(undefined)).toBeUndefined();
  });

  it('warns once the repair has stopped happening', () => {
    expect(sandboxUpdateIndicator(update({ selfRepair: 'stalled' }))).toEqual({
      label: 'Sandbox update stuck',
      icon: 'alert-triangle',
      tone: 'attention',
    });
  });

  it('raises a stuck security update to the shield rather than a louder triangle', () => {
    expect(sandboxUpdateIndicator(update({ selfRepair: 'stalled', category: 'security' }))).toEqual(
      {
        label: 'Security update stuck',
        icon: 'shield',
        tone: 'danger',
      },
    );
  });

  it('draws a waiting glyph, not a fault glyph, while a turn holds the update off', () => {
    // A triangle here sends the operator looking for a broken sandbox. Nothing is
    // broken: the recreate is ready and is declining to end a turn it has no
    // business ending.
    expect(
      sandboxUpdateIndicator(
        update({ turnBlocked: true, blockedBy: ['turn'], selfRepair: 'stalled' }),
      ),
    ).toEqual({
      label: 'Update waiting for a turn',
      icon: 'clock',
      tone: 'attention',
    });
  });

  it('keeps the shield on a security update a turn is holding off', () => {
    // The reason for the wait does not make the missing fix less urgent, so this
    // one deliberately does NOT soften to the clock.
    expect(
      sandboxUpdateIndicator(
        update({
          turnBlocked: true,
          blockedBy: ['turn'],
          selfRepair: 'stalled',
          category: 'security',
        }),
      ),
    ).toEqual({ label: 'Security update waiting for a turn', icon: 'shield', tone: 'danger' });
  });
});

describe('sandboxUpdateAlertMessage', () => {
  const project = { owner: 'heey-global', repo: 'verity' };

  it('describes a stalled update as something Verity failed to do', () => {
    const message = sandboxUpdateAlertMessage(project, update({ selfRepair: 'stalled' }));
    expect(message).toContain('could not update heey-global/verity');
    expect(message).toContain('recreate its container and retry');
  });

  it('does not blame Verity for an update a turn is holding off', () => {
    // The silent failure this guards: the Server raises `stalled` for a blocked
    // update too, so the untouched wording would tell the operator that the
    // rebuild failed and offer a retry — of a request the Server refuses for as
    // long as the turn runs. Both halves are wrong, and neither one shows up as an
    // error anywhere.
    const message = sandboxUpdateAlertMessage(
      project,
      update({ turnBlocked: true, blockedBy: ['turn'], selfRepair: 'stalled' }),
    );
    expect(message).toContain('has a turn in flight');
    expect(message).toContain('Cancel the turn first');
    expect(message).toContain('recreating the container now would end it');
    expect(message).not.toContain('could not update');
    expect(message).not.toContain('retry');
  });

  it('names a missing security fix in either case', () => {
    for (const overrides of [{}, { turnBlocked: true }]) {
      expect(
        sandboxUpdateAlertMessage(project, update({ category: 'security', ...overrides })),
      ).toContain('missing a security fix');
    }
  });
});

describe('sandboxUpdateLastFailure', () => {
  const failure = { at: '2026-11-10T14:41:24.000Z', message: 'Build storage admission rejected' };
  // An earlier refusal shown without a time reads as the outcome of the attempt
  // running now; while a retry waits for the build slot it is not.
  it('dates the failure and calls it the previous attempt while a retry is running', () => {
    expect(sandboxUpdateLastFailure(update({ lastRepairFailure: failure }), 'UTC')).toBe(
      'Retrying — the previous automatic rebuild failed 10 Nov 2026, 14:41: Build storage admission rejected',
    );
  });

  it('calls it the latest attempt once the Server reports the update stalled', () => {
    expect(
      sandboxUpdateLastFailure(
        update({ selfRepair: 'stalled', lastRepairFailure: failure }),
        'UTC',
      ),
    ).toBe('Last automatic rebuild failed 10 Nov 2026, 14:41: Build storage admission rejected');
  });

  it('says nothing without a failure, for a current sandbox, or for an unreadable time', () => {
    expect(sandboxUpdateLastFailure(update(), 'UTC')).toBeNull();
    expect(
      sandboxUpdateLastFailure(update({ state: 'current', lastRepairFailure: failure }), 'UTC'),
    ).toBeNull();
    expect(
      sandboxUpdateLastFailure(update({ lastRepairFailure: { ...failure, at: 'later' } }), 'UTC'),
    ).toBeNull();
  });
});

describe('what holds a blocked update', () => {
  // The Server's `turnBlocked` also covers a running dev server and a shared
  // preview. Every sentence used to ask for a turn to be cancelled, which sent
  // people looking for a turn that was not running while the update stayed put.
  const blocked = (blockedBy: string[], overrides: Partial<SandboxUpdate> = {}) =>
    update({ turnBlocked: true, selfRepair: 'stalled', blockedBy, ...overrides });
  const project = { owner: 'heey-global', repo: 'verity' };

  it('names a dev server and asks for it to stop', () => {
    const update = blocked(['dev_server']);
    expect(sandboxUpdateIndicator(update)?.label).toBe('Update waiting for a dev server');
    expect(sandboxUpdateSummary(update)).toContain('stop it to update now');
    expect(sandboxUpdateBlockedDetail(update)).toContain('stop the dev server first');
    expect(sandboxUpdateAlertMessage(project, update)).toContain('has a running dev server');
    expect(sandboxUpdateBlockedInboxMessage(update)).toContain('dev server');
    for (const text of [
      sandboxUpdateSummary(update),
      sandboxUpdateBlockedDetail(update),
      sandboxUpdateAlertMessage(project, update),
      sandboxUpdateBlockedInboxMessage(update),
    ])
      expect(text).not.toMatch(/turn/i);
  });

  it('names a shared preview and asks for sharing to stop', () => {
    const update = blocked(['preview']);
    expect(sandboxUpdateIndicator(update)?.label).toBe('Update waiting for a preview');
    expect(sandboxUpdateSummary(update)).toContain('stop sharing');
    expect(sandboxUpdateAlertMessage(project, update)).toContain('shared as a preview');
    expect(sandboxUpdateBlockedDetail(update)).not.toMatch(/turn/i);
  });

  it('puts a turn first when several things hold the sandbox', () => {
    // The turn is what a recreate would kill outright.
    expect(sandboxUpdateIndicator(blocked(['preview', 'turn']))?.label).toBe(
      'Update waiting for a turn',
    );
  });

  it('names no remedy when the Server did not say, or said something new', () => {
    // An older Server sends no reasons, a newer one may send members this app
    // does not know. Guessing "turn" for either repeats the original mistake.
    for (const update of [blocked([]), blocked(['backup'])]) {
      expect(sandboxUpdateIndicator(update)?.label).toBe('Update waiting');
      expect(sandboxUpdateSummary(update)).toBe('Update waiting for project activity to finish');
      expect(sandboxUpdateAlertMessage(project, update)).not.toMatch(/turn/i);
    }
  });

  it('keeps the shield for a security update whatever holds it', () => {
    expect(sandboxUpdateIndicator(blocked(['preview'], { category: 'security' }))).toEqual({
      label: 'Security update waiting for a preview',
      icon: 'shield',
      tone: 'danger',
    });
  });
});

it('describes the fixed nightly schedule and recovery after the image is current', () => {
  expect(sandboxUpdateSummary(update({ scheduledTonight: true }))).toContain(
    '03:00–05:00 server time',
  );
  expect(
    sandboxUpdateSummary(
      update({
        state: 'current',
        recovery: { state: 'ready', at: 1, detail: 'All services recovered' },
      }),
    ),
  ).toContain('back online');
  expect(
    sandboxUpdateSummary(
      update({
        state: 'current',
        recovery: { state: 'failed', at: 1, detail: 'web did not restart' },
      }),
    ),
  ).toContain('web did not restart');
});

it('names the blocker after a missed nightly window instead of promising tonight', () => {
  expect(
    sandboxUpdateSummary(
      update({ scheduledTonight: true, overdue: true, blockedBy: ['dev_server'] }),
    ),
  ).toBe('Update missed its nightly window — still waiting for a running dev server');
  expect(sandboxUpdateSummary(update({ overdue: true, blockedBy: ['unknown'] }))).toContain(
    'activity verification',
  );
});

it('shows replacement failures ahead of generic unknown-image repair status', () => {
  expect(
    sandboxUpdateSummary(
      update({
        state: 'unknown',
        selfRepair: 'stalled',
        recovery: { state: 'failed', at: 1, detail: 'Replacement failed' },
      }),
    ),
  ).toBe('Update recovery failed — Replacement failed');
});

it.each(['turn', 'dev_server', 'preview', 'unknown'] as const)(
  'reports overdue %s updates consistently when also scheduled tonight',
  (blocker) => {
    const value = update({ scheduledTonight: true, overdue: true, blockedBy: [blocker] });
    for (const message of [
      sandboxUpdateBlockedDetail(value),
      sandboxUpdateBlockedInboxMessage(value),
      sandboxUpdateAlertMessage({ owner: 'test', repo: 'project' }, value),
    ]) {
      expect(message).toContain('missed its nightly window');
      expect(message).not.toMatch(/scheduled for tonight|will update between/i);
    }
  },
);

it('keeps current-image recovery failures visible in project cards, inbox and alerts', () => {
  const value = update({
    state: 'current',
    selfRepair: 'converging',
    recovery: {
      state: 'failed',
      at: 1,
      detail: 'web did not restart',
    },
  });
  const project = {
    id: 'p',
    owner: 'test',
    repo: 'web',
    state: 'active',
    provisionError: null,
    sandboxUpdate: value,
  } as ProjectRecord;
  expect(sandboxUpdateNeedsAttention(value)).toBe(true);
  expect(projectCardState(project).note?.label).toBe('Recovery failed');
  expect(inboxItems({ sessions: [], projects: [project], now: 2 })[0]?.message).toContain(
    'web did not restart',
  );
  expect(sandboxUpdateIndicator(value)?.label).toBe('Update recovery failed');
  expect(sandboxUpdateAlertMessage(project, value)).toContain('web did not restart');
});

it('does not reuse a dismissed blocked-update key for a later recovery failure', () => {
  const blocked: ProjectRecord = {
    containerName: 'c',
    kind: 'github',
    imageRef: null,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-11-03T09:00:00Z',
    id: 'p',
    owner: 'test',
    repo: 'web',
    state: 'active',
    provisionError: null,
    sandboxUpdate: update({ turnBlocked: true }),
    inboxDismissed: [],
  };
  const key = inboxItems({ sessions: [], projects: [blocked], now: 1 })[0]!.key;
  const dismissed = { ...blocked, inboxDismissed: [key] };
  expect(inboxView({ sessions: [], projects: [dismissed], now: 2 }).visible).toHaveLength(0);
  const failed = {
    ...dismissed,
    sandboxUpdate: update({
      state: 'current',
      recovery: {
        state: 'failed',
        at: 3,
        detail: 'web did not restart',
      },
    }),
  };
  const view = inboxView({ sessions: [], projects: [failed], now: 4 });
  expect(view.visible).toHaveLength(1);
  const next = {
    ...failed,
    sandboxUpdate: {
      ...failed.sandboxUpdate,
      recovery: {
        state: 'failed' as const,
        at: 5,
        detail: 'web did not restart',
      },
    },
  };
  expect(inboxItems({ sessions: [], projects: [next], now: 6 })[0]!.key).not.toBe(
    view.visible[0]!.key,
  );
});

describe('sandboxUpdateProgress', () => {
  const since = '2026-12-21T20:55:00.000Z';

  it("names the replacement's phase instead of the generic rebuilding line", () => {
    const queued = update({ progress: { phase: 'queued', ahead: 2, since } });
    expect(sandboxUpdateSummary(queued)).toBe('Update queued');
    expect(sandboxUpdateProgress(queued)?.detail).toMatch(/^2 builds are ahead of this one\./);
    expect(
      sandboxUpdateProgress(update({ progress: { phase: 'queued', ahead: 1, since } }))?.detail,
    ).toMatch(/^One build is ahead/);
    expect(
      sandboxUpdateSummary(update({ progress: { phase: 'building', ahead: null, since } })),
    ).toBe('Building the sandbox image');
    expect(
      sandboxUpdateSummary(update({ progress: { phase: 'applying', ahead: null, since } })),
    ).toBe('Applying the update');
  });

  it('keeps the blocked wording, which names what would move the update', () => {
    const blocked = update({
      turnBlocked: true,
      blockedBy: ['turn'],
      progress: { phase: 'queued', ahead: 1, since },
    });
    expect(sandboxUpdateSummary(blocked)).toMatch(/waiting for a turn to finish/);
  });

  it('ignores a phase it does not know and keeps the previous wording', () => {
    const unknown = update({ progress: { phase: 'verifying', ahead: null, since } });
    expect(sandboxUpdateProgress(unknown)).toBeNull();
    expect(sandboxUpdateSummary(unknown)).toBe(
      'Update pending — Verity is rebuilding this sandbox',
    );
  });

  it('drops a malformed progress instead of failing the project', () => {
    const parsed = sandboxUpdateSchema.parse({ ...update(), progress: { phase: 3 } });
    expect(parsed.progress).toBeUndefined();
    expect(sandboxUpdateSchema.parse(update()).progress).toBeUndefined();
  });
});

it('counts only actionable updates and suppresses a missing container during switching', () => {
  const projects = [
    'scheduled',
    'waiting',
    'queued',
    'building',
    'switching',
    'updated',
    'failed',
  ].map(
    (phase, i) =>
      ({
        id: String(i),
        owner: 'test',
        repo: 'web',
        state: phase === 'switching' ? 'failed' : 'active',
        provisionError: null,
        sandboxUpdate: update({
          turnBlocked: true,
          selfRepair: 'stalled',
          lifecycle: {
            phase: phase as NonNullable<SandboxUpdate['lifecycle']>['phase'],
            revision: 1,
            attemptId: 'one',
            targetVersion: '2',
            phaseSince: 0,
            blockers: ['turn'],
            names: ['Deploy staging'],
            attention: { required: phase === 'failed' },
            reasonCode: 'build',
          },
        }),
      }) as ProjectRecord,
  );
  expect(inboxItems({ sessions: [], projects: projects.slice(0, 6), now: 2 })).toHaveLength(0);
  expect(inboxItems({ sessions: [], projects, now: 2 })).toMatchObject([
    {
      tag: 'Update',
      message: 'The new version couldn’t be built. Your current sandbox keeps running.',
    },
  ]);
  expect(sandboxUpdateSummary(projects[1]!.sandboxUpdate)).toContain('Deploy staging');
  expect(projectCardState(projects[4]!).note?.label).toBe('Switching');
});

it('asks on Home about a wait that needs someone, without calling it a failure', () => {
  const project = {
    id: 'p',
    owner: 'test',
    repo: 'web',
    state: 'active',
    provisionError: null,
    sandboxUpdate: update({
      lifecycle: {
        phase: 'waiting',
        revision: 1,
        attemptId: 'one',
        targetVersion: '2',
        phaseSince: 0,
        blockers: ['turn'],
        attention: { required: true },
        primaryAction: 'stop',
      },
    }),
  } as ProjectRecord;
  expect(inboxItems({ sessions: [], projects: [project], now: 2 })).toMatchObject([
    {
      tag: 'Update',
      tone: 'neutral',
      message: 'Another session has kept the update waiting for more than an hour.',
      actions: [{ label: 'View update' }],
    },
  ]);
});

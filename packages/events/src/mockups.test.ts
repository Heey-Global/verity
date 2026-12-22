import { describe, expect, it } from 'vitest';
import {
  MOCKUPS_FIRST_PROMPT,
  implementAfterMockupsPrompt,
  mockupReviewPrompt,
  planningDesignNote,
  type DesignLevel,
} from './mockups.js';
import {
  BUILD_MOCKUPS_DISPLAY,
  COMPLETE_MOCKUPS_FOCUSED_TOOL,
  IMPLEMENT_PLAN_DISPLAY,
  PRESENT_MOCKUPS_FOCUSED_TOOL,
  PRESENT_MOCKUPS_TOOL,
  isPresentMockupsTool,
  planAcceptanceDisplay,
} from './planning.js';

describe('isPresentMockupsTool', () => {
  it.each([
    PRESENT_MOCKUPS_TOOL,
    `mcp__verity__${PRESENT_MOCKUPS_TOOL}`,
    `verity_${PRESENT_MOCKUPS_TOOL}`,
    'verity_mockups_present',
    'mcp__verity__verity_mockups_present',
  ])('recognizes %s', (name) => {
    // The chat shows the gallery only for calls it recognizes; a backend's own
    // qualification that slips through leaves the review without its images.
    expect(isPresentMockupsTool(name)).toBe(true);
  });

  it.each(['mcp__other__verity_present_mockups', 'verity_present_plan', 'present_mockups'])(
    'ignores %s',
    (name) => {
      expect(isPresentMockupsTool(name)).toBe(false);
    },
  );
});

describe('design prompts', () => {
  it('asks for mockups of every UI change only at the required level', () => {
    const levels: DesignLevel[] = ['off', 'on_request', 'required'];
    const requiring = levels.filter((level) => /requires mockups/.test(planningDesignNote(level)));
    expect(requiring).toEqual(['required']);
  });

  it('tells the agent to stop after presenting', () => {
    expect(MOCKUPS_FIRST_PROMPT).toContain(PRESENT_MOCKUPS_TOOL);
    expect(MOCKUPS_FIRST_PROMPT).toMatch(/end your turn/);
  });

  it('guides web drafts to HTML while keeping PNG and JPEG for image drafts', () => {
    expect(MOCKUPS_FIRST_PROMPT).toMatch(/For web UI drafts, default to self-contained HTML/);
    expect(MOCKUPS_FIRST_PROMPT).toContain('htmlPath');
    expect(MOCKUPS_FIRST_PROMPT).toContain('the preview does not run JavaScript');
    expect(MOCKUPS_FIRST_PROMPT).toContain('submit a PNG or JPEG as path');
  });

  it('waits for the review to start the build, and ends a chat-started review first', () => {
    expect(MOCKUPS_FIRST_PROMPT).toContain(`"${IMPLEMENT_PLAN_DISPLAY}" in the review`);
    // Without the complete call the review bar and Home item stay after a chat-started build.
    expect(MOCKUPS_FIRST_PROMPT).toContain(COMPLETE_MOCKUPS_FOCUSED_TOOL);
    expect(MOCKUPS_FIRST_PROMPT).toMatch(/tell you in the chat to implement/);
    expect(MOCKUPS_FIRST_PROMPT).not.toMatch(/every screen was approved/);
  });
});

describe('mockupReviewPrompt', () => {
  const screens = [
    { name: 'Home', verdict: 'approved' as const },
    { name: 'Spec', verdict: 'discarded' as const },
    { name: 'Settings', verdict: 'open' as const },
  ];

  it('hands every mark to the agent while the round is under review', () => {
    const prompt = mockupReviewPrompt({ state: 'pending', screens });
    expect(prompt).toContain('- Home: approved');
    expect(prompt).toContain('- Spec: discarded');
    expect(prompt).toContain('- Settings: not marked yet');
    expect(prompt).toContain(PRESENT_MOCKUPS_FOCUSED_TOOL);
    expect(prompt).toContain(COMPLETE_MOCKUPS_FOCUSED_TOOL);
  });

  it('never reads approved marks as an instruction to build', () => {
    // All screens approved is still only an opinion: the user starts the build.
    const prompt = mockupReviewPrompt({
      state: 'pending',
      screens: screens.map((screen) => ({ ...screen, verdict: 'approved' as const })),
    });
    expect(prompt).toMatch(/implement the rest of a plan, until the user starts it/);
    expect(prompt).toContain(`"${IMPLEMENT_PLAN_DISPLAY}" in the review`);
  });

  it.each([
    ['no review', undefined],
    ['an ended review', { state: 'approved', screens }],
    ['a review never presented', { state: null, screens: [] }],
  ])('adds nothing for %s', (_label, review) => {
    expect(mockupReviewPrompt(review)).toBe('');
  });
});

describe('implementAfterMockupsPrompt', () => {
  const screens = [
    { name: 'Home', verdict: 'approved' as const },
    { name: 'Spec', verdict: 'discarded' as const },
    { name: 'Settings', verdict: 'open' as const },
  ];

  it('hands the agent the marks and the approved plan', () => {
    const prompt = implementAfterMockupsPrompt(screens, { revision: 4, markdown: '# Plan' });
    expect(prompt).toContain('- Home: approved\n- Spec: discarded\n- Settings: not marked');
    expect(prompt).toContain('Approved plan (revision 4):\n# Plan');
    expect(prompt).toMatch(/do not build discarded screens/);
  });

  it('asks for what the mockups show when no plan listed them', () => {
    expect(implementAfterMockupsPrompt(screens, undefined)).toContain(
      'Implement what the mockups show now',
    );
  });

  it('keeps the agent from ending a review the Server already ended', () => {
    // A second complete call would only report "not pending" and confuse the agent.
    expect(implementAfterMockupsPrompt(screens, undefined)).toContain(
      `Do not call \`${COMPLETE_MOCKUPS_FOCUSED_TOOL}\``,
    );
  });
});

describe('planAcceptanceDisplay', () => {
  it('names the mockups when the plan lists them, and the implementation otherwise', () => {
    expect(planAcceptanceDisplay('## Mockups\n- **Home** — x\n## Steps\n1. Do it')).toBe(
      BUILD_MOCKUPS_DISPLAY,
    );
    expect(planAcceptanceDisplay('## Steps\n1. Do it')).toBe(IMPLEMENT_PLAN_DISPLAY);
    expect(planAcceptanceDisplay(undefined)).toBe(IMPLEMENT_PLAN_DISPLAY);
  });
});

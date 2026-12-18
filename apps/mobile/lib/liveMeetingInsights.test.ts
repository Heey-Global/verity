import { meetingRequestFromPrompt } from './liveMeetingAnswers';
import { meetingQuestionKey, meetingRequestPrompt, researchPrompt } from './liveMeetingInsights';

test('uses the same identity for spoken and typed variants of a question', () => {
  expect(meetingQuestionKey('Verity, recherchiere mal, Was kostet das?')).toBe(
    meetingQuestionKey('was kostet das'),
  );
  expect(meetingQuestionKey('Was kostet das?')).not.toBe(
    meetingQuestionKey('Was kostet etwas anderes?'),
  );
});

test('keeps research and direct requests in the same meeting context', () => {
  expect(
    researchPrompt('meeting-1', 'Is the deadline still Friday?', 'The schedule changed.'),
  ).toContain('Research this point raised during live meeting meeting-1');
  expect(
    meetingRequestPrompt('meeting-1', 'What do you think?', 'The schedule changed.'),
  ).toContain('The schedule changed.');
});

// Both entry points must carry the budget: spoken fact checks may be classified
// as direct requests, bypassing a research-only instruction.
test.each([researchPrompt, meetingRequestPrompt])(
  'bounds meeting research without losing answer correlation',
  (buildPrompt) => {
    const prompt = buildPrompt(
      'meeting-1',
      'Is Friday correct?',
      'Friday was mentioned.',
      'request-1',
    );
    expect(prompt).toContain('at most 2 targeted web searches');
    expect(prompt).toContain('at most 3 relevant source pages');
    expect(prompt).toContain('under 120 words');
    expect(prompt).toContain('Markdown bullet points');
    expect(prompt).toContain('Never invent facts or citations');
    expect(prompt).toContain('Do not create a plan, delegate to other agents');
    expect(meetingRequestFromPrompt(prompt, 'meeting-1')).toMatchObject({
      request: 'Is Friday correct?',
      requestId: 'request-1',
    });
  },
);

test.each([researchPrompt, meetingRequestPrompt])(
  'preserves the complete question title through history, independently of the spoken wording',
  (buildPrompt) => {
    const title = 'What is the \"monthly\" price?\nIncluding tax?';
    const prompt = buildPrompt(
      'meeting-1',
      'research its monthly price',
      'context',
      'request-1',
      'question-price',
      title,
    );
    expect(meetingRequestFromPrompt(prompt, 'meeting-1')).toMatchObject({
      request: 'research its monthly price',
      questionId: 'question-price',
      questionTitle: title,
    });
  },
);

// Without the project the agent searches nothing; a parsed card must still read back
// the request and its reference when the knowledge part sits between them.
test('points a meeting request at the bound project without changing what reads it back', () => {
  const prompt = researchPrompt(
    'meeting-1',
    'Is the backup nightly?',
    'We back up daily.',
    '1700000000000-abc',
    undefined,
    undefined,
    { projectId: 'p1', name: 'team/verity' },
  );
  expect(prompt).toContain('verity_assistant action "knowledge" and projectId "p1"');
  expect(prompt).toContain('verity_knowledge operation "search"');
  expect(meetingRequestFromPrompt(prompt, 'meeting-1')).toMatchObject({
    request: 'Is the backup nightly?',
    requestId: '1700000000000-abc',
  });
  expect(researchPrompt('meeting-1', 'Is it?', 'Talk.')).not.toContain('verity_knowledge');
});

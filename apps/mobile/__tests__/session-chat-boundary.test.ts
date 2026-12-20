import { readFileSync } from 'node:fs';
import { join } from 'node:path';

it('keeps overview publications outside the unchanged chat render boundary', () => {
  const source = readFileSync(join(__dirname, '../app/session/[id].tsx'), 'utf8');
  const guard = readFileSync(
    join(__dirname, '../components/verity/guardAssistantSession.tsx'),
    'utf8',
  );
  // The exported chat must pass through the memoized guard so overview updates
  // with unchanged chat props stop before reaching the transcript.
  expect(source).toMatch(
    /export const SessionChat = guardAssistantSession\(function SessionChat\(/,
  );
  expect(guard).toMatch(/return memo\(function GuardedSessionChat\(props: Props\)/);
});

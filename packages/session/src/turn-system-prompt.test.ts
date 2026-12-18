import { describe, expect, it } from 'vitest';
import {
  APP_HELP_SYSTEM_PROMPT,
  BREVITY_SYSTEM_PROMPT,
  LOCAL_PROJECT_SYSTEM_PROMPT,
  DOCUMENT_PROJECT_SYSTEM_PROMPT,
  PULL_REQUEST_SYSTEM_PROMPT,
  PROJECT_REPOSITORIES_SYSTEM_PROMPT,
  REPO_CONVENTIONS_SYSTEM_PROMPT,
} from '@verity/events';
import {
  resumeSystemPrompt,
  formatBrokeredSecretAliases,
  turnSystemPrompt,
} from './turn-system-prompt.js';

describe('required work completion instructions', () => {
  it.each(
    (['github', 'forgejo', 'local', 'documents'] as const)
      .flatMap((host) => [turnSystemPrompt(host), turnSystemPrompt(host, true)])
      .concat(resumeSystemPrompt('github'), resumeSystemPrompt('github', true)),
  )('does not lose the wait contract on a host switch or resume', (prompt) => {
    expect(prompt).toContain('Wait for required reviews and tests to finish');
    expect(prompt).toContain('wait or poll');
    expect(prompt).toContain('exit status');
    expect(prompt).toContain('managed continuation');
  });
});

it.each([
  turnSystemPrompt('github'),
  turnSystemPrompt('local', true),
  resumeSystemPrompt('github'),
  resumeSystemPrompt('github', true),
])(
  'distinguishes waiting for approval from execution failure across fresh and resumed contexts',
  (prompt) => {
    expect(prompt).toContain('awaiting_approval means a user decision is pending');
    expect(prompt).toContain('not that the action failed or ran');
    expect(prompt).toContain('Do not repeatedly request the same approval');
  },
);

describe('communication instructions', () => {
  it.each([
    turnSystemPrompt('github'),
    turnSystemPrompt('forgejo'),
    turnSystemPrompt('local'),
    resumeSystemPrompt('github'),
  ])('keeps concise replies and visible progress in every context', (prompt) => {
    // Existing sessions otherwise keep the old communication policy indefinitely.
    expect(prompt).toContain(BREVITY_SYSTEM_PROMPT);
    expect(prompt).toContain('a few sentences or short bullets');
    expect(prompt).toContain('60 seconds');
    expect(prompt).toContain('affected file paths');
    expect(prompt).toContain('analysis or explanation');
  });
});

// A local project must receive the same managed-start contract as a GitHub project.
describe('development server instructions', () => {
  it.each(['github', 'forgejo', 'local'] as const)(
    'requires managed starts for %s projects',
    (host) => {
      const prompt = turnSystemPrompt(host);
      expect(prompt).toContain('including plain requests such as "start the web server"');
      expect(prompt).toContain('Check `verity-dev-server list` first');
      expect(prompt).toContain('do not start a replacement directly');
      expect(prompt).toContain('must never substitute for add/start');
      expect(prompt).toContain('an existing direct process is not permission to bypass the tool');
      expect(prompt).toContain('enable Local or Shared online');
    },
  );
});

// Without the section a fresh session answers "where do I connect GitHub?" from
// memory and describes a path instead of handing over a link the app can open.
// Resumed contexts are left out on purpose: they already carry it from their
// fresh turn, and the tool description reaches them through tools/list.
describe('app help instructions', () => {
  it.each(['github', 'forgejo', 'local'] as const)(
    'points fresh contexts at the help tool for %s projects',
    (host) => {
      expect(turnSystemPrompt(host)).toContain(APP_HELP_SYSTEM_PROMPT);
    },
  );

  it('keeps the resume prompt free of it', () => {
    expect(resumeSystemPrompt('github')).not.toContain(APP_HELP_SYSTEM_PROMPT);
  });
});

// An agent told to use `gh` on Forgejo fails on its first pull request, and one
// told to use `verity-repo` on GitHub loses the proven workflow; each host must
// get exactly its own instructions.
describe('pull request instructions per code host', () => {
  it('keeps gh for GitHub projects', () => {
    const prompt = turnSystemPrompt('github');
    expect(prompt).toContain(PULL_REQUEST_SYSTEM_PROMPT);
    expect(prompt).not.toContain('verity-repo pr create');
  });

  it('sends Forgejo projects to verity-repo and away from gh', () => {
    const prompt = turnSystemPrompt('forgejo');
    expect(prompt).not.toContain(PULL_REQUEST_SYSTEM_PROMPT);
    expect(prompt).not.toContain(LOCAL_PROJECT_SYSTEM_PROMPT);
    expect(prompt).toContain("This project's code host is Forgejo");
    expect(prompt).toContain('verity-repo pr create');
    expect(prompt).toContain('verity-repo pr ready');
    expect(prompt).not.toContain('gh pr ready');
  });

  it('gives local projects no remote workflow at all', () => {
    const prompt = turnSystemPrompt('local');
    expect(prompt).toContain(LOCAL_PROJECT_SYSTEM_PROMPT);
    expect(prompt).not.toContain(PULL_REQUEST_SYSTEM_PROMPT);
    expect(prompt).not.toContain('verity-repo pr create');
  });
});

describe('trusted Skills core', () => {
  it('requires loading situational procedures and preserves the legacy fallback', () => {
    const core = turnSystemPrompt('local', true);
    expect(core).toContain('verity skill read <name>');
    expect(core).toContain('dev-server');
    expect(core).toContain('No remote publishing is configured');
    expect(core).not.toContain('verity-dev-server add');
    // Repository discovery is shared with compact contexts; legacy branch policy is not.
    expect(core).not.toContain(REPO_CONVENTIONS_SYSTEM_PROMPT);
    expect(Buffer.byteLength(core)).toBeLessThan(9500);
    expect(turnSystemPrompt('local')).toContain('verity-dev-server');
  });
});

it('keeps special Documents sessions separate from local Code projects', () => {
  const prompt = turnSystemPrompt('documents');
  expect(prompt).toContain(DOCUMENT_PROJECT_SYSTEM_PROMPT);
  expect(prompt).not.toContain(LOCAL_PROJECT_SYSTEM_PROMPT);
  expect(prompt).not.toContain(PULL_REQUEST_SYSTEM_PROMPT);
});

it('keeps compact Documents contexts out of the remote branch workflow', () => {
  const prompt = turnSystemPrompt('documents', true);
  expect(prompt).toContain('Documents working copy publishes automatically');
  expect(prompt).toContain('Use the code working directory');
  expect(prompt).not.toContain('for remote work');
});

// A resumed or compacted agent must discover modules before advising a project switch.
describe('project repository instructions', () => {
  it.each(
    (['github', 'forgejo', 'local'] as const)
      .flatMap((host) => [turnSystemPrompt(host), turnSystemPrompt(host, true)])
      .concat(resumeSystemPrompt('github'), resumeSystemPrompt('github', true)),
  )('keeps repository discovery available across initialization and resume', (prompt) => {
    expect(prompt).toContain(PROJECT_REPOSITORIES_SYSTEM_PROMPT);
    expect(prompt).toContain('verity repo repository list');
    expect(prompt).toContain('verity repo repository open <repository-id>');
    expect(prompt).toContain('--repository <id>');
    expect(prompt).toContain('A 403 alone does not establish missing authorization');
  });

  it('keeps document-only initialization free of repository workflows', () => {
    expect(turnSystemPrompt('documents')).not.toContain(PROJECT_REPOSITORIES_SYSTEM_PROMPT);
    expect(turnSystemPrompt('documents', true)).not.toContain(PROJECT_REPOSITORIES_SYSTEM_PROMPT);
  });
});

describe('Doppler names within the prompt budget', () => {
  it('includes qualified names from small bindings alongside a large default binding', () => {
    const bareNames = Array.from({ length: 200 }, (_, index) => `DEFAULT_${index}`);
    const prompt = formatBrokeredSecretAliases([
      ...bareNames,
      'billing/dev/API_KEY',
      'portal/prod/DEPLOY_KEY',
    ]);
    expect(prompt).toContain('DEFAULT_0, billing/dev/API_KEY, portal/prod/DEPLOY_KEY, DEFAULT_1');
    expect(prompt).toContain('(102 more omitted)');
    expect(prompt).toContain(
      'Bare names come from the secrets stored in Verity, otherwise from the default Doppler config',
    );
  });

  it('applies the byte limit while including names from multiple bindings', () => {
    const bareNames = Array.from({ length: 90 }, (_, index) => `${'A'.repeat(190)}_${index}`);
    const prompt = formatBrokeredSecretAliases([...bareNames, 'billing/dev/API_KEY']);
    expect(prompt).toContain(`${bareNames[0]}, billing/dev/API_KEY`);
    expect(prompt).toContain('more omitted');
    expect(Buffer.byteLength(prompt, 'utf8')).toBeLessThan(9 * 1024);
  });
});

describe.each(['github', 'forgejo', 'local', 'documents'] as const)(
  'workspace policy for %s',
  (host) => {
    it.each([false, true])('covers initialization and resume (compact=%s)', (compact) => {
      for (const prompt of [turnSystemPrompt(host, compact), resumeSystemPrompt(host, compact)]) {
        expect(prompt).toMatch(
          /Reply (?:to the operator in the language they are using|in the user's language)/,
        );
        expect(prompt).toContain('Write repository and knowledge artifacts in English');
        expect(prompt).toMatch(
          /unless repository instructions say otherwise|follow the repository/,
        );
        expect(prompt).toContain(
          'Edit the Wiki only on explicit request or confirmation of the concrete change; Verity then publishes those edits after the turn. Decision records, Conflicts/ and rewrites of log.md are never published from the working copy.',
        );
        expect(prompt).not.toContain('Push + PR');
        if (host === 'documents') {
          expect(prompt).toContain('No Git, push or PR actions here');
          expect(prompt).not.toContain(PROJECT_REPOSITORIES_SYSTEM_PROMPT);
          expect(prompt).not.toContain('Local commits save checkpoints');
        } else {
          expect(prompt).toContain(
            'Local commits save checkpoints without code review. The commit hook scans for secrets.',
          );
          if (host === 'local') {
            expect(prompt).toContain(
              'No remote publishing is configured. Do not offer a push or PR.',
            );
            expect(prompt).not.toContain('Code host:');
          } else {
            expect(prompt).toContain(`Code host: ${host}`);
            expect(prompt).toContain('Review new changes before pushing.');
            expect(prompt).toContain('review-ready PR for a connected code host');
          }
        }
      }
    });
  },
);

import type { SessionDirectory, SessionFileEntry } from '@verity/mobile';

import { isLegacyFileName, resolveChatFileName } from './chatFileReferences';

function entry(path: string, kind: SessionFileEntry['kind'] = 'file'): SessionFileEntry {
  return { path, name: path.split('/').pop()!, kind, size: null, modifiedAt: null };
}

function lookup(
  folders: Record<string, SessionFileEntry[]>,
  { truncated = false, active = () => true }: { truncated?: boolean; active?: () => boolean } = {},
) {
  const listSessionFiles = jest.fn(
    async (_session, path = '', root = 'worktree'): Promise<SessionDirectory> => ({
      path,
      entries: folders[`${root}:${path}`] ?? [],
      truncated: truncated && root === 'worktree',
    }),
  );
  return {
    result: resolveChatFileName({
      client: { listSessionFiles },
      sessionId: 'session',
      hasProject: true,
      name: 'Workshop brief.pdf',
      active,
    }),
    listSessionFiles,
  };
}

it('recognizes file labels while leaving ordinary commands and identifiers as code', () => {
  for (const name of ['Workshop brief.pdf', 'Agenda.md', 'layout.png', 'draft.docx']) {
    expect(isLegacyFileName(name)).toBe(true);
  }
  for (const code of [
    'npm run build',
    'cat report.pdf',
    'git add README.md',
    'process.env.NODE_ENV',
    'foo.bar()',
    '../draft.pdf',
  ]) {
    expect(isLegacyFileName(code)).toBe(false);
  }
});

it('resolves a unique exact match inside the project Wiki', async () => {
  const { result, listSessionFiles } = lookup({
    'knowledge:': [entry('insights', 'directory'), entry('.text', 'directory')],
    'knowledge:insights': [
      entry('insights/Workshop brief.pdf'),
      entry('insights/Workshop brief.pdf.md'),
    ],
    'worktree:': [entry('workshop brief.pdf'), entry('node_modules', 'directory')],
  });
  await expect(result).resolves.toEqual({
    kind: 'found',
    target: { root: 'knowledge', path: 'insights/Workshop brief.pdf' },
  });
  expect(listSessionFiles).not.toHaveBeenCalledWith('session', '.text', 'knowledge');
  expect(listSessionFiles).not.toHaveBeenCalledWith('session', 'node_modules', 'worktree');
});

it('refuses to open either file when session and project have the same name', async () => {
  const { result } = lookup({
    'knowledge:': [entry('insights', 'directory')],
    'knowledge:insights': [entry('insights/Workshop brief.pdf')],
    'worktree:': [entry('Workshop brief.pdf')],
  });
  await expect(result).resolves.toEqual({ kind: 'ambiguous' });
});

it('ignores a directory or symbolic link with the requested name', async () => {
  const { result } = lookup({
    'worktree:': [entry('Workshop brief.pdf', 'symlink')],
    'knowledge:': [entry('Workshop brief.pdf', 'directory')],
  });
  await expect(result).resolves.toEqual({ kind: 'missing' });
});

it('does not open a visible match if a directory listing was truncated', async () => {
  const { result } = lookup({ 'worktree:': [entry('Workshop brief.pdf')] }, { truncated: true });
  await expect(result).resolves.toEqual({ kind: 'incomplete' });
});

it('stops after the directory budget and does not infer a unique match', async () => {
  const { result, listSessionFiles } = lookup({
    'worktree:': [
      entry('Workshop brief.pdf'),
      ...Array.from({ length: 100 }, (_, i) => entry(`folder-${i}`, 'directory')),
    ],
  });
  await expect(result).resolves.toEqual({ kind: 'incomplete' });
  expect(listSessionFiles.mock.calls.length).toBeLessThan(100);
});

it('drops an outdated result when another link is opened during lookup', async () => {
  let active = true;
  const { result, listSessionFiles } = lookup({}, { active: () => active });
  active = false;
  await expect(result).resolves.toEqual({ kind: 'cancelled' });
  expect(listSessionFiles).toHaveBeenCalledTimes(1);
});

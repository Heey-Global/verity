import { realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { hiddenSessionFileNames, openKnowledgeFileSlot } from './session-files.js';

export async function openWorkspaceSlot(worktree: string, path: string) {
  const segments = path.split('/');
  if (
    /^[A-Za-z]:|[\\\0]/.test(path) ||
    segments.some(
      (segment) =>
        !segment ||
        segment === '.' ||
        segment === '..' ||
        hiddenSessionFileNames('worktree', '').includes(segment),
    )
  ) {
    throw new Error('Expected a relative workspace file path without traversal or managed names');
  }
  if (!isAbsolute(worktree)) throw new Error('The session has no available workspace');
  const workspaceParent = dirname(worktree);
  const parentName = basename(workspaceParent);
  // Runner-owned session directories can themselves be replaced by symlinks.
  const managed = ['.verity-sessions', '.verity-document-sessions'].includes(parentName);
  const trusted = await realpath(managed ? dirname(workspaceParent) : workspaceParent);
  const expectedRoot = join(trusted, ...(managed ? [parentName] : []), basename(worktree));
  const slot = await openKnowledgeFileSlot({ root: 'worktree', dir: expectedRoot }, path);
  try {
    const expectedParent = resolve(expectedRoot, dirname(path));
    const verify = () => {
      if (realpathSync(slot.directoryPath) !== expectedParent)
        throw new Error('Workspace file paths must stay inside the session workspace');
    };
    verify();
    // A managed runner may write within the project clone, including its session parent.
    return { ...slot, verify, stagingParent: managed ? dirname(trusted) : trusted };
  } catch (error) {
    await slot.close();
    throw error;
  }
}

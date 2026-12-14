import type { SessionFileRoot, VerityClient } from '@verity/mobile';

import { isTextPreviewCandidate } from './fileSelection';

export type ChatFileTarget = { path: string; root: SessionFileRoot };

const DOCUMENT_EXTENSION =
  /\.(?:pdf|docx?|xlsx?|pptx?|od[stp]|rtf|csv|tsv|png|jpe?g|gif|webp|svg|heic|tiff?|zip|tar|gz|7z|mp[34]|mov|wav|webm|json|xml|md|markdown)$/i;

export function isLegacyFileName(text: string): boolean {
  return (
    !/^(?:cat|git|npm|npx|node|python3?|open|cp|mv|rm|ls|grep|rg|sed|curl)\s/i.test(text) &&
    /^[\p{L}\p{N}_][\p{L}\p{N}_. ()-]{0,254}$/u.test(text) &&
    (DOCUMENT_EXTENSION.test(text) || isTextPreviewCandidate(text))
  );
}

type LookupResult =
  | { kind: 'found'; target: ChatFileTarget }
  | { kind: 'missing' | 'ambiguous' | 'incomplete' | 'cancelled' };

const MAX_DIRECTORIES = 64;

/** Search only managed file roots. Never infer uniqueness from an incomplete listing. */
export async function resolveChatFileName({
  client,
  sessionId,
  hasProject,
  name,
  active,
}: {
  client: Pick<VerityClient, 'listSessionFiles'>;
  sessionId: string;
  hasProject: boolean;
  name: string;
  active: () => boolean;
}): Promise<LookupResult> {
  const queue: ChatFileTarget[] = [{ root: 'worktree', path: '' }];
  if (hasProject) queue.unshift({ root: 'knowledge', path: '' });
  let target: ChatFileTarget | undefined;
  let incomplete = false;
  for (let index = 0; index < queue.length; index += 1) {
    if (!active()) return { kind: 'cancelled' };
    if (index >= MAX_DIRECTORIES) return { kind: 'incomplete' };
    const { path, root } = queue[index]!;
    const directory = await client.listSessionFiles(sessionId, path, root);
    if (!active()) return { kind: 'cancelled' };
    incomplete ||=
      directory.truncated || (root === 'worktree' && !!directory.codeWorkspaceUnavailable);
    for (const entry of directory.entries) {
      const expectedPath = path ? `${path}/${entry.name}` : entry.name;
      if (entry.name.includes('\\') || entry.path !== expectedPath) {
        incomplete = true;
        continue;
      }
      if (entry.kind === 'directory') {
        // Derived extractions are not independent documents. Shared knowledge
        // has its own scope and is available by explicit link only.
        if (root === 'knowledge' && path === '' && ['.text', 'shared'].includes(entry.name))
          continue;
        // Dependency inventories are only addressable by explicit path.
        if (root === 'worktree' && entry.name === 'node_modules') continue;
        queue.push({ path: entry.path, root });
      } else if (entry.kind === 'file' && entry.name === name) {
        if (target) return { kind: 'ambiguous' };
        target = { path: entry.path, root };
      }
    }
  }
  if (incomplete) return { kind: 'incomplete' };
  return target ? { kind: 'found', target } : { kind: 'missing' };
}

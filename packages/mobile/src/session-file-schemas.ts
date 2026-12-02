import { z } from 'zod';

export const sessionFileEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(['directory', 'file', 'symlink', 'other']),
  size: z.number().int().nonnegative().nullable(),
  modifiedAt: z.string().nullable(),
});
export type SessionFileEntry = z.infer<typeof sessionFileEntrySchema>;
export type SessionFileRoot =
  'worktree' | 'knowledge' | 'shared' | 'sources' | 'documents' | 'drafts';

export const sessionDirectorySchema = z.object({
  documentStatus: z
    .object({
      pending: z.boolean(),
      running: z.boolean(),
      warning: z.string().optional(),
      inspectionError: z.boolean().optional(),
      excludedEntries: z
        .array(z.object({ path: z.string(), reason: z.enum(['generated', 'unsupported']) }))
        .optional(),
    })
    .optional(),
  codeAvailable: z.boolean().optional(),
  /** The session's checkout is missing; the client offers to restore it. */
  codeWorkspaceUnavailable: z.boolean().optional(),
  workspaceKind: z.enum(['documents', 'code']).optional(),
  root: z.enum(['worktree', 'knowledge', 'shared', 'sources', 'documents', 'drafts']).optional(),
  path: z.string(),
  entries: z.array(sessionFileEntrySchema),
  truncated: z.boolean(),
});
export type SessionDirectory = z.infer<typeof sessionDirectorySchema>;

export const sessionFileContentSchema = z.object({
  warning: z.string().optional(),
  version: z.string().optional(),
  editable: z.boolean().optional(),
  path: z.string(),
  content: z.string(),
  size: z.number().int().nonnegative(),
});
export type SessionFileContent = z.infer<typeof sessionFileContentSchema>;

import { z } from 'zod';

const replacedRepositorySchema = z.object({
  repository: z.string(),
  awaitingDecision: z.boolean(),
});
/** A project's repository was deleted and recreated empty on GitHub; until someone
 *  decides, Verity pushes none of the previous history into it. */
export type ReplacedRepository = z.infer<typeof replacedRepositorySchema>;

/** Upload the previous history, or start the new repository empty. */
export type ReplacedRepositoryAction = 'push' | 'start-empty';

export function replacedRepositoryClient(
  request: (path: string, init: RequestInit) => Promise<Response>,
) {
  const path = (projectId: string) =>
    `/projects/${encodeURIComponent(projectId)}/replaced-repository`;
  return {
    async get(this: void, projectId: string): Promise<ReplacedRepository> {
      const response = await request(path(projectId), { method: 'GET' });
      return replacedRepositorySchema.parse(await response.json());
    },
    async decide(this: void, projectId: string, action: ReplacedRepositoryAction): Promise<void> {
      await request(path(projectId), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      });
    },
  };
}

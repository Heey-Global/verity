import { resolve } from 'node:path';
import { ProjectEgressStore } from './project-egress.js';
import { DeletedProjectError } from './deleted-project-error.js';
import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

/** The workspace a session leaves behind, durably named before anything touches disk. */
export interface SessionRelayoutInput {
  sessionId: string;
  operationId: string;
  projectId: string;
  sourceWorktree: string;
  targetWorktree: string;
  branch: string;
}

/**
 * Session moves and same-project relayouts share `session_moves`: both retain the
 * old workspace, carry a notice to the agent and start the backend from history.
 */
export class SessionMoveStore {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly expireNetworkRules: ProjectEgressStore['expireSession'] = (
      tx,
      projectId,
      sessionId,
    ) => new ProjectEgressStore(db).expireSession(tx, projectId, sessionId),
  ) {}

  async listPreparedSessionMoves() {
    return await this.db
      .selectFrom('session_moves')
      .selectAll()
      .where('result_json', 'is', null)
      .execute();
  }

  async listMovePreviewRestarts() {
    return await this.db
      .selectFrom('session_moves')
      .selectAll()
      .where('preview_restart_json', 'is not', null)
      .execute();
  }

  async setMovePreviewRestart(
    sessionId: string,
    operationId: string,
    serverIds: string[] | null,
  ): Promise<void> {
    await this.db
      .updateTable('session_moves')
      .set({ preview_restart_json: serverIds === null ? null : JSON.stringify(serverIds) })
      .where('session_id', '=', sessionId)
      .where('operation_id', '=', operationId)
      .execute();
  }

  async getSessionMove(sessionId: string, operationId: string) {
    return await this.db
      .selectFrom('session_moves')
      .selectAll()
      .where('session_id', '=', sessionId)
      .where('operation_id', '=', operationId)
      .executeTakeFirst();
  }

  async getSessionMoveNotice(sessionId: string): Promise<string | undefined> {
    const row = await this.db
      .selectFrom('session_moves')
      .select('notice')
      .where('session_id', '=', sessionId)
      .where('result_json', 'is not', null)
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    return row?.notice;
  }

  /** Reserve a destination before touching disk, so an interrupted preparation remains identifiable. */
  async prepareSessionMove(
    input: {
      sessionId: string;
      operationId: string;
      sourceProjectId: string;
      sourceWorktree: string;
      targetProjectId: string;
      targetWorktree: string;
      branch: string;
      onCommits: string;
    },
    readBackendStates: (sessionId: string) => Promise<readonly { backendSessionId: string }[]>,
  ): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      await lockDestination(tx, input.targetWorktree);
      await tx
        .insertInto('session_moves')
        .values({
          session_id: input.sessionId,
          operation_id: input.operationId,
          source_project_id: input.sourceProjectId,
          source_worktree: input.sourceWorktree,
          target_project_id: input.targetProjectId,
          target_worktree: input.targetWorktree,
          branch: input.branch,
          on_commits: input.onCommits,
          backend_ids_json: JSON.stringify([
            input.sessionId,
            ...(await readBackendStates(input.sessionId)).map(
              (binding) => binding.backendSessionId,
            ),
          ]),
          notice: '',
          result_json: null,
        })
        .execute();
    });
  }

  /**
   * Set (or clear, with `null`) a session's project binding. Returns `true` if a
   * row matched (`UPDATE` affected a row), `false` if the session id is unknown.
   * Pure metadata: never touches the durable event log. Used by the
   * provisioning+dispatch paths (slice 3) to attach a session to its project when
   * `POST /sessions` triggers auto-provisioning.
   *
   * The non-null case can throw a Postgres FK-violation error if `projectId`
   * refers to a project row that no longer exists (race with a concurrent
   * `deleteProject` in slice 3, or a buggy caller) — the boolean return only
   * signals session-unknown, NOT project-unknown. Callers MUST handle the throw
   * separately; the typical response is to surface it as a 4xx (or retry with
   * the project re-resolved via GitHub sync).
   */
  async setSessionProject(sessionId: string, projectId: string | null): Promise<boolean> {
    if (projectId !== null) {
      return await this.db.transaction().execute(async (tx) => {
        const project = await tx
          .selectFrom('projects')
          .select('hidden_at')
          .forShare()
          .where('id', '=', projectId)
          .executeTakeFirst();
        if (project?.hidden_at != null) throw new DeletedProjectError(projectId);
        const session = await tx
          .selectFrom('sessions')
          .select('project_id')
          .where('session_id', '=', sessionId)
          .forUpdate()
          .executeTakeFirst();
        if (session?.project_id && session.project_id !== projectId)
          await this.expireNetworkRules(tx, session.project_id, sessionId);
        await tx
          .deleteFrom('session_links')
          .where((eb) => eb.or([eb('session_a', '=', sessionId), eb('session_b', '=', sessionId)]))
          .execute();
        const result = await tx
          .updateTable('sessions')
          .set({ project_id: projectId })
          .where('session_id', '=', sessionId)
          .executeTakeFirst();
        return result.numUpdatedRows > 0n;
      });
    }
    return this.db.transaction().execute(async (tx) => {
      const session = await tx
        .selectFrom('sessions')
        .select('project_id')
        .where('session_id', '=', sessionId)
        .forUpdate()
        .executeTakeFirst();
      if (session?.project_id) await this.expireNetworkRules(tx, session.project_id, sessionId);
      await tx
        .deleteFrom('session_links')
        .where((eb) => eb.or([eb('session_a', '=', sessionId), eb('session_b', '=', sessionId)]))
        .execute();
      const result = await tx
        .updateTable('sessions')
        .set({ project_id: null })
        .where('session_id', '=', sessionId)
        .executeTakeFirst();
      return result.numUpdatedRows > 0n;
    });
  }

  /**
   * Gives sessions that have no project to `projectId` and returns the ids it
   * changed. A session that gained a project meanwhile keeps it, so running
   * this again changes nothing. Unlike {@link setSessionProject} it removes
   * no session links (a session without a project cannot have any).
   */
  async adoptIntoProject(sessionIds: readonly string[], projectId: string): Promise<string[]> {
    if (sessionIds.length === 0) return [];
    return await this.db.transaction().execute(async (tx) => {
      const project = await tx
        .selectFrom('projects')
        .select('hidden_at')
        .forShare()
        .where('id', '=', projectId)
        .executeTakeFirst();
      if (project === undefined || project.hidden_at != null)
        throw new DeletedProjectError(projectId);
      const rows = await tx
        .updateTable('sessions')
        .set({ project_id: projectId })
        .where('session_id', 'in', [...sessionIds])
        .where('project_id', 'is', null)
        .returning('session_id')
        .execute();
      return rows.map((row) => row.session_id);
    });
  }

  async commit(
    sessionId: string,
    operationId: string,
    notice: string,
    resultJson: string,
  ): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      const move = await tx
        .selectFrom('session_moves')
        .selectAll()
        .where('session_id', '=', sessionId)
        .where('operation_id', '=', operationId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (move.result_json !== null) return;
      for (const projectId of [move.source_project_id, move.target_project_id].sort()) {
        const project = await tx
          .selectFrom('projects')
          .select(['hidden_at', 'kind'])
          .where('id', '=', projectId)
          .forShare()
          .executeTakeFirst();
        if (!project || project.hidden_at !== null || project.kind !== 'local')
          throw new Error('Move project is unavailable');
      }
      const session = await tx
        .selectFrom('sessions')
        .selectAll()
        .where('session_id', '=', sessionId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (
        session.project_id !== move.source_project_id ||
        session.worktree !== move.source_worktree
      )
        throw new Error('Session workspace changed during move');
      await this.expireNetworkRules(tx, move.source_project_id, sessionId);
      await tx
        .deleteFrom('session_links')
        .where((eb) => eb.or([eb('session_a', '=', sessionId), eb('session_b', '=', sessionId)]))
        .execute();
      await lockDestination(tx, move.target_worktree);
      await tx
        .updateTable('sessions')
        .set({ project_id: move.target_project_id, worktree: move.target_worktree })
        .where('session_id', '=', sessionId)
        .execute();
      // Assigned work stays in its source project; moving the session revokes
      // the assignment and invalidates updates authorized before the move.
      await tx
        .updateTable('tasks')
        .set({ session_id: null, revision: sql`revision + 1`, updated_at: sql`now()` })
        .where('session_id', '=', sessionId)
        .execute();
      // The operator confirmed a check script against the source project. In the
      // target it would run against another repository and other secrets without
      // anyone having seen it there, so it waits until they resume it.
      await tx
        .updateTable('session_automations')
        .set({ status: 'paused', next_run_at: null, updated_at: sql`now()` })
        .where('session_id', '=', sessionId)
        .where('script', 'is not', null)
        .execute();
      await tx
        .updateTable('dev_servers')
        .set({ preview_session_id: null })
        .where('preview_session_id', '=', sessionId)
        .where('project_id', '=', move.source_project_id)
        .execute();
      const currentBindings = await tx
        .selectFrom('session_backend_state')
        .select('backend_session_id')
        .where('session_id', '=', sessionId)
        .execute();
      const retainedBackendIds = [
        ...new Set([
          ...(JSON.parse(move.backend_ids_json) as string[]),
          sessionId,
          ...currentBindings.map((binding) => binding.backend_session_id),
        ]),
      ];
      await tx.deleteFrom('session_backend_state').where('session_id', '=', sessionId).execute();
      await tx
        .updateTable('secret_provider_permissions')
        .set({ state: 'revoked', updated_at: new Date().toISOString() })
        .where('session_id', '=', sessionId)
        .where('project_id', '=', move.source_project_id)
        .execute();
      await tx
        .deleteFrom('secret_approvals')
        .where('session_id', '=', sessionId)
        .where('project_id', '=', move.source_project_id)
        .execute();
      await sql`delete from secret_run_grants where claims_json::jsonb->>'sessionId' = ${sessionId}
        and claims_json::jsonb->>'projectId' = ${move.source_project_id}`.execute(tx);
      await tx
        .updateTable('session_moves')
        .set({
          notice,
          result_json: resultJson,
          backend_ids_json: JSON.stringify(retainedBackendIds),
        })
        .where('session_id', '=', sessionId)
        .where('operation_id', '=', operationId)
        .execute();
    });
  }

  /** Reserve a relayout before touching disk. A retry with the same key keeps the first reservation. */
  async prepareRelayout(input: SessionRelayoutInput): Promise<void> {
    const bindings = await this.db
      .selectFrom('session_backend_state')
      .select('backend_session_id')
      .where('session_id', '=', input.sessionId)
      .execute();
    await this.db.transaction().execute(async (tx) => {
      await lockDestination(tx, input.targetWorktree);
      await tx
        .insertInto('session_moves')
        .values({
          session_id: input.sessionId,
          operation_id: input.operationId,
          source_project_id: input.projectId,
          source_worktree: input.sourceWorktree,
          target_project_id: input.projectId,
          target_worktree: input.targetWorktree,
          branch: input.branch,
          on_commits: 'leave',
          backend_ids_json: JSON.stringify([
            input.sessionId,
            ...bindings.map((row) => row.backend_session_id),
          ]),
          notice: '',
          result_json: null,
        })
        .onConflict((oc) => oc.columns(['session_id', 'operation_id']).doNothing())
        .execute();
    });
  }

  /**
   * Point the session at its new workspace within the same project. Unlike a move it
   * keeps tasks, automations, links and secret approvals, which all still apply. Backend
   * bindings are dropped: a native thread remembers the old working directory, so the
   * next turn starts from the session history instead.
   */
  async commitRelayout(
    sessionId: string,
    operationId: string,
    notice: string,
    resultJson: string,
  ): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      const move = await tx
        .selectFrom('session_moves')
        .selectAll()
        .where('session_id', '=', sessionId)
        .where('operation_id', '=', operationId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (move.result_json !== null) return;
      if (move.source_project_id !== move.target_project_id)
        throw new Error('A relayout stays within its project');
      const session = await tx
        .selectFrom('sessions')
        .select(['project_id', 'worktree'])
        .where('session_id', '=', sessionId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (
        session.project_id !== move.source_project_id ||
        session.worktree !== move.source_worktree
      )
        throw new Error('Session workspace changed during relayout');
      const bindings = await tx
        .selectFrom('session_backend_state')
        .select('backend_session_id')
        .where('session_id', '=', sessionId)
        .execute();
      const retained = [
        ...new Set([
          ...(JSON.parse(move.backend_ids_json) as string[]),
          sessionId,
          ...bindings.map((row) => row.backend_session_id),
        ]),
      ];
      await tx.deleteFrom('session_backend_state').where('session_id', '=', sessionId).execute();
      await lockDestination(tx, move.target_worktree);
      await tx
        .updateTable('sessions')
        .set({ worktree: move.target_worktree })
        .where('session_id', '=', sessionId)
        .execute();
      await tx
        .updateTable('session_moves')
        .set({ notice, result_json: resultJson, backend_ids_json: JSON.stringify(retained) })
        .where('session_id', '=', sessionId)
        .where('operation_id', '=', operationId)
        .execute();
    });
  }

  async replaceLocalSessionWorkspace(
    sessionId: string,
    projectId: string,
    previous: string,
    next: string,
    note: string,
  ): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      const project = await tx
        .selectFrom('projects')
        .select(['kind', 'hidden_at'])
        .where('id', '=', projectId)
        .forShare()
        .executeTakeFirstOrThrow();
      if (project.kind !== 'local' || project.hidden_at !== null)
        throw new Error('Local project is unavailable');
      const session = await tx
        .selectFrom('sessions')
        .select(['worktree', 'project_id'])
        .where('session_id', '=', sessionId)
        .forUpdate()
        .executeTakeFirst();
      if (!session) return;
      if (session.project_id !== projectId)
        throw new Error('Session changed project during migration');
      if (session.worktree === next) return;
      if (session.worktree !== previous)
        throw new Error('Session changed workspace during migration');
      await lockDestination(tx, next);
      await tx
        .updateTable('sessions')
        .set({ worktree: next })
        .where('session_id', '=', sessionId)
        .execute();
      await tx.deleteFrom('session_backend_state').where('session_id', '=', sessionId).execute();
      await tx.insertInto('session_pending_note').values({ session_id: sessionId, note }).execute();
    });
  }
}

async function lockDestination(tx: Kysely<Database>, path: string) {
  const key = resolve(path);
  const result = await sql<{
    locked: boolean;
  }>`select pg_try_advisory_xact_lock(hashtext(${'session-worktree:' + key})) as locked`.execute(
    tx,
  );
  if (
    !result.rows[0]?.locked ||
    (await tx
      .selectFrom('checkout_reservations')
      .select('session_id')
      .where('worktree', '=', key)
      .executeTakeFirst())
  )
    throw new Error('Checkout reserved');
}

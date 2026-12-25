import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable } from 'kysely';
import type { Database } from './schema.js';
import type { ProjectRepositoriesTable } from './schema-project-repositories.js';
import type { ProjectKind, ProjectRecord } from './project-record.js';

export interface ProjectRepositoryRecord {
  id: string;
  projectId: string;
  name: string;
  kind: ProjectKind;
  owner: string;
  repo: string;
  forgeConnectionId: string | null;
  defaultBranch: string | null;
  isDefault: boolean;
  removedAt: Date | null;
  /** GitHub's rename-stable repository ID, once learned. */
  githubRepositoryId?: string | null | undefined;
}

export interface AddProjectRepositoryInput {
  id?: string;
  projectId: string;
  name: string;
  kind: 'github' | 'forgejo';
  owner: string;
  repo: string;
  forgeConnectionId?: string | null;
  defaultBranch?: string | null;
}

export interface SessionRepositoryWorkspaceRecord {
  sessionId: string;
  repositoryId: string;
  projectId: string;
  worktree: string;
  branch: string;
  createdAt: Date;
  pullRequest?: unknown;
  pullRequests?: unknown[];
}

function workspacePullRequests(value: unknown, history: unknown) {
  const list: unknown[] = Array.isArray(history) ? history : [];
  const numberOf = (entry: unknown) =>
    entry && typeof entry === 'object' && 'number' in entry ? entry.number : undefined;
  const merged =
    value == null ? list : [...list.filter((pr) => numberOf(pr) !== numberOf(value)), value];
  return { pullRequest: value, pullRequests: merged };
}

export function defaultProjectRepository(project: ProjectRecord): ProjectRepositoryRecord {
  return {
    id: `default:${project.id}`,
    projectId: project.id,
    name: project.repo,
    kind: project.kind ?? 'github',
    owner: project.owner,
    repo: project.repo,
    forgeConnectionId: project.forgeConnectionId ?? null,
    defaultBranch: null,
    isDefault: true,
    removedAt: null,
    githubRepositoryId: project.githubRepositoryId,
  };
}

/** Reuse forge implementations without granting a caller a different project. */
export function projectForRepository(
  project: ProjectRecord,
  repository: ProjectRepositoryRecord,
): ProjectRecord {
  if (repository.projectId !== project.id || repository.removedAt !== null)
    throw new Error('repository is not connected to this project');
  return {
    ...project,
    kind: repository.kind,
    owner: repository.owner,
    repo: repository.repo,
    forgeConnectionId: repository.forgeConnectionId,
    // Never let another repository inherit the default repository's GitHub ID.
    githubRepositoryId: repository.githubRepositoryId,
  };
}

function record(row: Selectable<ProjectRepositoriesTable>): ProjectRepositoryRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    kind: row.kind,
    owner: row.owner,
    repo: row.repo,
    forgeConnectionId: row.forge_connection_id,
    defaultBranch: row.default_branch,
    isDefault: false,
    removedAt: row.removed_at,
    githubRepositoryId: row.github_repository_id,
  };
}

export class ProjectRepositoryStore {
  constructor(
    private readonly database: Kysely<Database> | (() => Kysely<Database>),
    private readonly getProject: (id: string) => Promise<ProjectRecord | undefined>,
  ) {}

  private get db(): Kysely<Database> {
    return typeof this.database === 'function' ? this.database() : this.database;
  }

  async list(
    projectId: string,
    options: { includeRemoved?: boolean } = {},
  ): Promise<ProjectRepositoryRecord[]> {
    const project = await this.getProject(projectId);
    if (project === undefined) return [];
    let query = this.db
      .selectFrom('project_repositories')
      .selectAll()
      .where('project_id', '=', projectId);
    if (!options.includeRemoved) query = query.where('removed_at', 'is', null);
    const rows = await query.orderBy('name').orderBy('id').execute();
    return [defaultProjectRepository(project), ...rows.map(record)];
  }

  async get(projectId: string, id?: string): Promise<ProjectRepositoryRecord | undefined> {
    if (id === undefined || id === `default:${projectId}`) {
      const project = await this.getProject(projectId);
      return project === undefined ? undefined : defaultProjectRepository(project);
    }
    const row = await this.db
      .selectFrom('project_repositories')
      .selectAll()
      .where('project_id', '=', projectId)
      .where('id', '=', id)
      .where('removed_at', 'is', null)
      .executeTakeFirst();
    return row === undefined ? undefined : record(row);
  }

  async add(input: AddProjectRepositoryInput): Promise<ProjectRepositoryRecord> {
    const id = input.id ?? randomUUID();
    if (
      id.startsWith('default:') ||
      !id ||
      !input.name.trim() ||
      !input.owner.trim() ||
      !input.repo.trim()
    )
      throw new Error('invalid repository identity');
    if (input.kind !== 'github' && input.kind !== 'forgejo')
      throw new Error('unsupported code host');
    return this.db.transaction().execute(async (tx) => {
      const project = await tx
        .selectFrom('projects')
        .selectAll()
        .where('id', '=', input.projectId)
        .forUpdate()
        .executeTakeFirst();
      if (project === undefined || project.hidden_at !== null) throw new Error('project not found');
      const owner = input.owner.trim().toLowerCase();
      const repo = input.repo.trim().toLowerCase();
      if (
        project.owner.toLowerCase() === owner &&
        project.repo.toLowerCase() === repo &&
        (project.kind ?? 'github') === input.kind &&
        (project.forge_connection_id ?? 'legacy-github') ===
          (input.forgeConnectionId ?? 'legacy-github')
      )
        throw new Error('repository is already the project default');
      const row = await tx
        .insertInto('project_repositories')
        .values({
          id,
          project_id: input.projectId,
          name: input.name.trim(),
          kind: input.kind,
          owner,
          repo,
          forge_connection_id: input.kind === 'github' ? null : (input.forgeConnectionId ?? null),
          default_branch: input.defaultBranch ?? null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return record(row);
    });
  }

  async remove(projectId: string, id: string): Promise<boolean> {
    if (id === `default:${projectId}`)
      throw new Error('disconnect the default repository through project settings');
    return this.db.transaction().execute(async (tx) => {
      await tx
        .selectFrom('projects')
        .select('id')
        .where('id', '=', projectId)
        .forUpdate()
        .executeTakeFirst();
      const removed = await tx
        .updateTable('project_repositories')
        .set({ removed_at: sql`now()` })
        .where('project_id', '=', projectId)
        .where('id', '=', id)
        .where('removed_at', 'is', null)
        .returning('id')
        .executeTakeFirst();
      return removed !== undefined;
    });
  }

  async recordPullRequest(
    projectId: string,
    repositoryId: string,
    branch: string,
    pullRequest: unknown,
    sessionId?: string,
    preserveWorkspaceBranch = false,
  ): Promise<void> {
    const entry = sql`${JSON.stringify(pullRequest)}::jsonb`;
    const list = sql`(
      select coalesce(jsonb_agg(
        case when pr->>'number' = pull_request->>'number' then pr || pull_request else pr end
        order by position
      ), '[]'::jsonb)
      from jsonb_array_elements(coalesce(pull_request_history, '[]'::jsonb))
        with ordinality as saved(pr, position)
    ) || case when jsonb_typeof(pull_request) = 'object' and not coalesce(
      pull_request_history @> jsonb_build_array(jsonb_build_object('number', pull_request->'number')),
      false
    ) then jsonb_build_array(pull_request) else '[]'::jsonb end`;
    const updated = sql`coalesce((
      select pr from jsonb_array_elements(${list}) as saved(pr)
      where pr->>'number' = (${entry})->>'number'
      limit 1
    ), '{}'::jsonb) || ${entry}`;
    let query = this.db
      .updateTable('session_repository_workspaces')
      .set({
        pull_request: updated,
        pull_request_history: sql`(
          select coalesce(jsonb_agg(pr order by position), '[]'::jsonb)
          from jsonb_array_elements(${list}) with ordinality as saved(pr, position)
          where pr->>'number' is distinct from (${entry})->>'number'
        ) || jsonb_build_array(${updated})`,
        ...(preserveWorkspaceBranch ? {} : { branch }),
      })
      .where('project_id', '=', projectId)
      .where('repository_id', '=', repositoryId);
    query =
      sessionId === undefined
        ? query.where('branch', '=', branch)
        : query.where('session_id', '=', sessionId);
    await query.execute();
  }

  async workspaceSessionId(worktree: string): Promise<string | undefined> {
    const row = await this.db
      .selectFrom('session_repository_workspaces')
      .select('session_id')
      .where('worktree', '=', worktree)
      .executeTakeFirst();
    return row?.session_id;
  }

  async listWorkspaces(sessionId: string): Promise<SessionRepositoryWorkspaceRecord[]> {
    const rows = await this.db
      .selectFrom('session_repository_workspaces')
      .selectAll()
      .where('session_id', '=', sessionId)
      .orderBy('repository_id')
      .execute();
    return rows.map((row) => ({
      sessionId: row.session_id,
      projectId: row.project_id,
      repositoryId: row.repository_id,
      worktree: row.worktree,
      branch: row.branch,
      createdAt: row.created_at,
      ...workspacePullRequests(row.pull_request, row.pull_request_history),
    }));
  }

  async upsertWorkspace(
    input: Omit<SessionRepositoryWorkspaceRecord, 'createdAt'>,
  ): Promise<SessionRepositoryWorkspaceRecord> {
    return this.db.transaction().execute(async (tx) => {
      await tx
        .selectFrom('projects')
        .select('id')
        .where('id', '=', input.projectId)
        .forUpdate()
        .executeTakeFirst();
      const session = await tx
        .selectFrom('sessions')
        .select('project_id')
        .where('session_id', '=', input.sessionId)
        .executeTakeFirst();
      if (session?.project_id !== input.projectId)
        throw new Error('session does not belong to this project');
      if (input.repositoryId !== `default:${input.projectId}`) {
        const repository = await tx
          .selectFrom('project_repositories')
          .select('id')
          .where('project_id', '=', input.projectId)
          .where('id', '=', input.repositoryId)
          .where('removed_at', 'is', null)
          .executeTakeFirst();
        if (repository === undefined)
          throw new Error('repository is not connected to this project');
      }
      await tx
        .insertInto('session_repository_workspaces')
        .values({
          session_id: input.sessionId,
          project_id: input.projectId,
          repository_id: input.repositoryId,
          worktree: input.worktree,
          branch: input.branch,
        })
        .onConflict((conflict) => conflict.columns(['session_id', 'repository_id']).doNothing())
        .execute();
      const row = await tx
        .selectFrom('session_repository_workspaces')
        .selectAll()
        .where('session_id', '=', input.sessionId)
        .where('repository_id', '=', input.repositoryId)
        .executeTakeFirstOrThrow();
      await tx
        .deleteFrom('checkout_reservations')
        .where('worktree', '=', row.worktree)
        .where('session_id', '=', row.session_id)
        .where('project_id', '=', row.project_id)
        .execute();
      return {
        sessionId: row.session_id,
        projectId: row.project_id,
        repositoryId: row.repository_id,
        worktree: row.worktree,
        branch: row.branch,
        createdAt: row.created_at,
        ...workspacePullRequests(row.pull_request, row.pull_request_history),
      };
    });
  }
}

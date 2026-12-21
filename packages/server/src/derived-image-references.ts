import type { Kysely } from 'kysely';
import type { Database, ProjectState } from '@verity/store';
import { recordedDevcontainerBuildImageIds } from './devcontainer-build-records.js';
import { devcontainerImageTag } from './provisioner.js';

/** One active Server owns each project Engine. Persisted project selections survive
 * restarts; temporary reservations cover build -> import -> container creation.
 * The same gate serializes reservation against collection, closing the gap between
 * an image listing and deletion. No long-lived database transaction is required.
 */
export interface DerivedImageSnapshot {
  refs: ReadonlySet<string>;
  repositories: ReadonlySet<string>;
  /** Image IDs the Server recorded as its own devcontainer builds. Proves an
   *  untagged image (its tag moved to a rebuild) is Verity's to collect. */
  builtImageIds?: ReadonlySet<string> | undefined;
}
export class DerivedImageReferences {
  private readonly held = new Map<string, Set<string>>();
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly readProjects: () => Promise<DerivedImageSnapshot>) {}

  private async exclusive<T>(run: () => Promise<T> | T): Promise<T> {
    const previous = this.tail;
    let unlock!: () => void;
    this.tail = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    await previous;
    try {
      return await run();
    } finally {
      unlock();
    }
  }

  async reserve(projectId: string, ref: string): Promise<void> {
    await this.exclusive(() => {
      const refs = this.held.get(projectId) ?? new Set<string>();
      refs.add(ref);
      this.held.set(projectId, refs);
    });
  }
  async releaseProject(projectId: string): Promise<void> {
    await this.exclusive(() => {
      this.held.delete(projectId);
    });
  }
  async withSnapshot<T>(run: (snapshot: DerivedImageSnapshot) => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      // A failed DB read must skip collection, never turn all projects into orphans.
      const projects = await this.readProjects();
      const refs = new Set(projects.refs);
      for (const held of this.held.values()) for (const ref of held) refs.add(ref);
      return run({
        refs,
        repositories: projects.repositories,
        ...(projects.builtImageIds === undefined ? {} : { builtImageIds: projects.builtImageIds }),
      });
    });
  }
}

/** States in which a project has no sandbox whose image needs protecting. */
const HISTORICAL_SELECTION: ReadonlySet<string> = new Set<ProjectState>([
  'sleeping',
  'absent',
  'failed',
]);

/** Read durable rows on every pass. A sleeping project's last-used image is
 * historical: its retained container protects it until retirement, and wake
 * resolves the current default. The same holds for a project without any
 * sandbox (`absent`) or whose start failed (`failed`): `image_ref` is never
 * cleared, so such a project kept its old Sandbox or devcontainer image forever
 * although no container used it, and its next start resolves the image afresh.
 * Explicit overrides remain protected in all states. */
export function createProjectImageReferences(db: Kysely<Database>): DerivedImageReferences {
  return new DerivedImageReferences(async () => {
    const projects = await db
      .selectFrom('projects')
      .select(['image_ref', 'image_override_ref', 'owner', 'repo', 'state'])
      .where('hidden_at', 'is', null)
      .execute();
    // Unreadable build records only withhold proof, so untagged builds stay put;
    // they must not stop collection of everything else.
    const builtImageIds = await recordedDevcontainerBuildImageIds(db).catch(() => undefined);
    return {
      builtImageIds,
      refs: new Set(
        projects.flatMap((project) =>
          [
            HISTORICAL_SELECTION.has(project.state) ? null : project.image_ref,
            project.image_override_ref,
          ].filter((ref): ref is string => ref !== null),
        ),
      ),
      repositories: new Set(
        projects.map(
          (project) => devcontainerImageTag(project.owner, project.repo, 'current').split(':')[0]!,
        ),
      ),
    };
  });
}

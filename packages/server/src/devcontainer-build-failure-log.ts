import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The output tail of a project's last failed devcontainer build, kept on disk
 * for diagnostics until a build of that project succeeds. Every operation is
 * best-effort: a diagnostics write or cleanup error must never replace the
 * build result the caller reports.
 */
export function createDevcontainerBuildFailureLog(directory: string | undefined) {
  const file = (projectId: string): string | undefined =>
    directory === undefined || !/^[A-Za-z0-9_-]{1,128}$/.test(projectId)
      ? undefined
      : join(directory, `${projectId}.json`);
  return {
    record(projectId: string, tail: string): void {
      const path = file(projectId);
      if (path === undefined) return;
      try {
        mkdirSync(directory!, { recursive: true, mode: 0o700 });
        writeFileSync(path, JSON.stringify({ recordedAt: new Date().toISOString(), tail }), {
          mode: 0o600,
        });
      } catch {
        /* diagnostics only */
      }
    },
    clear(projectId: string): void {
      const path = file(projectId);
      if (path === undefined) return;
      try {
        rmSync(path, { force: true });
      } catch {
        /* diagnostics only */
      }
    },
    last(projectId: string): { recordedAt: string; tail: string } | undefined {
      const path = file(projectId);
      if (path === undefined) return undefined;
      try {
        const record = JSON.parse(readFileSync(path, 'utf8')) as {
          recordedAt?: unknown;
          tail?: unknown;
        };
        return typeof record.recordedAt === 'string' && typeof record.tail === 'string'
          ? { recordedAt: record.recordedAt, tail: record.tail }
          : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

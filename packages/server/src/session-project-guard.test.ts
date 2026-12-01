import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../..', import.meta.url));

/**
 * Files that may create a session without naming a project in an object
 * literal, with how many such calls each has and why. Everything else must
 * pass `projectId`.
 */
const ALLOWED: Record<string, { calls: number; reason: string }> = {
  'packages/server/src/verity-control-session-route.ts': {
    calls: 1,
    reason: 'Verity Control outside advanced mode is the one session outside a project',
  },
  'packages/server/src/runner-claude-live-server.ts': { calls: 1, reason: 'smoke binary' },
  'packages/server/src/runner-claude-recreate-server.ts': { calls: 1, reason: 'smoke binary' },
  'packages/server/src/self-update-live-smoke-client.ts': { calls: 1, reason: 'smoke binary' },
  'packages/server/src/self-update-data-probe.ts': {
    calls: 1,
    reason: 'data probe of a throwaway store',
  },
  'packages/server/src/latency-cpu-profile.ts': {
    calls: 1,
    reason: 'local builder of a profiling fixture',
  },
  'packages/session/src/ingest.ts': {
    calls: 1,
    reason: 'binds a runner to a session id the server created',
  },
  'packages/server/src/project-inquiries.ts': {
    calls: 1,
    reason: 'the project is the first, positional argument',
  },
  'packages/store/src/store.ts': { calls: 1, reason: 'store delegation to its lifecycle store' },
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(path);
    return /\.ts$/u.test(entry.name) && !/\.test\.ts$|test-helper|testing\.ts$/u.test(entry.name)
      ? [path]
      : [];
  });
}

/** The balanced `{ … }` that starts at `start`, or undefined. */
function literalAt(text: string, start: number): string | undefined {
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    else if (text[index] === '}' && --depth === 0) return text.slice(start, index + 1);
  }
  return undefined;
}

// Every session belongs to a project except Verity Control. One without a
// project keeps the live hub rebuilding the whole session list for every
// device, and nothing would show that a new code path started creating them.
it('creates sessions only with a project, Verity Control aside', () => {
  const found = new Map<string, string[]>();
  for (const pkg of readdirSync(join(root, 'packages'))) {
    let files: string[];
    try {
      files = sources(join(root, 'packages', pkg, 'src'));
    } catch {
      continue;
    }
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const path = relative(root, file);
      for (const match of text.matchAll(/\bcreateSession\(\s*/gu)) {
        const open = match.index + match[0].length;
        // A declaration names its parameter: `createSession(session: …)`.
        if (/^[A-Za-z_$][\w$]*\s*:/u.test(text.slice(open))) continue;
        const literal = text[open] === '{' ? literalAt(text, open) : undefined;
        // Naming the field is not enough: `projectId: null` is no project.
        if (
          literal !== undefined &&
          /\bprojectId\b/u.test(literal) &&
          !/\bprojectId\s*:\s*(?:null|undefined)\b/u.test(literal)
        )
          continue;
        const line = text.slice(0, match.index).split('\n').length;
        found.set(path, [...(found.get(path) ?? []), `${path}:${line}`]);
      }
    }
  }
  const unexpected = [...found].flatMap(([path, calls]) =>
    calls.length === ALLOWED[path]?.calls ? [] : calls,
  );
  expect(unexpected).toEqual([]);
  // An entry nothing needs any more would let a later call slip through.
  expect(Object.keys(ALLOWED).filter((path) => !found.has(path))).toEqual([]);
});

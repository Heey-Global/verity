import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { LEGACY_DEVCONTAINER_ROOT_USER_WARNING } from '../packages/events/src/project-provision.js';

// Users know the container their sessions run in as the sandbox (ADR 0005); the
// app, its help and the agents call it that. Server messages travel to the
// project and sandbox cards, the update screen and agent output word for word,
// so a new "devcontainer build failed" brings the build tool's name back in front
// of users without any other test noticing. "devcontainer" stays correct where
// it names the repository's configuration: `.devcontainer`, `devcontainer.json`,
// `@devcontainers/cli`, and identifiers such as image labels, environment
// variables or the carrier value `'devcontainer'`.

const ROOT = join(import.meta.dirname, '..');
const SCANNED = ['packages/server/src', 'packages/events/src'];

/** "devcontainer" as a word of prose, not as part of a path, file, package or identifier. */
const PROSE_MENTION = /(?<![.\w/@-])dev ?container(?!\.json|[\w/-])/iu;

/** Wording that must survive for compatibility; each entry says why. */
const KEPT = new Set([
  // Older servers stored this warning; the app still recognises it as "Runs as root".
  LEGACY_DEVCONTAINER_ROOT_USER_WARNING,
]);

function sourceFiles(directory: string): string[] {
  return readdirSync(join(ROOT, directory), { withFileTypes: true, recursive: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith('.ts') &&
        !entry.name.endsWith('.test.ts') &&
        !entry.name.endsWith('.d.ts'),
    )
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Every string literal and template text chunk that reads as a sentence. */
function proseLiterals(file: string): { line: number; text: string }[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const found: { line: number; text: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      // A literal without whitespace is a name (a command, a label, a key), not a sentence.
      if (/\s/u.test(node.text))
        found.push({
          line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          text: node.text,
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('user-facing sandbox naming', () => {
  it('calls the project container a sandbox in server and event messages', () => {
    const files = SCANNED.flatMap(sourceFiles);
    // An empty scan would pass for the wrong reason, e.g. after the packages move.
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.flatMap((file) =>
      proseLiterals(file)
        .filter(({ text }) => PROSE_MENTION.test(text) && !KEPT.has(text))
        .map(({ line, text }) => `${relative(ROOT, file)}:${line}: ${text.slice(0, 120)}`),
    );
    expect(offenders).toEqual([]);
  });

  it('still lets the configuration and tool names through', () => {
    for (const text of [
      'Change the .devcontainer configuration',
      'reads .devcontainer/devcontainer.json first',
      'installs @devcontainers/cli for the build',
      'the org.verity.devcontainer-builder label',
    ])
      expect(PROSE_MENTION.test(text), text).toBe(false);
    expect(PROSE_MENTION.test('devcontainer build failed: exit 1')).toBe(true);
    expect(PROSE_MENTION.test('The Dev Container image')).toBe(true);
  });
});

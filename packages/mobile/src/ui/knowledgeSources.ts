/**
 * Project knowledge an answer rests on. The server hands agents a link per search
 * hit — `verity://knowledge/<project id or "shared">/<path>` — and asks them to cite
 * the ones they used. The app reads those links back out of the answer to show
 * them as sources that open the page.
 *
 * They are not general app links (see appLink.ts): only the places that show
 * sources read them, and the knowledge screen still checks access on the server,
 * so a made-up id opens nothing.
 */
export interface AnswerKnowledgeSource {
  title: string;
  /** null for shared knowledge. */
  projectId: string | null;
  /** Relative to the project's (or the shared) knowledge folder. */
  path: string;
  kind: 'page' | 'decision' | 'source';
}

const PREFIX = 'verity://knowledge/';
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
const LINK = /\[([^\]\n]{1,300})\]\((verity:\/\/knowledge\/[^)\s]{1,1200})\)/gu;

/** The project and path a knowledge link names, or null when it names none safely. */
export function parseKnowledgeLink(url: string): { projectId: string | null; path: string } | null {
  if (!url.startsWith(PREFIX)) return null;
  const [scope, ...rest] = url.slice(PREFIX.length).split(/[?#]/u)[0]!.split('/');
  if (scope === undefined || !PROJECT_ID.test(scope) || rest.length === 0) return null;
  let segments: string[];
  try {
    segments = rest.map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
  if (
    segments.some(
      (segment) =>
        segment === '' ||
        segment.startsWith('.') ||
        segment.includes('/') ||
        segment.includes('\\'),
    )
  )
    return null;
  return { projectId: scope === 'shared' ? null : scope, path: segments.join('/') };
}

function kindOf(path: string): AnswerKnowledgeSource['kind'] {
  if (path.startsWith('insights/decisions/')) return 'decision';
  if (path.startsWith('sources/')) return 'source';
  return 'page';
}

/** A line that holds nothing but a sources label, knowledge links and separators. */
function onlyKnowledgeLinks(line: string): boolean {
  if (!line.includes(PREFIX)) return false;
  const rest = line
    .replace(LINK, '')
    .replace(/^\s*(?:[-*•]\s*)?(?:\*\*)?(?:sources|quellen|knowledge|wissen)?:?(?:\*\*)?/iu, '')
    .replace(/[\s,;·•|*-]/gu, '');
  return rest === '';
}

/**
 * The knowledge sources cited in `text`, at most `limit`, each page once, and the
 * text without the lines that only listed them, so they are not shown twice.
 */
export function knowledgeSources(
  text: string,
  limit = 5,
): { text: string; sources: AnswerKnowledgeSource[] } {
  const sources: AnswerKnowledgeSource[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(LINK)) {
    const target = parseKnowledgeLink(match[2]!);
    if (!target) continue;
    const key = `${target.projectId ?? ''}\n${target.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    sources.push({ title: match[1]!.trim(), ...target, kind: kindOf(target.path) });
    if (sources.length >= limit) break;
  }
  if (!sources.length) return { text, sources };
  const lines = text.split('\n');
  const kept = lines.filter((line) => !onlyKnowledgeLinks(line));
  // A "Sources:" heading whose links all moved into the rows goes with them.
  while (kept.length && /^\s*(?:\*\*)?(?:sources|quellen):?(?:\*\*)?\s*$/iu.test(kept.at(-1)!))
    kept.pop();
  return { text: kept.join('\n').trimEnd(), sources };
}

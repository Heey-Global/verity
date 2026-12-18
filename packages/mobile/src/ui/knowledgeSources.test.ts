import { describe, expect, it } from 'vitest';
import { knowledgeSources, parseKnowledgeLink } from './knowledgeSources.js';

describe('knowledge sources', () => {
  it('reads cited pages out of an answer and leaves the answer without the list', () => {
    const answer = [
      '- Devices pair with an installation key.',
      '- Old entries are replaced after first use.',
      'Sources: [Pairing](verity://knowledge/p1/insights/pairing.md), [One entry per installation](verity://knowledge/p1/insights/decisions/abc.md)',
    ].join('\n');
    const { text, sources } = knowledgeSources(answer);
    expect(text).toBe(
      '- Devices pair with an installation key.\n- Old entries are replaced after first use.',
    );
    expect(sources).toEqual([
      { title: 'Pairing', projectId: 'p1', path: 'insights/pairing.md', kind: 'page' },
      {
        title: 'One entry per installation',
        projectId: 'p1',
        path: 'insights/decisions/abc.md',
        kind: 'decision',
      },
    ]);
  });

  it('keeps web sources and prose that mention a page in passing', () => {
    const answer =
      'See [Pairing](verity://knowledge/shared/insights/pairing.md) for details.\nSources: [Docs](https://example.com)';
    const { text, sources } = knowledgeSources(answer);
    expect(text).toBe(answer);
    expect(sources).toEqual([
      { title: 'Pairing', projectId: null, path: 'insights/pairing.md', kind: 'page' },
    ]);
  });

  it('drops a sources heading whose bulleted links all moved into rows', () => {
    const answer =
      'Nightly.\n\nQuellen:\n- [Backup](verity://knowledge/p1/sources/documents/backup%20plan.pdf)';
    expect(knowledgeSources(answer)).toEqual({
      text: 'Nightly.',
      sources: [
        {
          title: 'Backup',
          projectId: 'p1',
          path: 'sources/documents/backup plan.pdf',
          kind: 'source',
        },
      ],
    });
  });

  // A link is model output: it must never name a path outside the knowledge folder.
  it('refuses links that leave the folder or name no project', () => {
    for (const url of [
      'verity://knowledge/p1/../secrets.md',
      'verity://knowledge/p1/insights/%2E%2E/x.md',
      'verity://knowledge/p1/insights/a%2Fb.md',
      'verity://knowledge/p1/.text/x.md',
      'verity://knowledge/../p2/x.md',
      'verity://knowledge/p1',
      'verity://settings',
    ])
      expect(parseKnowledgeLink(url)).toBeNull();
  });
});

it('keeps a cited file name with encoded parentheses whole', () => {
  const { sources } = knowledgeSources(
    'Valid until March.\n\nSources: [Offer](verity://knowledge/p/sources/offer%20%281%29.pdf)',
  );
  expect(sources.map((source) => source.path)).toEqual(['sources/offer (1).pdf']);
});

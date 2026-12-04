import { describe, expect, it } from 'vitest';

import { personalProjectOrder, personalSessionOrder } from './personal-overview.js';

const projects = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

describe('personalProjectOrder', () => {
  it('keeps the central order for someone who never reordered', () => {
    expect(personalProjectOrder(projects, undefined).map((p) => p.id)).toEqual(['a', 'b', 'c']);
  });

  // A project shared with the person after they reordered must not jump ahead
  // of the ones they arranged, and one they lost access to must not linger.
  it('puts their own order first and appends the rest centrally', () => {
    expect(personalProjectOrder(projects, ['c', 'gone', 'a']).map((p) => p.id)).toEqual([
      'c',
      'a',
      'b',
    ]);
  });
});

describe('personalSessionOrder', () => {
  const sessions = [
    { sessionId: 's1', projectId: 'p', sortOrder: 0 },
    { sessionId: 's2', projectId: 'p', sortOrder: 1 },
    { sessionId: 's3', projectId: 'p', sortOrder: null },
    { sessionId: 'q1', projectId: 'q', sortOrder: 0 },
    { sessionId: 'loose', projectId: null, sortOrder: null },
  ];

  it('reorders only the projects the person arranged', () => {
    const positions = personalSessionOrder(sessions, new Map([['p', ['s2', 's1']]]));
    // s3 started after they arranged p: it follows, centrally ordered.
    expect(Object.fromEntries(positions)).toEqual({ s2: 0, s1: 1, s3: 2 });
  });

  it('orders the sessions outside a project as their own group', () => {
    expect(
      Object.fromEntries(personalSessionOrder(sessions, new Map([[null, ['loose']]]))),
    ).toEqual({ loose: 0 });
  });
});

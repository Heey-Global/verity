import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  VerityApiError,
  type MeetingKnowledgeChoices,
  type MeetingKnowledgeProject,
} from '@verity/mobile';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { createVerityClient } from './client';

const LAST_CHOICE_KEY = 'verity.meeting.knowledgeProject';
/** A device recording reaches the server with its first sync; binding waits for it. */
const BIND_DELAY_MS = 1_500;
const BIND_MAX_DELAY_MS = 30_000;

export interface MeetingKnowledge {
  /** Null until loaded, and when the server offers nothing. */
  choices: MeetingKnowledgeChoices | null;
  /** The project the next meeting answers from; null for none. */
  project: MeetingKnowledgeProject | null;
  /** Why `project` was chosen, for the row's subtitle. */
  reason: 'session' | 'calendar' | 'last' | 'chosen' | null;
  choose: (projectId: string | null) => void;
  /** Binds a started meeting to `project`, retrying until the meeting has synced. */
  bind: (meetingId: string) => void;
  /** A started meeting whose binding the server refused: it answers without that project. */
  unbound: { meetingId: string; project: string } | null;
  /** The live header's note for `meetingId` when it answers without its project. */
  problem: (meetingId: string | undefined) => string | null;
}

/** The project whose repository name appears in a meeting title, if exactly one does. */
export function projectFromTitle(
  projects: readonly MeetingKnowledgeProject[],
  title: string,
): MeetingKnowledgeProject | null {
  const words = new Set(title.toLocaleLowerCase().split(/[^\p{L}\p{N}_-]+/u));
  const matches = projects.filter((project) => {
    const repo = project.name.split('/').at(-1)!.toLocaleLowerCase();
    return repo.length >= 3 && words.has(repo);
  });
  return matches.length === 1 ? matches[0]! : null;
}

/**
 * The "Knowledge from" choice on the live meeting start screen. A project session
 * answers from its own project; the assistant session offers the projects granted to
 * the assistant, preselected from the calendar entry's title or the last choice.
 */
export function useMeetingKnowledge(
  sessionId: string | undefined,
  meetingTitle: string,
): MeetingKnowledge {
  const [choices, setChoices] = useState<MeetingKnowledgeChoices | null>(null);
  const [last, setLast] = useState<string | null | undefined>(undefined);
  const [chosen, setChosen] = useState<{ projectId: string | null } | null>(null);
  const [unbound, setUnbound] = useState<MeetingKnowledge['unbound']>(null);
  const alive = useRef(true);
  /** The latest bind; an earlier one that fails later must not report over it. */
  const binding = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!sessionId) return;
    const client = createVerityClient();
    void client?.meetingKnowledge
      .choices(sessionId)
      .then((value) => {
        if (alive.current) setChoices(value);
      })
      // Without the list the meeting simply answers without project knowledge.
      .catch(() => undefined);
    void AsyncStorage.getItem(LAST_CHOICE_KEY)
      .then((value) => {
        if (alive.current) setLast(value === null ? undefined : value === '' ? null : value);
      })
      .catch(() => undefined);
  }, [sessionId]);
  const resolved = useMemo((): Pick<MeetingKnowledge, 'project' | 'reason'> => {
    if (!choices) return { project: null, reason: null };
    if (choices.fixed) return { project: choices.fixed, reason: 'session' };
    const find = (id: string | null | undefined) =>
      choices.projects.find((project) => project.projectId === id) ?? null;
    if (chosen) return { project: find(chosen.projectId), reason: 'chosen' };
    const fromTitle = projectFromTitle(choices.projects, meetingTitle);
    if (fromTitle) return { project: fromTitle, reason: 'calendar' };
    const previous = find(last);
    return previous ? { project: previous, reason: 'last' } : { project: null, reason: null };
  }, [choices, chosen, last, meetingTitle]);
  const choose = useCallback((projectId: string | null) => {
    setChosen({ projectId });
    void AsyncStorage.setItem(LAST_CHOICE_KEY, projectId ?? '').catch(() => undefined);
  }, []);
  const targetId = choices?.fixed ? null : (resolved.project?.projectId ?? null);
  const targetName = resolved.project?.name ?? '';
  const bind = useCallback(
    (meetingId: string) => {
      // A project session's meetings use its project on the server without a binding.
      if (!sessionId || targetId === null) return;
      const client = createVerityClient();
      if (!client) return;
      setUnbound(null);
      const call = ++binding.current;
      void (async () => {
        // A meeting the server does not have yet (404) or a lost connection is worth
        // waiting for while the screen is open and no newer bind replaced this one.
        for (let attempt = 1; alive.current && call === binding.current; attempt++) {
          try {
            await client.meetingKnowledge.setProject(sessionId, meetingId, targetId);
            return;
          } catch (error) {
            // A refused request (grant revoked, unknown project, signed out) stays
            // refused; only "meeting not there yet" and rate limits are retried.
            if (
              error instanceof VerityApiError &&
              error.status >= 400 &&
              error.status < 500 &&
              ![404, 408, 429].includes(error.status)
            ) {
              if (alive.current && call === binding.current)
                setUnbound({ meetingId, project: targetName });
              return;
            }
            await new Promise((resolve) =>
              setTimeout(resolve, Math.min(BIND_DELAY_MS * attempt, BIND_MAX_DELAY_MS)),
            );
          }
        }
      })();
    },
    [sessionId, targetId, targetName],
  );
  const problem = useCallback(
    (meetingId: string | undefined) =>
      unbound && unbound.meetingId === meetingId
        ? `Answering without project knowledge · ${unbound.project} could not be used.`
        : null,
    [unbound],
  );
  return { choices, ...resolved, choose, bind, unbound, problem };
}

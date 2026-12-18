import AsyncStorage from '@react-native-async-storage/async-storage';
import type { MeetingKnowledgeChoices, MeetingKnowledgeProject } from '@verity/mobile';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { createVerityClient } from './client';

const LAST_CHOICE_KEY = 'verity.meeting.knowledgeProject';
/** A device recording reaches the server with its first sync; binding waits for it. */
const BIND_ATTEMPTS = 8;
const BIND_DELAY_MS = 1_500;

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
  const alive = useRef(true);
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
  const target = choices?.fixed ? null : (resolved.project?.projectId ?? null);
  const bind = useCallback(
    (meetingId: string) => {
      // A project session's meetings use its project on the server without a binding.
      if (!sessionId || target === null) return;
      const client = createVerityClient();
      if (!client) return;
      void (async () => {
        for (let attempt = 1; attempt <= BIND_ATTEMPTS; attempt++) {
          try {
            await client.meetingKnowledge.setProject(sessionId, meetingId, target);
            return;
          } catch {
            await new Promise((resolve) => setTimeout(resolve, BIND_DELAY_MS * attempt));
          }
        }
      })();
    },
    [sessionId, target],
  );
  return { choices, ...resolved, choose, bind };
}

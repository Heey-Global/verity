import type { SessionSummary } from '@verity/mobile';
import { useMemo, useRef } from 'react';
import { moveProjectIdToIndex } from '../lib/projectReorder';

type RowCallbacks = {
  onRename: (() => void) | undefined;
  onToggleFavorite: (() => void) | undefined;
  onDelete: (() => void) | undefined;
  onSelect: (() => void) | undefined;
  onOpen: () => void;
  onMoveUp: (() => void) | undefined;
  onMoveDown: (() => void) | undefined;
};

export function useSessionRowCallbacks({
  sessions,
  scope,
  reordering,
  canRun = true,
  canRemove = true,
  canStar = true,
  onRename,
  onFavorite,
  onDelete,
  onSelect,
  onOpen,
  onReorder,
}: {
  sessions: readonly SessionSummary[];
  scope: string;
  reordering: boolean;
  /** Renaming needs Execute in the sessions' project (ADR 0023 §1); a star is
   *  the person's own and offered to everyone who sees the session. */
  canRun?: boolean;
  /** Deleting needs Manage there. */
  canRemove?: boolean;
  /** Starring needs only read access; outside a project an administrator's. */
  canStar?: boolean;
  onRename: (session: SessionSummary) => void;
  onFavorite: (session: SessionSummary) => void;
  onDelete: (session: SessionSummary) => void;
  onSelect?: ((id: string) => void) | undefined;
  onOpen: (session: SessionSummary) => void;
  onReorder: (scope: string, order: readonly string[]) => void;
}) {
  const previous = useRef<
    | {
        context: unknown[];
        order: string[];
        records: Map<string, { session: SessionSummary; callbacks: RowCallbacks }>;
      }
    | undefined
  >(undefined);
  return useMemo(() => {
    const order = sessions.map((session) => `session:${session.sessionId}`);
    const context = [
      scope,
      reordering,
      canRun,
      canRemove,
      canStar,
      onRename,
      onFavorite,
      onDelete,
      onSelect,
      onOpen,
      onReorder,
    ];
    const old = previous.current;
    const reusable =
      old !== undefined &&
      context.every((value, index) => value === old.context[index]) &&
      (!reordering ||
        (order.length === old.order.length && order.every((id, index) => id === old.order[index])));
    // A single updated session must not replace every sibling row's action props.
    const records = new Map<string, { session: SessionSummary; callbacks: RowCallbacks }>();
    const actions = new Map(
      sessions.map((session, index) => {
        const previousRecord = reusable ? old.records.get(session.sessionId) : undefined;
        const callbacks: RowCallbacks =
          previousRecord?.session === session
            ? previousRecord.callbacks
            : {
                onRename: canRun ? () => onRename(session) : undefined,
                onToggleFavorite: canStar ? () => onFavorite(session) : undefined,
                onDelete: canRemove ? () => onDelete(session) : undefined,
                onSelect: onSelect ? () => onSelect(session.sessionId) : undefined,
                onOpen: () => onOpen(session),
                onMoveUp:
                  reordering && index > 0
                    ? () => onReorder(scope, moveProjectIdToIndex(order, order[index]!, index - 1))
                    : undefined,
                onMoveDown:
                  reordering && index < sessions.length - 1
                    ? () => onReorder(scope, moveProjectIdToIndex(order, order[index]!, index + 1))
                    : undefined,
              };
        records.set(session.sessionId, { session, callbacks });
        return [session.sessionId, callbacks] as const;
      }),
    );
    previous.current = { context, order, records };
    return actions;
  }, [
    sessions,
    scope,
    reordering,
    canRun,
    canRemove,
    canStar,
    onRename,
    onFavorite,
    onDelete,
    onSelect,
    onOpen,
    onReorder,
  ]);
}

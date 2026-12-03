import type { ColumnType } from 'kysely';

/** How one person sees the overview: folds, read marks, dismissed items, stars. */
export interface UserViewStateTable {
  user_id: string;
  project_id: string | null;
  session_id: string | null;
  collapsed: ColumnType<boolean, boolean | undefined, boolean>;
  last_seen_event_count: number | null;
  /** Keys of the Home items this person dismissed, oldest first. */
  inbox_dismissed: ColumnType<string[], string | undefined, string>;
  /** This person's star on a session; `null` keeps the session's shared one. */
  favorite: ColumnType<boolean | null, boolean | null | undefined, boolean | null>;
}

/** A person's own order of the project list or of one project's sessions. */
export interface UserOverviewOrderTable {
  user_id: string;
  /** 'projects', or the JSON of the sessions' project id (`null` outside one). */
  group_key: string;
  project_id: string | null;
  ids: ColumnType<string[], string, string>;
}

export interface PersonalOverviewDatabase {
  user_view_state: UserViewStateTable;
  user_overview_order: UserOverviewOrderTable;
}

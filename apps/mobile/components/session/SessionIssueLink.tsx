import type { RepositoryIssues, SessionIssue, VerityClient } from '@verity/mobile';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert, Linking, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { UseBranches } from '../../hooks/useBranches';
import type { AttachAnchor } from '../../lib/attachMenu';
import { shownSessionIssue } from '../../lib/sessionIssue';
import { ActionMenu, type ActionMenuItem } from '../ActionMenu';
import { Button, OptionList, SearchField, Sheet, Text } from '../ui';
import type { SessionHeaderIssue } from './SessionHeaderTitle';

/** One open issue the picker offers, keyed `<repositoryId>#<number>`. */
interface IssueOption {
  key: string;
  repositoryId: string;
  number: number;
  title: string;
  where: string;
}

const keyOf = (repositoryId: string, number: number) => `${repositoryId}#${String(number)}`;

/** The open GitHub issues of the project's repositories, in the server's order:
 * the default repository first. */
export function linkableIssues(repositories: readonly RepositoryIssues[]): IssueOption[] {
  return repositories.flatMap((repository) =>
    repository.kind === 'github' && repository.status === 'ok'
      ? repository.issues.map((issue) => ({
          key: keyOf(repository.id, issue.number),
          repositoryId: repository.id,
          number: issue.number,
          title: issue.title,
          where: `${repository.owner}/${repository.repo} · #${String(issue.number)}`,
        }))
      : [],
  );
}

/** Whether `option` matches what was typed: its title, repository or number. */
function matches(option: IssueOption, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${option.title} ${option.where}`.toLowerCase();
  return words.every((word) => text.includes(word.replace(/^#/, '')));
}

/**
 * The session header's issue (docs/session-issue-links.md): the chip, and
 * where someone may change the link, its menu — open it on GitHub, choose
 * another issue, remove the link — and a `+ Issue` to link one. An older
 * server keeps the chip as it was: read off the branch, opening the issue.
 *
 * Returns what the header shows and the menu and sheet to render once.
 */
export function useSessionIssueLink({
  client,
  sessionId,
  projectId,
  branch,
  branches,
  editable,
}: {
  client: VerityClient;
  sessionId: string;
  projectId: string | null | undefined;
  branch: string | undefined;
  branches: Pick<UseBranches, 'issue' | 'owner' | 'repo' | 'codeHost' | 'refresh'>;
  /** False for someone who may only read the session. */
  editable: boolean;
}): { issue: SessionHeaderIssue | null; onAddIssue?: () => void; overlays: ReactNode } {
  // What the last change answered, until the branch list catches up with it.
  const [applied, setApplied] = useState<{ basis: unknown; issue: SessionIssue | null }>();
  const listed = branches.issue;
  const current =
    applied !== undefined && sameIssue(applied.basis, listed) ? applied.issue : listed;
  // Once the list moved on, the answer is moot: the list shows the newer state,
  // also when it later returns to the one the answer replaced.
  useEffect(() => {
    if (applied !== undefined && !sameIssue(applied.basis, listed)) setApplied(undefined);
  }, [applied, listed]);
  const shown = shownSessionIssue(current, branch, {
    owner: branches.owner,
    repo: branches.repo,
    host: branches.codeHost,
  });
  // A server that answers `issue` can change it, in a GitHub project: a Forgejo
  // project (`codeHost` set) keeps the issue its branch names.
  const changeable =
    editable &&
    projectId != null &&
    listed !== undefined &&
    branches.owner !== undefined &&
    branches.codeHost === undefined;
  const [menu, setMenu] = useState<AttachAnchor>();
  const [picking, setPicking] = useState(false);

  const change = useCallback(
    async (
      request: { action: 'choose'; repositoryId: string; number: number } | { action: 'remove' },
    ) => {
      const issue = await client.setSessionIssueLink(sessionId, request);
      setApplied({ basis: listed, issue });
      branches.refresh();
    },
    [client, sessionId, listed, branches],
  );

  const items: ActionMenuItem[] = [];
  if (shown?.url != null) {
    const url = shown.url;
    items.push({
      icon: 'external-link',
      title: `Open on ${shown.hostName}`,
      subtitle: `See issue #${String(shown.number)} there`,
      onPress: () => {
        setMenu(undefined);
        void Linking.openURL(url).catch(() => undefined);
      },
    });
  }
  items.push(
    {
      icon: 'repeat',
      title: 'Choose another issue',
      subtitle: 'Link this session to another open issue',
      onPress: () => {
        setMenu(undefined);
        setPicking(true);
      },
    },
    {
      icon: 'slash',
      title: 'Remove issue link',
      subtitle: 'The branch name will not link it again',
      onPress: () => {
        setMenu(undefined);
        change({ action: 'remove' }).catch((err: unknown) =>
          Alert.alert('Could not remove the issue link', errorText(err)),
        );
      },
    },
  );

  const issue: SessionHeaderIssue | null =
    shown === null
      ? null
      : {
          number: shown.number,
          url: shown.url,
          hostName: shown.hostName,
          ...(changeable ? { onPress: setMenu } : {}),
        };
  return {
    issue,
    ...(changeable && shown === null ? { onAddIssue: () => setPicking(true) } : {}),
    overlays: (
      <>
        {menu !== undefined ? (
          <ActionMenu
            anchor={menu}
            items={items}
            label={`Issue ${String(shown?.number ?? '')}`}
            onClose={() => setMenu(undefined)}
          />
        ) : null}
        {picking && projectId != null ? (
          <IssuePickerSheet
            client={client}
            projectId={projectId}
            current={
              current?.repositoryId ? keyOf(current.repositoryId, current.number) : undefined
            }
            onClose={() => setPicking(false)}
            onPick={async (option) => {
              await change({
                action: 'choose',
                repositoryId: option.repositoryId,
                number: option.number,
              });
              setPicking(false);
            }}
          />
        ) : null}
      </>
    ),
  };
}

function sameIssue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Lists the project's open GitHub issues to pick the session's from. */
function IssuePickerSheet({
  client,
  projectId,
  current,
  onClose,
  onPick,
}: {
  client: VerityClient;
  projectId: string;
  /** The key of the issue linked now, selected to begin with. */
  current: string | undefined;
  onClose: () => void;
  onPick: (option: IssueOption) => Promise<void>;
}) {
  const [options, setOptions] = useState<IssueOption[]>();
  const [loadError, setLoadError] = useState<string>();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(current);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();

  useEffect(() => {
    let active = true;
    client
      .listProjectIssues({ id: projectId })
      .then((repositories) => {
        if (active) setOptions(linkableIssues(repositories));
      })
      .catch(() => {
        if (active) setLoadError('Could not load issues');
      });
    return () => {
      active = false;
    };
  }, [client, projectId]);

  const byKey = useMemo(
    () => new Map((options ?? []).map((option) => [option.key, option])),
    [options],
  );
  const visible = (options ?? []).filter((option) => matches(option, query));
  const chosen = selected !== undefined ? byKey.get(selected) : undefined;

  const link = () => {
    if (!chosen) return;
    setSaving(true);
    setSaveError(undefined);
    onPick(chosen)
      .catch((err: unknown) => setSaveError(errorText(err)))
      .finally(() => setSaving(false));
  };

  return (
    <Sheet
      visible
      title="Choose an issue"
      onClose={onClose}
      dismissible={!saving}
      footer={
        <Button
          label="Link issue"
          onPress={link}
          loading={saving}
          disabled={chosen === undefined || chosen.key === current}
          fullWidth
        />
      }
    >
      <View style={styles.body}>
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder="Search open issues"
          accessibilityLabel="Search open issues"
        />
        {loadError !== undefined ? (
          <Text variant="bodySmall" tone="attention">
            {loadError}
          </Text>
        ) : options === undefined ? (
          <Text variant="bodySmall" tone="muted">
            Loading issues…
          </Text>
        ) : visible.length === 0 ? (
          <Text variant="bodySmall" tone="muted">
            {options.length === 0 ? 'No open GitHub issues' : 'No issue matches'}
          </Text>
        ) : (
          <OptionList
            options={visible.map((option) => option.key)}
            selected={selected}
            onSelect={setSelected}
            disabled={saving}
            accessibilityLabel="Open issues"
            describe={(key) => {
              const option = byKey.get(key);
              return option ? { label: option.title, detail: option.where } : { label: key };
            }}
          />
        )}
        {saveError !== undefined ? (
          <Text variant="bodySmall" tone="attention">
            {saveError}
          </Text>
        ) : null}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing.md },
}));

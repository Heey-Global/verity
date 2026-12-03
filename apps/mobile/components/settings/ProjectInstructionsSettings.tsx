import type { RepositoryInstructions } from '@verity/mobile';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { createVerityClient } from '../../lib/client';
import { useProjectAccess } from '../../lib/useProjectAccess';
import { CodeHostIcon } from '../CodeHostIcon';
import { Icon } from '../Icon';
import { Button, Card, CardHead, SectionHeader, StatusTag, Text, TextField } from '../ui';
import { SettingsMessage, SettingsScaffold } from './SettingsChrome';

const INSTRUCTIONS_LIMIT = 12_000;

type Snapshot = { instructions: string; revision: string };
type Repositories =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'loaded'; repositories: RepositoryInstructions[] };

/**
 * A project's Instructions on one page: the project's own rules, edited in
 * place, and below them the root AGENTS.md of each connected repository, shown
 * for reference only — those files belong to the repository and change there.
 * Changing the project's own rules needs manage; anyone else reads them.
 */
export function ProjectInstructionsSettings({ projectId }: { projectId: string }) {
  const client = useMemo(() => createVerityClient(), []);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [repositories, setRepositories] = useState<Repositories>({ state: 'loading' });
  // Read-only until the project confirmed manage, so no editor is taken away.
  const editable = useProjectAccess(client, projectId)?.manage === true;

  // Every load and save takes a ticket; only the latest may set the snapshot.
  // A reload that lands after a save would otherwise put back the revision the
  // save replaced, and the next Save would fail with a conflict nobody caused.
  const instructionsRequest = useRef(0);
  const loadInstructions = useCallback(
    async (preserveDraft = false) => {
      if (!client) return;
      const request = ++instructionsRequest.current;
      try {
        const next = await client.getProjectInstructions(projectId);
        if (request !== instructionsRequest.current) return;
        setSnapshot(next);
        if (!preserveDraft) setDraft(next.instructions);
        setError(undefined);
      } catch (failure) {
        if (request !== instructionsRequest.current) return;
        setError(failure instanceof Error ? failure.message : 'Could not load Instructions');
      }
    },
    [client, projectId],
  );
  // Loaded on its own: a code host that is down must not keep the project's
  // own Instructions from being read or edited. The same ticket rule applies.
  const repositoryRequest = useRef(0);
  const loadRepositories = useCallback(async () => {
    if (!client) return;
    const request = ++repositoryRequest.current;
    setRepositories({ state: 'loading' });
    let next: Repositories;
    try {
      next = {
        state: 'loaded',
        repositories: await client.getProjectRepositoryInstructions(projectId),
      };
    } catch {
      next = { state: 'failed' };
    }
    if (request === repositoryRequest.current) setRepositories(next);
  }, [client, projectId]);
  useEffect(() => {
    void loadInstructions();
    void loadRepositories();
  }, [loadInstructions, loadRepositories]);

  const save = async () => {
    if (!client || !snapshot || saving) return;
    setSaving(true);
    // A new attempt replaces the last failure, so its Retry is not offered
    // while this save is out (see `onRetry` below).
    setError(undefined);
    const request = ++instructionsRequest.current;
    try {
      const next = await client.replaceProjectInstructions(projectId, {
        instructions: draft,
        revision: snapshot.revision,
      });
      // A reload started after this save is newer and wins.
      if (request !== instructionsRequest.current) return;
      setSnapshot(next);
      setDraft(next.instructions);
      setError(undefined);
    } catch (failure) {
      if (request !== instructionsRequest.current) return;
      // The draft stays: a conflict or a lost connection must not cost the edit.
      setError(failure instanceof Error ? failure.message : 'Could not save Instructions');
    } finally {
      setSaving(false);
    }
  };

  if (!client)
    return (
      <SettingsMessage
        screenTitle="Instructions"
        title="Server unavailable"
        subtitle="Connect to your Verity server to edit Instructions."
      />
    );
  const changed = snapshot !== undefined && draft !== snapshot.instructions;
  const present =
    repositories.state === 'loaded'
      ? repositories.repositories.filter((repository) => repository.status === 'present')
      : [];
  const unavailable =
    repositories.state === 'loaded'
      ? repositories.repositories.filter((repository) => repository.status === 'unavailable')
      : [];
  return (
    <SettingsScaffold
      title="Instructions"
      detail
      state={{ error, saving }}
      // No reload while a save is out: whichever answered last would decide the
      // revision, and a reload that lost the race would cause a false conflict.
      onRetry={
        saving
          ? undefined
          : () => {
              void loadInstructions(snapshot !== undefined);
            }
      }
    >
      <Text variant="bodySmall" tone="muted">
        Instructions are rules every agent in this project follows. Repositories can add their own
        for work in that repository.
      </Text>
      <ProjectInstructionsCard
        draft={draft}
        onChange={setDraft}
        loaded={snapshot !== undefined}
        editable={editable}
        saving={saving}
        changed={changed}
        onSave={() => {
          void save();
        }}
      />
      {present.length > 0 ? <SectionHeader title="From repositories" /> : null}
      {present.map((repository) => (
        <RepositoryInstructionsCard key={repository.id} repository={repository} />
      ))}
      {repositories.state === 'failed' || unavailable.length > 0 ? (
        <RepositoryLoadFailure
          names={
            repositories.state === 'failed' ? [] : unavailable.map((repository) => repository.name)
          }
          onRetry={() => {
            void loadRepositories();
          }}
        />
      ) : null}
    </SettingsScaffold>
  );
}

function ProjectInstructionsCard({
  draft,
  onChange,
  loaded,
  editable,
  saving,
  changed,
  onSave,
}: {
  draft: string;
  onChange: (draft: string) => void;
  loaded: boolean;
  editable: boolean;
  saving: boolean;
  changed: boolean;
  onSave: () => void;
}) {
  const { theme } = useUnistyles();
  return (
    <Card stacked divided>
      <CardHead
        leading={{ element: <Icon name="layers" size={16} color={theme.colors.action} /> }}
        title="Project instructions"
        subtitle={editable ? 'Tap the text to edit' : 'Project managers change these'}
      />
      {editable ? (
        <TextField
          label="Project instructions"
          inline
          value={draft}
          onChangeText={onChange}
          placeholder="Add rules every agent in this project follows."
          multiline
          // Sized to the text, so the card reads as a document rather than a box.
          lines={{ min: Math.min(Math.max(3, draft.split('\n').length), 40), max: 40 }}
          maxLength={INSTRUCTIONS_LIMIT}
          disabled={!loaded || saving}
        />
      ) : (
        <Text variant="body" tone={draft.length > 0 ? undefined : 'muted'} selectable>
          {draft.length > 0 ? draft : loaded ? 'No project instructions yet.' : ''}
        </Text>
      )}
      {editable && changed ? (
        <Button label="Save" fullWidth loading={saving} onPress={onSave} />
      ) : null}
    </Card>
  );
}

function RepositoryInstructionsCard({
  repository,
}: {
  repository: Extract<RepositoryInstructions, { status: 'present' }>;
}) {
  const { theme } = useUnistyles();
  return (
    <Card stacked divided>
      <CardHead
        leading={{
          element: <CodeHostIcon provider={repository.kind} color={theme.colors.action} />,
        }}
        title={repository.name}
        subtitle={repository.path}
        trailing={<StatusTag intent="optional" label="Read only" />}
      />
      <Text variant="bodySmall" tone="muted">
        {repository.instructions}
      </Text>
      {repository.truncated ? (
        <Text variant="footnote" tone="faint">
          Shortened here. The full file is in the repository.
        </Text>
      ) : null}
    </Card>
  );
}

function RepositoryLoadFailure({ names, onRetry }: { names: string[]; onRetry: () => void }) {
  return (
    <>
      <Text variant="footnote" tone="faint">
        {names.length === 0
          ? 'Repository instructions could not be loaded.'
          : `Could not load AGENTS.md from ${names.join(', ')}.`}
      </Text>
      <Button label="Try again" variant="secondary" size="compact" onPress={onRetry} />
    </>
  );
}

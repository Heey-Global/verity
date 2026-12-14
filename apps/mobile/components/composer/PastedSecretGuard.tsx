// A credential pasted into a message is caught before it reaches the agent: the
// composer says what it looks like and, for a person who may add project secrets,
// offers to store it in the Safe so the message carries only its name. Checked on
// this device only; the Server does not look (decided 2026-12-13).
import {
  findPastedSecrets,
  replacePastedSecret,
  uniqueSecretName,
  type PastedSecret,
  type VerityClient,
} from '@verity/mobile';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { createVerityClient } from '../../lib/client';
import { heldPastedSecret } from '../../lib/pastedSecrets';
import { projectAccess } from '../../lib/projectAccess';
import { SecretValueSheet } from '../settings/SafeSecretParts';
import { Button, HintBox, Sheet } from '../ui';

/** What storing a secret in this project needs; `null` when this person may not. */
export interface StoreTarget {
  client: VerityClient;
  projectId: string;
  viewerId: string;
  names: string[];
  offerUsage: boolean;
  /** Whether the Safe's key changed; mockups, which have no device key store, answer themselves. */
  checkKey?: (client: VerityClient, projectId: string) => Promise<boolean>;
}

async function loadStoreTarget(
  client: VerityClient,
  projectId: string,
): Promise<StoreTarget | null> {
  const detail = await client.getProject(projectId);
  const access = projectAccess(detail.viewer);
  // Adding a project secret is Manage's (ADR 0035); others are only warned.
  if (!access.manage && !access.administrator) return null;
  const [list, team] = await Promise.all([
    client.safeSecrets.list(projectId),
    client.getProjectTeam(projectId).catch(() => null),
  ]);
  return {
    client,
    projectId,
    viewerId: list.viewerId,
    names: list.secrets.map((secret) => secret.name),
    offerUsage: team === null || team.members.length > 1,
  };
}

/**
 * Where a project's store target comes from. The app reads the server; mockups,
 * which have none, provide a fixed answer.
 */
export const PastedSecretTargetSource = createContext<
  (projectId: string) => Promise<StoreTarget | null>
>(async (projectId) => {
  const client = createVerityClient();
  return client === null ? null : loadStoreTarget(client, projectId);
});

export function usePastedSecretGuard({
  value,
  onChangeText,
  onSend,
  canSend = true,
  projectId,
  conversationId,
  disabled = false,
}: {
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  /** The caller's own gate (a message still on its way): a deferred send waits for it. */
  canSend?: boolean;
  /** The conversation's project; without one a pasted value is only warned about. */
  projectId?: string | null | undefined;
  /** Resets what was ignored or asked when the field moves to another conversation. */
  conversationId?: string | undefined;
  disabled?: boolean;
}): { send: () => void; hint: ReactNode; sheets: ReactNode } {
  const [ignored, setIgnored] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState<PastedSecret | null>(null);
  // `send`: stored from the question Send raised, so the message goes out once saved.
  const [storing, setStoring] = useState<{ secret: PastedSecret; send: boolean } | null>(null);
  // The draft that names the stored secret; sent once the caller's draft reads it,
  // since the caller's send reads its own state, not the text handed to it.
  // `from` is the draft before; a draft that is neither has moved on, and nothing is sent.
  const [sendWhen, setSendWhen] = useState<{ text: string; from: string } | null>(null);
  const [loadedTarget, setTarget] = useState<StoreTarget | null>(null);
  // A target read for another conversation's project never stores into this one.
  const target =
    loadedTarget !== null && loadedTarget.projectId === projectId ? loadedTarget : null;
  const loadTarget = useContext(PastedSecretTargetSource);
  // The draft now, for a save that resolves after dictation or a sync changed it.
  const latestValue = useRef(value);
  latestValue.current = value;
  // The store in progress: a save that ends after its sheet closed (another
  // conversation, a locked one) must not write into the draft shown now.
  const currentStoring = useRef(storing);
  currentStoring.current = storing;

  // A known format first, so the hint names the value Send would ask about.
  const hit = useMemo(() => {
    const open = findPastedSecrets(value).filter((candidate) => !ignored.has(candidate.value));
    return open.find((candidate) => candidate.confidence === 'certain') ?? open[0];
  }, [value, ignored]);
  const looking = hit !== undefined && !disabled;

  // The project it was read for, whatever the answer: "may not store" is an answer
  // too, and is not read again. A failed read is not, and is tried again.
  const [readFor, setReadFor] = useState<string | null>(null);
  // Bumped by Send while no answer is in, so a failed read is tried again then.
  const [readAttempt, setReadAttempt] = useState(0);
  // Another conversation starts with nothing ignored, asked or being stored.
  useEffect(() => {
    setIgnored(new Set());
    setAsking(null);
    setStoring(null);
    setSendWhen(null);
    setTarget(null);
    setReadFor(null);
  }, [projectId, conversationId]);

  // Read only once something was pasted: most messages never need the project's rights.
  // A target is read once per project and kept while the draft changes, so an open
  // add sheet survives a dictated word or a synced draft behind it.
  const targetRead = readFor === projectId;
  useEffect(() => {
    if (!looking || !projectId || targetRead) return;
    let active = true;
    loadTarget(projectId)
      .then((next) => {
        if (!active) return;
        setTarget(next);
        setReadFor(projectId);
      })
      .catch(() => active && setTarget(null));
    return () => {
      active = false;
    };
  }, [loadTarget, looking, projectId, targetRead, readAttempt]);

  // Without a target, or in a locked conversation, the add sheet closes; it must not
  // come back on its own, with the person's edits gone, once another target loads.
  useEffect(() => {
    if (target === null || disabled) setStoring(null);
  }, [disabled, target]);

  const ignore = useCallback((secret: PastedSecret) => {
    setIgnored((current) => new Set([...current, secret.value]));
  }, []);

  const send = useCallback(() => {
    const held = heldPastedSecret(value, ignored);
    if (held === undefined) onSend();
    else {
      if (!targetRead) setReadAttempt((attempt) => attempt + 1);
      setAsking(held);
    }
  }, [ignored, onSend, targetRead, value]);

  useEffect(() => {
    if (sendWhen === null) return;
    if (value === sendWhen.text) {
      setSendWhen(null);
      // Through the guard, so another credential in the same message still asks; and
      // only when the caller could send now, else Send stays the person's to press.
      if (canSend && !disabled) send();
    } else if (value !== sendWhen.from) setSendWhen(null);
  }, [canSend, disabled, send, sendWhen, value]);

  const remove = (secret: PastedSecret) => onChangeText(withoutValue(value, secret.value));

  const canStore = target !== null;
  const hint = looking ? (
    <PastedSecretHint
      secret={hit}
      canStore={canStore}
      onStore={() => setStoring({ secret: hit, send: false })}
      onRemove={() => remove(hit)}
      onIgnore={() => ignore(hit)}
    />
  ) : null;

  const sheets = (
    <>
      {asking !== null ? (
        <PastedSecretSendSheet
          secret={asking}
          canStore={canStore}
          onStore={() => {
            setStoring({ secret: asking, send: true });
            setAsking(null);
          }}
          onRemove={() => {
            remove(asking);
            setAsking(null);
          }}
          onSendAnyway={() => {
            // Consent covers the credential the sheet named; another one is asked about next.
            const seen = new Set([...ignored, asking.value]);
            setIgnored(seen);
            const next = heldPastedSecret(value, seen);
            if (next !== undefined) {
              setAsking(next);
              return;
            }
            setAsking(null);
            // The same gate as Send: a message still on its way, or a locked
            // conversation, leaves Send to be pressed again.
            if (canSend && !disabled) onSend();
          }}
          onEdit={() => setAsking(null)}
        />
      ) : null}
      {target !== null && storing !== null ? (
        <SecretValueSheet
          client={target.client}
          projectId={target.projectId}
          viewerId={target.viewerId}
          offerUsage={target.offerUsage}
          {...(target.checkKey === undefined ? {} : { checkKey: target.checkKey })}
          visible
          initialName={uniqueSecretName(storing.secret.suggestedName, target.names)}
          initialValue={storing.secret.value}
          onClose={() => setStoring(null)}
          onSaved={(secret) => {
            if (currentStoring.current !== storing) return;
            setTarget({ ...target, names: [...target.names, secret.name] });
            const current = latestValue.current;
            const next = replacePastedSecret(current, storing.secret.value, secret.name);
            onChangeText(next);
            // Only a draft that now names the secret goes out; one the person changed
            // meanwhile, so the value is gone, waits for Send.
            if (storing.send && next !== current) setSendWhen({ text: next, from: current });
            setStoring(null);
          }}
        />
      ) : null}
    </>
  );

  return { send, hint, sheets };
}

/**
 * The guard around a field that is not a `Composer`, such as a meeting's note and
 * question: the hint above, `children` given the guarded send, the question below.
 */
export function PastedSecretGate({
  children,
  ...field
}: Pick<Parameters<typeof usePastedSecretGuard>[0], 'value' | 'onChangeText' | 'onSend'> & {
  children: (send: () => void) => ReactNode;
}) {
  const guard = usePastedSecretGuard(field);
  return (
    <>
      {guard.hint}
      {children(guard.send)}
      {guard.sheets}
    </>
  );
}

/**
 * The text without `secret`, joining the space on either side into one. Everything
 * else stays as written: indentation in pasted code is not the guard's to change.
 */
export function withoutValue(text: string, secret: string): string {
  const joined = text
    .split(secret)
    .reduce((left, part) =>
      left.endsWith(' ') && part.startsWith(' ') ? left + part.slice(1) : left + part,
    );
  // At either edge there is no second space to join, only the one left behind.
  const start = text.startsWith(secret) && joined.startsWith(' ') ? 1 : 0;
  const end = text.endsWith(secret) && joined.endsWith(' ') ? joined.length - 1 : joined.length;
  return joined.slice(start, end);
}

/** Above the field while the message holds a credential. */
function PastedSecretHint({
  secret,
  canStore,
  onStore,
  onRemove,
  onIgnore,
}: {
  secret: PastedSecret;
  /** The person may add secrets to the conversation's project. */
  canStore: boolean;
  onStore: () => void;
  onRemove: () => void;
  onIgnore: () => void;
}) {
  return (
    <View style={styles.hint}>
      <HintBox
        icon="key"
        title={`${secret.confidence === 'certain' ? secret.label : 'Possible key'} in your message`}
        message={
          canStore
            ? 'The agent would see this value. Store it as a secret, and the message names it instead.'
            : 'The agent would see this value. Remove it unless the agent must read it.'
        }
      >
        <View style={styles.actions}>
          {canStore ? (
            <Button label="Save as secret" size="small" variant="secondary" onPress={onStore} />
          ) : (
            <Button label="Remove" size="small" variant="secondary" onPress={onRemove} />
          )}
          <Button label="Ignore" size="small" variant="text" onPress={onIgnore} />
        </View>
      </HintBox>
    </View>
  );
}

/** Asks before a message with a credential goes out. */
export function PastedSecretSendSheet({
  secret,
  canStore,
  onStore,
  onRemove,
  onSendAnyway,
  onEdit,
}: {
  secret: PastedSecret;
  canStore: boolean;
  onStore: () => void;
  onRemove: () => void;
  onSendAnyway: () => void;
  onEdit: () => void;
}) {
  return (
    <Sheet
      visible
      title="Before you send"
      onClose={onEdit}
      footer={
        <View style={styles.footer}>
          {canStore ? (
            <Button label="Save as secret" fullWidth onPress={onStore} />
          ) : (
            <Button label="Remove value" fullWidth onPress={onRemove} />
          )}
          <Button label="Send anyway" variant="secondary" fullWidth onPress={onSendAnyway} />
          <Button label="Edit message" variant="text" fullWidth onPress={onEdit} />
        </View>
      }
    >
      {/* The same red box as above the field: one warning, one look. */}
      <HintBox
        icon="key"
        title={`${secret.label} in your message`}
        message={
          canStore
            ? 'The agent would see this value and keep it in the conversation. Store it as a project secret instead: the message then names the secret, and the agent can use it without reading it.'
            : 'The agent would see this value and keep it in the conversation. Remove it unless the agent must read it.'
        }
      />
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  hint: { paddingHorizontal: theme.spacing.md, paddingBottom: theme.spacing.sm },
  actions: { flexDirection: 'row', gap: theme.spacing.sm },
  footer: { gap: theme.spacing.sm },
}));

import {
  knowledgeSources,
  type AnswerKnowledgeSource,
  type AssistantApproval,
  type AssistantConversationItem,
  type AssistantQuestion,
} from '@verity/mobile';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useComposerAttachments } from '../hooks/useComposerAttachments';
import { useVoiceInput } from '../hooks/useVoiceInput';
import { createVerityClient } from '../lib/client';
import { AssistantSchedulingOverview } from './AssistantSchedulingBar';
import { taskAccountScope } from '../lib/tasksStore';
import {
  answerVerity,
  discardOutgoing,
  dismissVerityNotice,
  retryOutgoing,
  sendToVerity,
  useVerity,
  type Outgoing,
  type VerityState,
} from '../lib/verityConversation';
import { outboxAttachmentShown } from '../lib/verityOutboxFiles';
import { subscribeVerityShortcut } from '../lib/voiceShortcut';
import { AttachMenu } from './AttachMenu';
import { MarkdownText } from './chat/MarkdownText';
import { KnowledgeSourceRows, openKnowledgeSource } from './knowledge/KnowledgeSourceRows';
import { Composer, MAX_ATTACHMENTS_PER_TURN } from './composer/Composer';
import { MessageAttachments } from './MessageAttachments';
import {
  subscribeVerityPrefill,
  takeVerityPrefill,
  type VerityPrefill,
} from '../lib/verityPrefill';
import { Button, Card, CardHead, Sheet, StatusDot, StatusTag, Text } from './ui';
import { HandoffCard, VerityApprovalCard } from './verity/HandoffCard';
import { VerityMark } from './VerityMark';

/** How old a meeting still being readied may be to open by itself once it is ready. */
const RECENT_MEETING_MS = 2 * 60_000;

type MeetingItem = Extract<AssistantConversationItem, { kind: 'meeting' }>;

/** The live meeting screen for a meeting Verity prepared or joined, in her session. */
function meetingRoute(sessionId: string, item: MeetingItem) {
  return {
    pathname: '/meeting/[sessionId]' as const,
    params:
      item.action === 'join'
        ? { sessionId }
        : {
            sessionId,
            prepare: '1',
            // Each opening fills the screen in again, even for the same meeting.
            request: `${item.id}-${String(Date.now())}`,
            source: item.mode === 'online' ? 'online' : 'presence',
            ...(item.eventKey ? { eventKey: item.eventKey } : {}),
          },
  };
}

/** What the user had typed or dictated but not sent, kept across minimising,
 *  and only offered again in the account it was written in. */
let draft = { scope: null as string | null, text: '' };

/**
 * Verity's panel behind the V (docs/assistant.md): the one way to tell Verity
 * something, by voice or typing, and to answer her. Closing it minimises the
 * conversation; nothing Verity works on stops, and an open question waits here
 * and on Home.
 */
export function VerityPanel({
  mode,
  projectId,
  onClose,
}: {
  /** `voice` starts listening at once; `text` opens with the keyboard. */
  mode: 'voice' | 'text';
  /** The project on screen, offered to Verity as context. */
  projectId: string | null;
  onClose(): void;
}) {
  const verity = useVerity(true);
  const [text, setText] = useState(() => (draft.scope === taskAccountScope() ? draft.text : ''));
  const [sending, setSending] = useState(false);
  // The plus and its add menu, as in a session chat.
  const picker = useComposerAttachments();
  // Words and files another screen prepared (the support report), taken once:
  // on open, or straight away when it arrives while the panel is open. It adds
  // to what the person already wrote instead of replacing it. Taken in the
  // effect, not in render, so a second render pass cannot consume it.
  useEffect(() => {
    const apply = (next: VerityPrefill | null) => {
      if (next === null) return;
      setText((current) => (current.trim() ? `${current}\n\n${next.text}` : next.text));
      // Within the composer's own limit; the report comes first.
      picker.setAttachments((current) =>
        [...next.attachments, ...current].slice(0, MAX_ATTACHMENTS_PER_TURN),
      );
    };
    apply(takeVerityPrefill());
    return subscribeVerityPrefill(() => apply(takeVerityPrefill()));
    // Only on open: later renders must not put the prefill back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // State lags a fast double tap; this guards the second one.
  const sendingRef = useRef(false);
  const dictated = useRef(false);
  const voice = useVoiceInput(text, (value) => {
    if (value.trim()) dictated.current = true;
    setText(value);
  });
  const started = useRef(false);
  useEffect(() => {
    draft = { scope: taskAccountScope(), text };
  }, [text]);
  // The shortcut that opened the panel starts and stops dictation while it is open.
  useEffect(() => subscribeVerityShortcut(() => voice.toggle()), [voice]);
  useEffect(() => {
    if (started.current || mode !== 'voice') return;
    started.current = true;
    voice.toggle();
  }, [mode, voice]);

  // Send pressed while dictating: stop, and send once the final words are in.
  const sendWhenStopped = useRef(false);
  const send = async () => {
    if (voice.state === 'recording') {
      sendWhenStopped.current = true;
      voice.toggle();
      return;
    }
    const message = text.trim();
    const attachments = picker.attachments;
    if ((!message && attachments.length === 0) || sendingRef.current) return;
    if (picker.attachingRecent || attachments.length > MAX_ATTACHMENTS_PER_TURN) return;
    sendingRef.current = true;
    setSending(true);
    try {
      // The outbox holds it from here on, so the field can clear even offline.
      setText('');
      picker.setAttachments([]);
      draft = { scope: null, text: '' };
      await sendToVerity({
        text: message,
        input: dictated.current ? 'voice' : 'text',
        projectId,
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      dictated.current = false;
    } catch (error) {
      setText(message);
      picker.setAttachments((current) => [...attachments, ...current]);
      Alert.alert('Not sent', error instanceof Error ? error.message : 'Try again');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  useEffect(() => {
    if (voice.state !== 'idle' || !sendWhenStopped.current) return;
    sendWhenStopped.current = false;
    // Dictation failed: the words may be cut short, so they wait for a look first.
    if (voice.error) return;
    void send();
  });

  const conversation = verity.conversation;
  const sessionId = conversation?.sessionId ?? null;
  const client = useMemo(() => (sessionId === null ? null : createVerityClient()), [sessionId]);
  const openMeeting = (item: MeetingItem) => {
    if (!sessionId) return;
    if (voice.state === 'recording') voice.toggle();
    onClose();
    router.push(meetingRoute(sessionId, item));
  };
  const openSession = (id: string) => {
    if (voice.state === 'recording') voice.toggle();
    onClose();
    router.push(`/session/${id}`);
  };
  const openSource = (source: AnswerKnowledgeSource) => {
    if (voice.state === 'recording') voice.toggle();
    onClose();
    openKnowledgeSource(source);
  };
  // A handoff's approval is decided on its own card; the rest wait at the end.
  const approvals = conversation?.approvals ?? [];
  const onCards = new Set(
    (conversation?.items ?? []).flatMap((item) =>
      item.kind === 'assignment' && item.approvalId !== undefined ? [item.approvalId] : [],
    ),
  );
  // A meeting Verity readies while the panel is open is what the user just asked for:
  // its screen opens by itself. Meetings already settled when the panel opened do not.
  const seenMeetings = useRef<Set<string> | null>(null);
  const openedAt = useRef(Date.now());
  useEffect(() => {
    if (!conversation) return;
    const meetings = conversation.items.filter((item) => item.kind === 'meeting');
    if (seenMeetings.current === null) {
      // One still being readied moments ago is the one the user is waiting for; an older
      // pending one belongs to a turn they left, and must not pull them into it later.
      const recent = Date.now() - RECENT_MEETING_MS;
      seenMeetings.current = new Set(
        meetings
          .filter((item) => item.state !== 'pending' || item.at < recent)
          .map((item) => item.id),
      );
      return;
    }
    const fresh = meetings.find(
      (item) =>
        item.state === 'ready' &&
        !seenMeetings.current?.has(item.id) &&
        // A refresh can bring in a meeting readied long before, e.g. from the Watch.
        item.at >= openedAt.current - RECENT_MEETING_MS,
    );
    for (const item of meetings) if (item.state !== 'pending') seenMeetings.current.add(item.id);
    if (fresh) openMeeting(fresh);
  });
  return (
    <Sheet
      visible
      anchorEnd
      title="Verity"
      titleLeading={<VerityMark size={32} glow={false} />}
      onClose={() => {
        if (voice.state === 'recording') voice.toggle();
        onClose();
      }}
      footer={
        // The session chat's composer and add menu, without the engine chip (Verity
        // chooses her engine herself) and without the session's meetings and
        // connectors. Listening shows here, once.
        <>
          {client !== null && sessionId !== null ? (
            <AssistantSchedulingOverview
              client={client}
              sessionId={sessionId}
              onNavigate={onClose}
            />
          ) : null}
          <Composer
            flush
            value={text}
            onChangeText={(value) => {
              voice.onComposerEdit(value);
              setText(value);
            }}
            placeholder={voice.state === 'recording' ? 'Listening…' : 'Ask or tell Verity anything'}
            voiceState={voice.state}
            onMic={voice.toggle}
            onSend={() => void send()}
            canSend={
              (text.trim().length > 0 || picker.attachments.length > 0) &&
              picker.attachments.length <= MAX_ATTACHMENTS_PER_TURN &&
              !picker.attachingRecent &&
              !sending
            }
            sending={sending}
            autoFocus={mode === 'text'}
            accessibilityLabel="Message to Verity"
            sendAccessibilityLabel="Send to Verity"
            attachments={picker.attachments}
            attachingRecent={picker.attachingRecent}
            onAttach={picker.onAttach}
            onDropFiles={picker.onDropFiles}
            onDropRejected={picker.onDropRejected}
            onRemoveAttachment={picker.onRemoveAttachment}
          />
          <AttachMenu
            visible={picker.menuOpen}
            anchor={picker.anchor}
            handlers={{
              onCapturePhoto: picker.onCapturePhoto,
              onPickPhotos: picker.onPickPhotos,
              onPickFiles: picker.onPickFiles,
            }}
            onAttachRecent={picker.onAttachRecent}
            remainingAttachments={picker.remaining}
            onClose={() => picker.setMenuOpen(false)}
            onDismiss={picker.runPendingPick}
          />
        </>
      }
    >
      <View style={styles.body}>
        {/* One continuing conversation, oldest first: the sheet opens at its end. The
            server's projection holds the latest 40 entries (ASSISTANT_CONVERSATION_ITEMS);
            the session behind the expand button keeps the rest. */}
        {(conversation?.items ?? []).map((item, index, items) => (
          <View key={item.id} style={styles.body}>
            {item.at > 0 ? <DayHeading at={item.at} previous={items[index - 1]?.at} /> : null}
            <ItemView
              item={item}
              approvals={approvals}
              onOpenMeeting={sessionId ? openMeeting : null}
              onOpenSession={openSession}
              onOpenSource={openSource}
            />
          </View>
        ))}
        {verity.outbox.map((entry) => (
          <OutgoingCard key={entry.requestId} entry={entry} />
        ))}
        {conversation?.question ? (
          <QuestionCard
            key={conversation.question.id}
            question={conversation.question}
            answering={verity.outbox.some(
              (entry) => entry.kind === 'answer' && entry.questionId === conversation.question?.id,
            )}
          />
        ) : null}
        {approvals
          .filter((approval) => !onCards.has(approval.id))
          .map((approval) =>
            approval.tool === 'verity_session_handoff' ||
            approval.tool.endsWith('__verity_session_handoff') ? (
              <HandoffCard
                key={approval.id}
                approval={approval}
                item={{
                  kind: 'assignment',
                  id: approval.id,
                  project: null,
                  title: '',
                  at: 0,
                  state: 'pending',
                }}
                onOpenSession={openSession}
              />
            ) : (
              <VerityApprovalCard key={approval.id} approval={approval} sessionId={sessionId} />
            ),
          )}
        {verity.notice ? (
          <Card>
            <Text variant="bodySmall">{verity.notice}</Text>
            <Button label="OK" variant="text" size="compact" onPress={dismissVerityNotice} />
          </Card>
        ) : null}
        <StateLine verity={verity} listening={voice.state === 'recording'} />
        {voice.error ? (
          <Text variant="subtitle" tone="attention">
            {voice.error} You can type instead.
          </Text>
        ) : null}
      </View>
    </Sheet>
  );
}

function StateLine({ verity, listening }: { verity: VerityState; listening: boolean }) {
  // Listening is shown in the field below; a second line here repeated it.
  if (listening) return null;
  if (verity.access === 'denied')
    return (
      <Text variant="subtitle">
        Verity is available to administrators of this server. Ask one to give you access.
      </Text>
    );
  const conversation = verity.conversation;
  if (conversation === null)
    return verity.access === 'offline' ? (
      <StatusDot intent="unknown" label="Waiting for a connection" />
    ) : null;
  if (conversation.availability === 'disabled')
    return (
      <View style={styles.row}>
        <Text variant="subtitle" style={styles.flex}>
          Verity is switched off. What you say stays here to send once she is on.
        </Text>
        <Button
          label="Settings"
          variant="text"
          size="compact"
          onPress={() => router.push('/settings/assistant')}
        />
      </View>
    );
  if (conversation.availability === 'unavailable')
    return (
      <Text variant="subtitle">
        Verity&apos;s conversation is not available. Switch her on again in settings.
      </Text>
    );
  switch (conversation.state) {
    case 'working':
      return <StatusDot intent="transient" label="Working" />;
    // Waiting on an answer is a normal next step, not a problem (design system § 8).
    case 'needs_you':
      return <StatusDot intent="action" label="Needs you" />;
    case 'failed':
      return <StatusDot intent="needsSetup" label="Stopped with an error" />;
    default:
      // Idle needs no line: the conversation above says what happened last.
      return conversation.items.length === 0 ? (
        <Text variant="subtitle">Ask her something or tell her what needs doing.</Text>
      ) : null;
  }
}

function OutgoingCard({ entry }: { entry: Outgoing }) {
  const label = entry.kind === 'message' ? entry.text : `Answer: ${entry.labels.join(', ')}`;
  const attachments = entry.kind === 'message' ? (entry.attachments ?? []) : [];
  return (
    <Card muted>
      {attachments.length > 0 ? (
        <MessageAttachments
          attachments={attachments.map((attachment) => ({
            ...attachment,
            ...outboxAttachmentShown(attachment),
          }))}
          label="waiting image"
        />
      ) : null}
      {label ? (
        <Text variant="bodySmall" numberOfLines={3}>
          {label}
        </Text>
      ) : null}
      <Text variant="footnote">{entry.error ?? 'Sending…'}</Text>
      {entry.held ? (
        <View style={styles.row}>
          <Button
            label="Retry"
            variant="secondary"
            size="compact"
            onPress={() => void retryOutgoing(entry.requestId)}
          />
          <Button
            label="Discard"
            variant="text"
            size="compact"
            onPress={() => void discardOutgoing(entry.requestId)}
          />
        </View>
      ) : null}
    </Card>
  );
}

function ItemView({
  item,
  approvals,
  onOpenMeeting,
  onOpenSession,
  onOpenSource,
}: {
  item: AssistantConversationItem;
  approvals: readonly AssistantApproval[];
  onOpenMeeting: ((item: MeetingItem) => void) | null;
  onOpenSession: (sessionId: string) => void;
  onOpenSource: (source: AnswerKnowledgeSource) => void;
}) {
  switch (item.kind) {
    case 'message':
      return (
        <View style={styles.mine}>
          {item.attachments ? <MessageAttachments attachments={item.attachments} /> : null}
          {item.text ? <Text variant="bodySmall">{item.text}</Text> : null}
        </View>
      );
    case 'reply': {
      // The project knowledge it cites moves out of the text into rows that open it.
      const { text, sources } = knowledgeSources(item.text);
      // Her words carry her mark, as her recommendations do on Home (§ 5.8).
      return (
        <View style={styles.reply} testID="verity-reply">
          <VerityMark size={22} glow={false} />
          {/* Rendered like an agent's reply in a session: lists, bold, links. */}
          <View style={styles.replyText}>
            <MarkdownText
              content={text}
              onOpenLocalFile={null}
              onOpenAppLink={null}
              sessionFileImageSource={null}
              onOpenImage={ignoreImage}
            />
            <KnowledgeSourceRows sources={sources} onOpen={onOpenSource} />
          </View>
        </View>
      );
    }
    case 'task':
      return (
        <Card stacked>
          <CardHead
            title={item.title}
            subtitle={
              item.state === 'failed'
                ? 'Could not save the task'
                : item.state === 'pending'
                  ? 'Saving task…'
                  : 'Task · no work started'
            }
            trailing={
              item.state === 'saved' ? (
                <StatusTag intent="ready" label="Saved" />
              ) : item.state === 'failed' ? (
                <StatusTag intent="needsSetup" label="Failed" />
              ) : (
                <StatusDot intent="transient" label="Saving" />
              )
            }
          />
        </Card>
      );
    // A case Verity hands to a project: decided on this card while it waits for the user,
    // then the same card follows the session to its result.
    case 'assignment':
      return (
        <HandoffCard
          item={item}
          approval={
            item.approvalId === undefined
              ? undefined
              : approvals.find((approval) => approval.id === item.approvalId)
          }
          onOpenSession={onOpenSession}
        />
      );
    case 'meeting':
      return (
        <Card>
          <Text variant="row">{item.title ?? 'Live meeting'}</Text>
          <Text variant="subtitle">
            {item.state === 'failed'
              ? item.action === 'join'
                ? 'Verity could not join'
                : 'Could not prepare the meeting'
              : item.state === 'pending'
                ? item.action === 'join'
                  ? 'Joining…'
                  : 'Preparing…'
                : item.action === 'join'
                  ? 'Verity joined the call'
                  : `Ready to start · ${item.mode === 'online' ? 'online' : 'in person'}`}
          </Text>
          {item.state !== 'pending' && onOpenMeeting ? (
            <Button
              label={
                item.action === 'join' && item.state === 'ready'
                  ? 'Open meeting'
                  : 'Open start screen'
              }
              size="compact"
              variant="secondary"
              onPress={() =>
                onOpenMeeting(
                  // A failed join still leaves the start screen to try by hand.
                  item.state === 'failed' && item.action === 'join'
                    ? { ...item, action: 'prepare' }
                    : item,
                )
              }
            />
          ) : null}
        </Card>
      );
    case 'error':
      return (
        <Text variant="subtitle" tone="attention">
          {item.text}
        </Text>
      );
  }
}

function QuestionCard({
  question,
  answering,
}: {
  question: AssistantQuestion;
  answering: boolean;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const answer = (labels: string[]) => {
    void answerVerity(question.id, labels).catch((error: unknown) =>
      Alert.alert('Not sent', error instanceof Error ? error.message : 'Try again'),
    );
  };
  return (
    <Card stacked>
      <CardHead
        title={question.question ?? 'Verity asks'}
        trailing={<StatusTag intent="action" label="Question" />}
      />
      <View style={styles.options}>
        {question.options.map((option) => {
          const selected = picked.includes(option.label);
          return (
            <Button
              key={option.label}
              label={option.label}
              size="small"
              variant={selected ? 'primary' : 'answer'}
              disabled={answering}
              onPress={() =>
                question.multiSelect
                  ? setPicked((current) =>
                      selected
                        ? current.filter((label) => label !== option.label)
                        : [...current, option.label],
                    )
                  : answer([option.label])
              }
            />
          );
        })}
      </View>
      {question.multiSelect ? (
        <Button
          label="Send answer"
          size="compact"
          disabled={picked.length === 0 || answering}
          onPress={() => answer(picked)}
        />
      ) : null}
      <Text variant="footnote">Or answer in your own words below.</Text>
    </Card>
  );
}

const ignoreImage = () => undefined;

/** "Today", "Yesterday" or the date, when an entry starts a new day; otherwise null. */
export function dayLabel(
  at: number,
  previous: number | undefined,
  now = Date.now(),
): string | null {
  const day = new Date(at).toDateString();
  if (previous !== undefined && new Date(previous).toDateString() === day) return null;
  const today = new Date(now);
  if (today.toDateString() === day) return 'Today';
  // Calendar arithmetic: a day around a clock change is not 24 hours long.
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (yesterday.toDateString() === day) return 'Yesterday';
  return new Date(at).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

function DayHeading({ at, previous }: { at: number; previous: number | undefined }) {
  const label = dayLabel(at, previous);
  return label === null ? null : (
    <Text variant="footnote" style={styles.day} accessibilityRole="header">
      {label}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.spacing.md },
  day: { alignSelf: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  reply: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing.sm },
  flex: { flex: 1 },
  // As the transcript's list slot: without minWidth, selectable Text in a row
  // measures as one wide line on iOS and clips at the right edge.
  replyText: { flex: 1, minWidth: 0, gap: theme.spacing.sm },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  mine: {
    alignSelf: 'flex-end',
    maxWidth: '85%',
    borderRadius: theme.radius.card,
    backgroundColor: theme.colors.surfaceAlt,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
  },
}));

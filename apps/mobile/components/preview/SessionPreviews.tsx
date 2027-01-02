import { useFocusEffect } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Platform } from 'react-native';
import type { PreviewItem, PreviewKind, SessionDevServer, VerityClient } from '@verity/mobile';
import { publicShareLive, shownPreviewView } from '@verity/mobile';

import { PreviewCard, PreviewListSheet } from './PreviewRow';
import { PreviewShareSheet } from './PreviewShareSheet';
import { PreviewViewer } from './PreviewViewer';
import { previewUrl } from './previewActions';
import { usePreviews } from './usePreviews';

const ASK_FOR_PREVIEW = 'Show me what you built as a preview.';

type Open =
  { view: 'list' } | { view: 'preview'; item: PreviewItem } | { view: 'share'; item: PreviewItem };

interface CardActions {
  open: (id: string, fallback: { name: string; kind: PreviewKind }) => void;
  share: (id: string, fallback: { name: string; kind: PreviewKind }) => void;
}
const PreviewCardContext = createContext<CardActions | null>(null);
export const PreviewCardProvider = PreviewCardContext.Provider;

/** A card for the tool call that showed a preview; null for every other call. */
export function useShownPreviewCard(
  tool: Parameters<typeof shownPreviewView>[0],
): ReactNode | null {
  const actions = useContext(PreviewCardContext);
  const shown = shownPreviewView(tool);
  if (!shown || !actions) return null;
  return (
    <PreviewCard
      preview={shown}
      onOpen={() => actions.open(shown.id, shown)}
      onShare={() => actions.share(shown.id, shown)}
    />
  );
}

/** Everything a session screen needs to show, open and hand on its previews. */
export function useSessionPreviews({
  client,
  sessionId,
  projectId,
  detected,
  enabled,
  onAskAgent,
  onAskHelp,
  onOpenSettings,
}: {
  client: VerityClient;
  sessionId: string;
  projectId: string | null | undefined;
  detected: SessionDevServer[] | undefined;
  enabled: boolean;
  onAskAgent: ((prompt: string) => void) | undefined;
  onAskHelp: ((question: string) => void) | undefined;
  onOpenSettings: () => void;
}) {
  const [open, setOpen] = useState<Open>();
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  const previews = usePreviews({
    client,
    sessionId,
    projectId,
    detected,
    enabled: (enabled && focused) || open !== undefined,
  });
  const latest = useRef(previews);
  latest.current = previews;
  const close = useCallback(() => setOpen(undefined), []);

  const openItem = useCallback((item: PreviewItem) => {
    // A browser allows a new tab only within the tap itself, so an app that already runs
    // opens at once; anything that has to start first goes through the viewer.
    if (Platform.OS === 'web' && item.source.type === 'server') {
      const { serverId } = item.source;
      const server = latest.current.state.servers.find((candidate) => candidate.id === serverId);
      if (server?.instance?.state === 'running' && server.instance.url) {
        window.open(previewUrl(server.instance.url, item.startPage), '_blank', 'noopener');
        return setOpen(undefined);
      }
    }
    setOpen({ view: 'preview', item });
  }, []);

  /** The card may be older than the list this screen has read. */
  const find = useCallback(async (id: string): Promise<PreviewItem | undefined> => {
    const known = latest.current.items.find((item) => item.key === id);
    if (known) return known;
    await latest.current.refresh();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return latest.current.items.find((item) => item.key === id);
  }, []);
  const cards = useMemo<CardActions>(() => {
    const act =
      (view: 'preview' | 'share'): CardActions['open'] =>
      (id) => {
        const known = latest.current.items.find((item) => item.key === id);
        if (known) return view === 'preview' ? openItem(known) : setOpen({ view, item: known });
        void find(id).then((item) => {
          // Removed since, for example with its server: the list says what is left.
          if (!item) setOpen({ view: 'list' });
          else if (view === 'preview') openItem(item);
          else setOpen({ view, item });
        });
      };
    return { open: act('preview'), share: act('share') };
  }, [find, openItem]);

  const show = useCallback(() => {
    void latest.current.refresh();
    const { items } = latest.current;
    if (items.length === 1) openItem(items[0]!);
    else setOpen({ view: 'list' });
  }, [openItem]);

  // Both lead to the screen underneath, which an open preview would keep covered.
  const shared = {
    client,
    sessionId,
    previews,
    onAskHelp:
      onAskHelp &&
      ((question: string) => {
        close();
        onAskHelp(question);
      }),
    onOpenSettings: () => {
      close();
      onOpenSettings();
    },
    onClose: close,
  };
  const view =
    open === undefined ? null : open.view === 'list' ? (
      <PreviewListSheet
        items={previews.items}
        onOpen={openItem}
        onShare={(item) => setOpen({ view: 'share', item })}
        onAskAgent={
          onAskAgent &&
          (() => {
            close();
            onAskAgent(ASK_FOR_PREVIEW);
          })
        }
        onClose={close}
      />
    ) : open.view === 'share' ? (
      <PreviewShareSheet item={open.item} {...shared} />
    ) : (
      <PreviewViewer item={open.item} onAskAgent={onAskAgent} {...shared} />
    );
  const now = Date.now();
  return {
    cards,
    show,
    view,
    /** Someone outside can open one of them right now. */
    shared: previews.state.links.some(
      (link) => link.sessionId === sessionId && publicShareLive(link, now),
    ),
    running: previews.state.servers.some((server) => server.instance?.state === 'running'),
  };
}

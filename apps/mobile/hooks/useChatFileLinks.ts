import { isSessionImageFilePath, type SessionFileRoot, type VerityClient } from '@verity/mobile';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';

import type { OpenLocalFile } from '../components/chat/MarkdownText';
import { openFileWith } from '../components/files/session/useFileExport';
import { resolveChatFileName, type ChatFileTarget } from '../lib/chatFileReferences';

const ORIGINAL_DOCUMENT = /\.(pdf|docx)$/i;

export function useChatFileLinks(
  client: VerityClient,
  sessionId: string,
  projectId: string | null | undefined,
  baseUrl: string,
) {
  const [files, setFiles] = useState<{ path: string | null; root: SessionFileRoot } | null>(null);
  const [image, setImage] = useState<(ChatFileTarget & { request: number }) | null>(null);
  const lastRoot = useRef<SessionFileRoot>('worktree');
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [client, sessionId, projectId],
  );

  const openFiles = useCallback((root = lastRoot.current, path: string | null = null) => {
    generation.current += 1;
    lastRoot.current = root;
    setFiles({ root, path });
  }, []);

  const openExtractedPreview = useCallback(
    async ({ path, root }: ChatFileTarget, active: () => boolean) => {
      if (root === 'worktree') return false;
      const preview = await client.getSessionFileContent(sessionId, path, root).catch(() => null);
      if (preview === null || !active()) return false;
      if (root === 'shared') {
        router.push({ pathname: '/settings/shared-knowledge', params: { file: path } });
      } else {
        openFiles(root, path);
      }
      return true;
    },
    [client, openFiles, sessionId],
  );

  const imageUnavailable = useCallback(() => {
    if (image === null || generation.current !== image.request) return;
    setImage(null);
    if (image.root === 'worktree') {
      openFiles(image.root, image.path);
      return;
    }
    const active = () => generation.current === image.request;
    void openExtractedPreview(image, active).then((opened) => {
      if (!opened && active())
        Alert.alert('Could not open image', 'The file may be missing or unavailable.');
    });
  }, [image, openExtractedPreview, openFiles]);

  const openSessionFile = useCallback<OpenLocalFile>(
    (path, root = 'worktree') => {
      const request = ++generation.current;
      setImage(null);
      const active = () => generation.current === request;
      const open = ({ path, root }: ChatFileTarget) => {
        if (isSessionImageFilePath(path)) {
          setImage({ path, root, request });
        } else if (ORIGINAL_DOCUMENT.test(path)) {
          // A document can also have extracted text. Open the original bytes.
          void openFileWith(
            {
              baseUrl,
              cacheKey: `${sessionId}:${root}`,
              downloadUrl: (file) => client.sessionFileDownloadUrl(sessionId, file, root),
              download: (file) => client.downloadSessionFile(sessionId, file, root),
              readText: (file) => client.getSessionFileContent(sessionId, file, root),
              onOpenFailure: (file, active) => openExtractedPreview({ path: file, root }, active),
            },
            path,
            active,
          );
        } else if (root === 'shared') {
          router.push({ pathname: '/settings/shared-knowledge', params: { file: path } });
        } else {
          openFiles(root, path);
        }
      };
      if (root !== 'by-name') {
        if (
          root === 'worktree' ||
          (root === 'shared' && !isSessionImageFilePath(path) && !ORIGINAL_DOCUMENT.test(path))
        ) {
          open({ path, root });
        } else {
          // Older servers can ignore the root on content and download requests.
          void client
            .listSessionFiles(sessionId, '', root)
            .then(() => {
              if (active()) open({ path, root });
            })
            .catch((error: unknown) => {
              if (active())
                Alert.alert(
                  'Could not open file',
                  error instanceof Error ? error.message : String(error),
                );
            });
        }
        return;
      }
      void resolveChatFileName({ client, sessionId, hasProject: !!projectId, name: path, active })
        .then((result) => {
          if (!active()) return;
          switch (result.kind) {
            case 'found':
              open(result.target);
              break;
            case 'ambiguous':
              Alert.alert(
                'File path required',
                `More than one file is named “${path}”. Open a link with the full path.`,
              );
              break;
            case 'missing':
              Alert.alert(
                'File not found',
                `“${path}” could not be found in this session or project.`,
              );
              break;
            case 'incomplete':
              Alert.alert(
                'File path required',
                `Verity could not confirm a unique match for “${path}”. Open a link with the full path.`,
              );
              break;
          }
        })
        .catch(() => {
          if (active())
            Alert.alert('Could not look up file', 'Try again or open a link with the full path.');
        });
    },
    [baseUrl, client, openExtractedPreview, openFiles, projectId, sessionId],
  );
  return { files, image, setFiles, setImage, openFiles, openSessionFile, imageUnavailable };
}

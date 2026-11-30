import {
  NETWORK_SHARE_MAX_FILE_BYTES,
  VerityApiError,
  type NetworkShareEntry,
  type ProjectNetworkShareFolder,
  type SessionFileContent,
  type VerityClient,
} from '@verity/mobile';
import * as Clipboard from 'expo-clipboard';
import { File as FsFile } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Platform, ScrollView, Text, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import {
  droppedFileData,
  pickSessionFiles,
  releaseDroppedFile,
  type DroppedFileDescriptor,
} from '../../../lib/attachments';
import { fileNameFromPath, isTextPreviewCandidate } from '../../../lib/fileSelection';
import { breadcrumbSegments, parentPath, renameProblem } from '../../../lib/sessionFileUi';
import { DropZone } from '../../DropZone';
import { Icon } from '../../Icon';
import { useConfirm } from '../../ui';
import { FileActionMenu } from '../FileActionMenu';
import { FileBreadcrumb } from '../FileBreadcrumb';
import { FileNameDialog } from '../FileNameDialog';
import { FileSheetHeader, HeaderIconButton, HeaderTextButton } from '../FileSheetHeader';
import { FileTextEditor } from '../FileTextEditor';
import { SelectionBar } from '../explorer/ExplorerBar';
import { ExplorerRow } from '../explorer/ExplorerRow';
import { addFileActions, fileActions, fileNameProblem } from '../explorer/fileActions';
import { FolderPicker, type PickerEntry } from '../explorer/FolderPicker';
import { SessionFilePreview } from './SessionFilePreview';
import { sessionFilesStyles as styles } from './sessionFilesStyles';
import { useFileExport } from './useFileExport';
import { networkShareLevel } from './useNetworkShareFolders';

const ROOT = { label: 'Network shares', icon: 'server' as const };
/** Files accepted from one drop, as in Code. */
const MAX_DROPPED_UPLOADS = 24;

/** Files the share changes only up to its limit; larger ones can be opened, not deleted. */
const changeable = (entry: NetworkShareEntry) =>
  entry.kind === 'folder' || entry.size <= NETWORK_SHARE_MAX_FILE_BYTES;
const message = (caught: unknown) => (caught instanceof Error ? caught.message : String(caught));
const join = (...parts: string[]) => parts.filter(Boolean).join('/');
/** One string for a place on any folder, as the export and the move picker key items. */
const keyOf = (folderId: string, path: string) => `${folderId}/${path}`;
const placeOf = (key: string) => {
  const slash = key.indexOf('/');
  return { folderId: key.slice(0, slash), path: key.slice(slash + 1) };
};

function sizeLabel(size: number): string {
  if (size < 1024) return `${String(size)} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The Network shares tab of a session's Files: the project's folders the
 * person may read, then one folder's files, with the same header, rows, menus,
 * selection and dialogs as Code and the Wiki. The person's own level decides
 * what is offered; the server checks it again on every call.
 */
export function NetworkSharesPane({
  client,
  projectId,
  baseUrl,
  folders,
  tabs,
  onClose,
  onFoldersChanged,
  onBusyChange,
}: {
  client: VerityClient;
  projectId: string;
  baseUrl: string;
  /** The folders the person may read, from {@link useNetworkShareFolders}. */
  folders: readonly ProjectNetworkShareFolder[];
  tabs: ReactNode;
  onClose: () => void;
  /** A refusal suggests the folders or levels changed; the sheet lists them again. */
  onFoldersChanged: () => void;
  /** While a change or upload runs, the sheet holds its tabs, as it does for its own. */
  onBusyChange: (busy: boolean) => void;
}) {
  const { theme } = useUnistyles();
  const [confirm, confirmSheet] = useConfirm();
  const [folderId, setFolderId] = useState<string | null>(
    folders.length === 1 ? folders[0]!.id : null,
  );
  const [path, setPath] = useState('');
  const [entries, setEntries] = useState<NetworkShareEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mutating, setMutating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<SessionFileContent | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [menuFor, setMenuFor] = useState<{ entry: NetworkShareEntry; inPreview: boolean } | null>(
    null,
  );
  const [adding, setAdding] = useState(false);
  const [naming, setNaming] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<SessionFileContent | null>(null);
  const [renaming, setRenaming] = useState<NetworkShareEntry | null>(null);
  const [moving, setMoving] = useState<readonly NetworkShareEntry[] | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const previewRequest = useRef(0);
  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  // Leaving the tab mid-change must not leave the sheet's tabs held.
  useEffect(() => () => onBusyChange(false), [onBusyChange]);
  useEffect(() => {
    onBusyChange(mutating || uploading);
    // Told on every change of the two; the callback only stores it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mutating, uploading]);

  const folder = folders.find((candidate) => candidate.id === folderId);
  const canWrite = folder !== undefined && networkShareLevel(folder) === 'read-write';

  // A folder that is no longer offered closes; the overview shows what is left.
  useEffect(() => {
    if (folderId !== null && !folder) {
      setFolderId(null);
      setPath('');
    }
  }, [folder, folderId]);

  // Leaving a folder ends selecting; a reload after a partial failure keeps
  // what is left selected, so a retry acts only on it, as in Code.
  useEffect(() => {
    setSelecting(false);
    setSelected([]);
  }, [folderId, path]);

  useEffect(() => {
    if (!folderId) {
      setEntries([]);
      setError(null);
      return;
    }
    let live = true;
    setLoading(true);
    setError(null);
    client.networkShares
      .listFolderEntries(projectId, folderId, path)
      .then(
        (listing) => {
          if (!live) return;
          setEntries(listing.entries);
          setSelected((current) =>
            current.filter((item) => listing.entries.some((entry) => entry.path === item)),
          );
        },
        (caught: unknown) => {
          if (!live) return;
          setEntries([]);
          setError(message(caught));
          if (
            caught instanceof VerityApiError &&
            (caught.status === 403 || caught.status === 404)
          ) {
            // A folder gone from inside the grant: back to its top, which still lists.
            if (path !== '') setPath('');
            onFoldersChanged();
          }
        },
      )
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
    // onFoldersChanged only asks the sheet to list again; it does not change the listing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, folderId, path, projectId, reloadKey]);

  const { openWith, chooseExport } = useFileExport({
    baseUrl,
    cacheKey: `network-shares:${projectId}`,
    downloadUrl: (key) => {
      const place = placeOf(key);
      return client.networkShares.downloadUrl(projectId, place.folderId, place.path);
    },
    download: (key) => {
      const place = placeOf(key);
      return client.networkShares.download(projectId, place.folderId, place.path);
    },
    readText: (key) => {
      const place = placeOf(key);
      return client.networkShares.readText(projectId, place.folderId, place.path);
    },
  });

  /** Runs a change and lists the folder again whether or not it went through. */
  const change = useCallback(
    async (title: string, work: () => Promise<void>) => {
      setMutating(true);
      try {
        await work();
      } catch (caught) {
        Alert.alert(title, message(caught));
      } finally {
        setMutating(false);
        reload();
      }
    },
    [reload],
  );

  const openFile = (entry: NetworkShareEntry) => {
    if (!folderId) return;
    if (entry.kind === 'folder') {
      setPath(entry.path);
      return;
    }
    const request = (previewRequest.current += 1);
    setError(null);
    setPreviewLoading(true);
    client.networkShares
      .readText(projectId, folderId, entry.path)
      .then(
        (file) => {
          if (previewRequest.current === request) setPreview({ ...file, editable: canWrite });
        },
        (caught: unknown) => {
          if (previewRequest.current !== request) return;
          // As in Code: what cannot be shown here opens in another app.
          if (caught instanceof VerityApiError && (caught.status === 413 || caught.status === 415))
            openWith(keyOf(folderId, entry.path));
          // The list itself is fine; the file alone could not be opened.
          else Alert.alert('Could not open file', message(caught));
        },
      )
      .finally(() => {
        if (previewRequest.current === request) setPreviewLoading(false);
      });
  };

  const editFile = (entry: NetworkShareEntry) => {
    if (!folderId) return;
    void change('Could not edit file', async () => {
      const file = await client.networkShares.readText(projectId, folderId, entry.path);
      setEditing({ ...file, editable: true });
    });
  };

  const startSelection = (entry: NetworkShareEntry) => {
    if (mutating || !canWrite || entry.kind !== 'file' || !changeable(entry)) return;
    setSelected([entry.path]);
    setSelecting(true);
    void Haptics.selectionAsync();
  };
  const endSelection = () => {
    setSelecting(false);
    setSelected([]);
  };
  const toggle = (entry: NetworkShareEntry) =>
    setSelected((current) =>
      current.includes(entry.path)
        ? current.filter((item) => item !== entry.path)
        : [...current, entry.path],
    );

  /** Delete asks as Code does; a share has no trash, and only empty folders go. */
  const confirmDelete = (items: readonly NetworkShareEntry[], after?: () => void) => {
    if (!folderId || mutating || items.length === 0) return;
    const folderItem = items.length === 1 && items[0]!.kind === 'folder';
    confirm({
      title: folderItem
        ? 'Delete folder?'
        : items.length === 1
          ? 'Delete file?'
          : `Delete ${items.length} files?`,
      message: `${items
        .slice(0, 5)
        .map((item) => item.name)
        .join(
          '\n',
        )}\n\n${folderItem ? 'Only an empty folder can be deleted. This permanently removes it.' : 'This permanently removes the selected files.'}`,
      confirmLabel: 'Delete',
      destructive: true,
      onConfirm: async () => {
        setMutating(true);
        try {
          for (const item of items)
            await client.networkShares.remove(projectId, folderId, {
              path: item.path,
              kind: item.kind,
            });
          after?.();
        } catch (caught) {
          Alert.alert('Could not delete', message(caught));
          throw caught;
        } finally {
          setMutating(false);
          reload();
        }
      },
    });
  };

  const upload = (files: ReadonlyArray<{ fileName: string; data: () => Promise<Blob> }>) => {
    if (!folderId || !canWrite) return Promise.resolve();
    return (async () => {
      const failures: string[] = [];
      setUploading(true);
      try {
        // Each file is its own attempt: one taken name must not drop the rest.
        for (const file of files) {
          try {
            const data = await file.data();
            if (data.size > NETWORK_SHARE_MAX_FILE_BYTES)
              throw new Error(
                `Files on network shares are limited to ${NETWORK_SHARE_MAX_FILE_BYTES / 1_000_000} MB.`,
              );
            await client.networkShares.uploadFile(projectId, folderId, {
              parent: path,
              fileName: file.fileName,
              data,
            });
          } catch (caught) {
            failures.push(`${file.fileName}: ${message(caught)}`);
          }
        }
        if (failures.length > 0)
          Alert.alert(
            failures.length === 1 ? 'Could not upload file' : 'Some files were not uploaded',
            failures.join('\n'),
          );
      } finally {
        setUploading(false);
        reload();
      }
    })();
  };

  const uploadPicked = () => {
    void (async () => {
      let picked: Awaited<ReturnType<typeof pickSessionFiles>> = [];
      try {
        picked = await pickSessionFiles();
        await upload(
          picked.map((file) => ({
            fileName: file.fileName,
            data: async () => new FsFile(file.uri),
          })),
        );
      } catch (caught) {
        Alert.alert('Could not upload file', message(caught));
      } finally {
        // The picker's cache copies, kept by nothing else.
        for (const file of picked) {
          try {
            new FsFile(file.uri).delete();
          } catch {
            // Best effort; the OS clears its cache too.
          }
        }
      }
    })();
  };

  const uploadDropped = (files: readonly DroppedFileDescriptor[]) => {
    void upload(
      files.map((file) => ({ fileName: file.fileName, data: () => droppedFileData(file.uri) })),
    ).finally(() => {
      for (const file of files) {
        try {
          releaseDroppedFile(file.uri);
        } catch {
          // Best effort; the OS also clears the app's temporary directory.
        }
      }
    });
  };

  const menuActions = (() => {
    if (!menuFor || !folderId) return [];
    const { entry, inPreview } = menuFor;
    const file = entry.kind === 'file';
    const content = inPreview ? preview : null;
    return fileActions({
      open: file && !inPreview ? () => openFile(entry) : undefined,
      select:
        file && canWrite && changeable(entry) && !inPreview
          ? () => startSelection(entry)
          : undefined,
      copy: content
        ? () =>
            void Clipboard.setStringAsync(content.content)
              .then(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success))
              .catch((caught: unknown) => Alert.alert('Could not copy', message(caught)))
        : undefined,
      export: content && Platform.OS !== 'web' ? () => chooseExport(content) : undefined,
      openWith: file ? () => openWith(keyOf(folderId, entry.path)) : undefined,
      edit:
        file && canWrite && !inPreview && isTextPreviewCandidate(entry.path)
          ? () => editFile(entry)
          : undefined,
      rename: canWrite ? () => setRenaming(entry) : undefined,
      move: canWrite ? () => setMoving([entry]) : undefined,
      delete:
        canWrite && changeable(entry)
          ? () =>
              confirmDelete([entry], () => {
                if (inPreview) setPreview(null);
              })
          : undefined,
    });
  })();

  /** The move picker's places: writable folders on the same share, then their folders. */
  const listPicker = async (key: string): Promise<PickerEntry[]> => {
    if (key === '')
      return folders
        .filter(
          (candidate) =>
            candidate.connectionId === folder?.connectionId &&
            networkShareLevel(candidate) === 'read-write',
        )
        .map((candidate) => ({ id: keyOf(candidate.id, ''), name: candidate.name, folder: true }));
    const place = placeOf(key);
    const listing = await client.networkShares.listFolderEntries(
      projectId,
      place.folderId,
      place.path,
    );
    return listing.entries.map((entry) => ({
      id: keyOf(place.folderId, entry.path),
      name: entry.name,
      folder: entry.kind === 'folder',
    }));
  };

  const header = selecting ? (
    <FileSheetHeader
      leading={
        <HeaderTextButton label="Select None" disabled={mutating} onPress={() => setSelected([])} />
      }
      title={selected.length > 0 ? `${selected.length} selected` : 'Select files'}
      trailing={
        <HeaderTextButton
          label="Done"
          emphasis="strong"
          disabled={mutating}
          accessibilityLabel="Done selecting files"
          onPress={endSelection}
        />
      }
    />
  ) : (
    <FileSheetHeader
      title="Files"
      trailing={
        <>
          <HeaderIconButton
            icon="plus"
            tint
            busy={uploading}
            disabled={mutating || !canWrite || error !== null}
            accessibilityLabel={
              !folder
                ? 'Open a folder to add files'
                : canWrite
                  ? 'New or upload files'
                  : 'This network share folder is read-only'
            }
            onPress={() => setAdding(true)}
          />
          <HeaderIconButton icon="x" accessibilityLabel="Close files" onPress={onClose} />
        </>
      }
    />
  );

  const list = (
    <ScrollView style={styles.filesList}>
      {error ? <Text style={styles.sheetError}>{error}</Text> : null}
      {!folder ? (
        folders.map((candidate) => (
          <ExplorerRow
            key={candidate.id}
            name={candidate.name}
            icon="folder"
            meta={`${candidate.connectionLabel} · ${networkShareLevel(candidate) === 'read-write' ? 'Read & write' : 'Read only'}`}
            disabled={mutating}
            onPress={() => {
              setFolderId(candidate.id);
              setPath('');
            }}
          />
        ))
      ) : loading ? (
        <View style={styles.sheetLoading}>
          <ActivityIndicator color={theme.colors.textMuted} />
        </View>
      ) : entries.length === 0 && !error ? (
        <Text style={styles.sheetEmpty}>This folder is empty.</Text>
      ) : (
        entries.map((entry) => {
          const file = entry.kind === 'file';
          return (
            <ExplorerRow
              key={entry.path}
              name={entry.name}
              icon={file ? (isTextPreviewCandidate(entry.path) ? 'file-text' : 'file') : 'folder'}
              meta={file ? sizeLabel(entry.size) : undefined}
              selecting={selecting}
              picked={selected.includes(entry.path)}
              inert={selecting && !file}
              disabled={mutating}
              onPress={() => (selecting ? toggle(entry) : openFile(entry))}
              onLongPress={
                !selecting && file && canWrite && changeable(entry)
                  ? () => startSelection(entry)
                  : undefined
              }
              // A sub-folder of a read-only folder has nothing to offer but opening.
              onMenu={file || canWrite ? () => setMenuFor({ entry, inPreview: false }) : undefined}
              onDelete={canWrite && changeable(entry) ? () => confirmDelete([entry]) : undefined}
            />
          );
        })
      )}
    </ScrollView>
  );

  return (
    <>
      {preview ? (
        <View style={styles.filesPreviewWrap}>
          <FileSheetHeader
            leading={
              <HeaderIconButton
                icon="chevron-left"
                accessibilityLabel="Back to file list"
                onPress={() => setPreview(null)}
              />
            }
            title={fileNameFromPath(preview.path)}
            subtitle={join(folder?.name ?? '', parentPath(preview.path)) || null}
            trailing={
              <>
                {canWrite ? (
                  <HeaderTextButton
                    label="Edit"
                    disabled={mutating}
                    onPress={() => setEditing(preview)}
                  />
                ) : null}
                <HeaderIconButton
                  icon="more-horizontal"
                  disabled={mutating}
                  accessibilityLabel={`More actions for ${fileNameFromPath(preview.path)}`}
                  onPress={() =>
                    setMenuFor({
                      entry: {
                        name: fileNameFromPath(preview.path),
                        kind: 'file',
                        size: preview.size,
                        path: preview.path,
                      },
                      inPreview: true,
                    })
                  }
                />
                <HeaderIconButton icon="x" accessibilityLabel="Close files" onPress={onClose} />
              </>
            }
          />
          <SessionFilePreview path={preview.path} content={preview.content} />
        </View>
      ) : (
        <>
          {header}
          {tabs}
          {folder ? (
            <FileBreadcrumb
              rootIcon={ROOT.icon}
              rootLabel={ROOT.label}
              segments={[
                { key: '', name: folder.name },
                ...breadcrumbSegments(path).map((segment) => ({
                  key: segment.path,
                  name: segment.name,
                })),
              ]}
              disabled={mutating || selecting}
              onNavigate={(index) => {
                if (index < 0) {
                  setFolderId(null);
                  setPath('');
                } else setPath(index === 0 ? '' : breadcrumbSegments(path)[index - 1]!.path);
              }}
            />
          ) : null}
          {previewLoading ? (
            <View style={styles.sheetLoading}>
              <ActivityIndicator color={theme.colors.textMuted} />
            </View>
          ) : folder ? (
            <DropZone
              style={styles.filesDropZone}
              enabled={canWrite && !uploading}
              maxFiles={MAX_DROPPED_UPLOADS}
              maxFileBytes={NETWORK_SHARE_MAX_FILE_BYTES}
              maxTotalBytes={MAX_DROPPED_UPLOADS * NETWORK_SHARE_MAX_FILE_BYTES}
              onFiles={uploadDropped}
              onRejected={(errors) => {
                if (errors.length > 0) Alert.alert('Could not upload', errors.join('\n'));
              }}
              onActiveChange={setDropActive}
            >
              {list}
              {dropActive ? (
                <View pointerEvents="none" style={styles.filesDropHint}>
                  <Icon name="download" size={18} color={theme.colors.action} />
                  <Text style={styles.filesDropHintText}>
                    Drop to upload to {join(folder.name, path)}
                  </Text>
                </View>
              ) : null}
            </DropZone>
          ) : (
            list
          )}
          {selecting ? (
            <SelectionBar
              count={selected.length}
              disabled={mutating}
              onMove={() => setMoving(entries.filter((entry) => selected.includes(entry.path)))}
              onDelete={() =>
                confirmDelete(
                  entries.filter((entry) => selected.includes(entry.path)),
                  endSelection,
                )
              }
            />
          ) : null}
        </>
      )}
      {confirmSheet}
      {menuFor ? (
        <FileActionMenu
          title={menuFor.entry.name}
          actions={menuActions}
          onDismiss={() => setMenuFor(null)}
        />
      ) : null}
      {adding ? (
        <FileActionMenu
          title="Add files"
          onDismiss={() => setAdding(false)}
          actions={addFileActions({
            create: () => setCreating(true),
            folder: () => setNaming(true),
            upload: uploadPicked,
          })}
        />
      ) : null}
      {naming && folderId ? (
        <FileNameDialog
          title="New folder"
          initialName="New folder"
          allowUnchanged
          confirmLabel="Create"
          validate={(name) =>
            fileNameProblem(
              name,
              entries.map((entry) => entry.name),
            )
          }
          onCancel={() => setNaming(false)}
          onSubmit={async (name) => {
            await client.networkShares.createFolder(projectId, folderId, join(path, name));
            setNaming(false);
            reload();
          }}
        />
      ) : null}
      {creating ? (
        <FileNameDialog
          title="New Markdown file"
          initialName="note.md"
          allowUnchanged
          confirmLabel="Create"
          validate={(name) =>
            renameProblem(
              name,
              '',
              entries.map((entry) => entry.name),
            ) ?? (!/\.md$/i.test(name) ? 'Use a .md extension.' : null)
          }
          onCancel={() => setCreating(false)}
          onSubmit={async (name) => {
            setCreating(false);
            setEditing({ path: join(path, name), content: '', size: 0, editable: true });
          }}
        />
      ) : null}
      {editing && folderId ? (
        <FileTextEditor
          file={editing}
          onCancel={() => setEditing(null)}
          onRead={async (filePath) => ({
            ...(await client.networkShares.readText(projectId, folderId, filePath)),
            editable: true,
          })}
          onSave={async (filePath, content, version) => ({
            ...(await client.networkShares.saveText(
              projectId,
              folderId,
              filePath,
              content,
              version,
            )),
            editable: true,
          })}
          onSaved={(file) => {
            setEditing(null);
            setPreview(file);
            setPath(parentPath(file.path));
            reload();
          }}
        />
      ) : null}
      {renaming && folderId ? (
        <FileNameDialog
          title="Rename"
          subtitle={parentPath(renaming.path) ? `in /${parentPath(renaming.path)}` : undefined}
          initialName={renaming.name}
          confirmLabel="Rename"
          validate={(name) =>
            renameProblem(
              name,
              renaming.name,
              entries.filter((entry) => entry.path !== renaming.path).map((entry) => entry.name),
            )
          }
          onSubmit={async (name) => {
            await client.networkShares.rename(projectId, folderId, {
              path: renaming.path,
              kind: renaming.kind,
              newName: name,
            });
            setRenaming(null);
            if (preview?.path === renaming.path) setPreview(null);
            reload();
          }}
          onCancel={() => setRenaming(null)}
        />
      ) : null}
      {moving && folder ? (
        <FolderPicker
          title={moving.length === 1 ? 'Move 1 item' : `Move ${moving.length} items`}
          root={{ id: '', label: ROOT.label, icon: ROOT.icon }}
          start={[
            { id: keyOf(folder.id, ''), name: folder.name, folder: true },
            ...breadcrumbSegments(path).map((segment) => ({
              id: keyOf(folder.id, segment.path),
              name: segment.name,
              folder: true,
            })),
          ]}
          current={keyOf(folder.id, path)}
          list={listPicker}
          excluded={(id) =>
            moving.some((item) => {
              const own = keyOf(folder.id, item.path);
              return id === own || id.startsWith(`${own}/`);
            })
          }
          createFolder={async (parent, name) => {
            if (parent === '') throw new Error('Open a folder first.');
            const place = placeOf(parent);
            const created = join(place.path, name);
            await client.networkShares.createFolder(projectId, place.folderId, created);
            return { id: keyOf(place.folderId, created), name, folder: true };
          }}
          onPick={async (destination) => {
            if (destination === '') throw new Error('Choose a folder.');
            const place = placeOf(destination);
            // One move per item: what moved before a failure stays moved, and a
            // retry moves only what is left.
            try {
              for (const item of moving) {
                await client.networkShares.move(projectId, folder.id, {
                  path: item.path,
                  kind: item.kind,
                  toPath: join(place.path, item.name),
                  ...(place.folderId === folder.id ? {} : { toFolderId: place.folderId }),
                });
                setMoving((current) => current?.filter((left) => left !== item) ?? null);
              }
              setMoving(null);
              setPreview(null);
            } finally {
              endSelection();
              reload();
            }
          }}
          onCancel={() => setMoving(null)}
        />
      ) : null}
    </>
  );
}

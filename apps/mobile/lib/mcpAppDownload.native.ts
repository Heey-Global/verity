import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { createMcpAppDownloadHandler } from './mcpAppDownload.shared';
import { loadSharingModule } from './sessionFileUi';

export const downloadMcpAppFiles = createMcpAppDownloadHandler(async (files) => {
  const sharing = await loadSharingModule();
  if (sharing === undefined || !(await sharing.isAvailableAsync()))
    return { isError: true, content: [{ type: 'text', text: 'Saving files is not available.' }] };
  // One folder per request, so files of the same name from two downloads do not collide.
  const directory = new Directory(Paths.cache, 'mcp-app-downloads', randomUUID());
  directory.create({ intermediates: true, idempotent: true });
  // The share sheet is the confirmation: the person picks where the file goes or cancels.
  for (const file of files) {
    const target = new File(directory, file.name);
    target.write(file.bytes);
    await sharing.shareAsync(target.uri, { mimeType: file.mimeType, dialogTitle: file.name });
  }
  return {};
});

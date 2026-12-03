import { createMcpAppDownloadHandler } from './mcpAppDownload.shared';

export const downloadMcpAppFiles = createMcpAppDownloadHandler((files) => {
  // The browser saves without asking, so the host asks: the app, not the person,
  // starts the request and picks the names.
  const names = files.map((file) => file.name).join(', ');
  if (!window.confirm(`Download ${names}?`))
    return { isError: true, content: [{ type: 'text', text: 'Download cancelled.' }] };
  for (const file of files) {
    const url = URL.createObjectURL(
      // Never the app's type: a browser that ignores `download` would open an HTML
      // or SVG file as a page of Verity's own origin.
      new Blob([file.bytes as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }),
    );
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = file.name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  return {};
});

import type { VerityClient } from '@verity/mobile';

export type PreviewContent = { type: 'page'; previewId: string } | { type: 'app'; url: string };

export interface PreviewFrameProps {
  content: PreviewContent;
  name: string;
  client: VerityClient;
  sessionId: string;
  onFailed: (reason?: string) => void;
}

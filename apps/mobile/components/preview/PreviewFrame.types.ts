import type { VerityClient } from '@verity/mobile';

export type PreviewContent =
  | { type: 'page'; previewId: string }
  /** `privateAddress`: the address carries the PIN and must not be repeated anywhere. */
  | { type: 'app'; url: string; privateAddress?: boolean };

export interface PreviewFrameProps {
  content: PreviewContent;
  name: string;
  client: VerityClient;
  sessionId: string;
  onFailed: (reason?: string) => void;
}

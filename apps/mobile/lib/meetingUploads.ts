import {
  meetingTranscriptionReadiness,
  type MeetingTranscriptionReadiness,
  type MeetingTranscriptUpload,
  type Message,
  type VerityClient,
  VerityApiError,
} from '@verity/mobile';

// Upload readiness moved into @verity/mobile so it shares one definition of "is
// a backend configured" with the Settings pill — the two disagreed, and a screen
// that reports the backend ready while the upload flow sends the operator back
// to Settings to configure it is the same lie told twice. Re-exported here
// because this module remains the app's door to the meeting-upload helpers.
export { meetingTranscriptionReadiness } from '@verity/mobile';

/** Readiness before an upload; a member's carries no backend mode. */
export type MeetingUploadReadiness = MeetingTranscriptionReadiness | { state: 'ready' };

/**
 * Whether meeting audio may be uploaded now. The transcription backend is an
 * instance setting only administrators may read or choose, so a member's upload
 * goes ahead and the server reports a missing backend when it transcribes,
 * instead of every member upload stopping at a check they are refused. While the
 * role is still unknown the check runs, and a refusal marks a member.
 */
export async function meetingUploadReadiness(
  client: Pick<VerityClient, 'getMeetingTranscriptionBackendStatus'>,
  administrator: boolean | undefined,
): Promise<MeetingUploadReadiness> {
  if (administrator === false) return { state: 'ready' };
  try {
    return meetingTranscriptionReadiness(await client.getMeetingTranscriptionBackendStatus());
  } catch (error) {
    // The role was not known yet and the server refused the check: this is a member.
    if (administrator === undefined && error instanceof VerityApiError && error.status === 403)
      return { state: 'ready' };
    throw error;
  }
}

/** Decide whether a first-use choice can continue an already staged upload
 * immediately or still needs the external service fields from Settings. */
export function pendingUploadActionAfterBackendChoice(
  mode: 'local' | 'external',
  externalConfigured: boolean,
): 'resume' | 'configure-external' {
  return mode === 'external' && !externalConfigured ? 'configure-external' : 'resume';
}

export function meetingAudioRequestText(fileName: string): string {
  return `Please transcribe meeting audio:\n${fileName}`;
}

/** Match only the canonical notice for this upload, never an older upload that
 * happened to use the same filename. */
export function isMeetingRequestConfirmed(
  messages: readonly Message[],
  requestId: string,
): boolean {
  return messages.some((message) => message.kind === 'user-text' && message.localId === requestId);
}

/** Keep the local progress row only until its canonical request notice arrives. */
export function shouldShowLocalMeetingUpload(
  messages: readonly Message[],
  requestId: string,
): boolean {
  return !isMeetingRequestConfirmed(messages, requestId);
}

export interface PendingMeetingUpload {
  upload: MeetingTranscriptUpload;
  followUpPrompt?: string;
  transcriptUploaded?: boolean;
}

const pendingMeetingUploads = new Map<string, PendingMeetingUpload>();

function setPendingMeetingUpload(sessionId: string, pending: PendingMeetingUpload): void {
  pendingMeetingUploads.set(sessionId, pending);
}

export function claimPendingMeetingUpload(sessionId: string): PendingMeetingUpload | undefined {
  const pending = pendingMeetingUploads.get(sessionId);
  pendingMeetingUploads.delete(sessionId);
  return pending;
}

export function restorePendingMeetingUpload(
  sessionId: string,
  pending: PendingMeetingUpload,
): void {
  pendingMeetingUploads.set(sessionId, pending);
}

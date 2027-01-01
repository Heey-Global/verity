import type { MeetingCaptureHealth } from './liveMeetingSTT';

/** What the meeting screen warns about while the recorder runs, or null when all is well. */
export function captureProblem(
  health: MeetingCaptureHealth | undefined,
): { title: string; message: string } | null {
  if (health?.microphone === 'stalled')
    return {
      title: 'Microphone interrupted',
      message: 'Audio is not arriving; this period may be missing from the transcript.',
    };
  if (health?.transcription === 'recovering')
    return {
      title: 'Speech recognition interrupted',
      message: 'It is restarting. Recording continues and the text follows.',
    };
  return null;
}

import { captureProblem } from './liveMeetingCaptureProblem';
import type { MeetingCaptureHealth } from './liveMeetingSTT';

const health: MeetingCaptureHealth = {
  kind: 'health',
  microphone: 'running',
  transcription: 'listening',
  persistence: 'saved',
  audioSeconds: 60,
  lastAudioAt: 1,
  lastTranscriptAt: 1,
};

it('warns while the microphone or speech recognition is out, and only then', () => {
  expect(captureProblem(undefined)).toBeNull();
  expect(captureProblem(health)).toBeNull();
  expect(captureProblem({ ...health, microphone: 'paused', transcription: 'paused' })).toBeNull();
  expect(captureProblem({ ...health, transcription: 'recovering' })?.title).toBe(
    'Speech recognition interrupted',
  );
  // Without audio there is nothing to recognize: the microphone is the problem to name.
  expect(
    captureProblem({ ...health, microphone: 'stalled', transcription: 'recovering' })?.title,
  ).toBe('Microphone interrupted');
});

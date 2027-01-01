# Recording in-person meetings on iPhone and iPad

The native recorder (`apps/mobile/native/VerityLiveSTT.swift`) treats the microphone and speech
recognition as two parts that can fail separately. Neither ends the meeting on its own.

## Microphone

- **Calls and other apps** pause the recording. It resumes by itself when iOS announces that the
  interruption is over, or when Verity is opened afterwards. A pause chosen by the user is never
  resumed automatically.
- **Changed or disconnected inputs**, such as a headset, restart the microphone on the current
  input. The meeting continues.
- **No audio for 15 seconds** also restarts the microphone, because some changes are not announced.
- A restart only counts once audio arrives again. If that does not happen within about 50 seconds,
  the recording is paused, not ended, and a notification asks to open Verity and tap Resume.

## Speech recognition

`LiveMeetingAudioRelay` keeps up to two minutes of audio that is not in the transcript yet. A slow
recognizer catches up. One that fails, ends or stops accepting audio is replaced while recording
continues, and the new one reads the kept audio again. Apple Speech loses no words this way; the
FluidAudio engines can lose about two seconds. Restarts are tried for about five minutes before the
recording ends with a notification.

Audio older than two minutes, or audio that three recognizers in a row failed on, is given up so
that the recording can continue. The meeting lists such a part, and the optional audio safety buffer
keeps it for recovery after the meeting.

The meeting screen shows a warning while either part is out, and the Lock Screen shows that the
recording needs attention. Every interruption stays listed with its time in the meeting.

## Ending during preparation

Ending a meeting while the language model is still loading cancels the preparation. The meeting then
says that nothing was recorded.

## Checks

`scripts/live-meeting-relay/Probe.swift` runs the relay without a microphone; the mobile native
verification compiles and runs it. Calls, headsets and a locked screen need a test on a device.

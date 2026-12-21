# Voice input

Mercury turns speech into editable text in the composer. It does not speak
aloud. When you dictate at the terminal, the audio stays on that computer.
For [phone dictation](PHONE.md#dictate-from-your-phone), the phone sends
the recording to your selected computer, which transcribes it locally.
The words are not sent to the chat until you send the draft.

## Turn voice on or off

- `/voice on` prepares Whisper and turns dictation on. The first use downloads
  the default English speech model, `base.en-q5_1` (60 MB, MIT), into
  `<config-home>/models/whisper`. Mercury checks the file's byte count and
  SHA-256 digest before installing it, and reuses the verified file on later
  runs.
- `/voice off` turns dictation off. The setting survives a restart; voice input
  is off by default.
- While voice input is on, bare `/voice` (or `/voice capture`) starts or stops
  a take. While off, bare `/voice` reports that voice input is off and points to
  `/voice on`.

## Dictate

Hold space for 1 s to speak, release it to stop, or press `esc` to cancel.
The transcript lands at the end of the draft, separated from existing words by
one space. A single space press types normally; a shorter hold types the spaces
it held back. With voice off, space is a space.

A terminal reports a hold through key repeat. Keep other keys still while
holding space. If key repeat is off, use `/voice` to start and stop without
holding a key. The footer shows `recording` during a take and `transcribing…`
while the take is decoded. A take stops automatically after five minutes.

## Whisper and speech models

Mercury runs Whisper with its own speech engine, on this computer; nothing is
installed or built for it. The speech model downloads separately on first use.
An engine that cannot run is reported with its reason; voice does not switch
to a remote service. A failed model download does not enable voice and removes
the partial file; retry `/voice on` after resolving the reported error.

`/voice model` lists the four speech models and marks the one in use:
`base.en-q5_1` (the default), `tiny.en-q5_1` and `small.en-q5_1` for English,
and the multilingual `base-q5_1` for speech in any language. `/voice model
<name>` picks one and keeps it; with voice on, it downloads the model if needed
and names its size. `MERCURY_WHISPER_MODEL` names a catalogue model or a ggml
file already on disk, and wins while it is set.

## Transcribing a file

Ask Mercury to read a local audio or video file, for example “Transcribe
this recording.wav”. Read returns the duration and the speech model, then numbered
segments with start times such as `[00:01:23] words`. Use `offset`, `limit` or
`ranges` to read part of a long transcript. Transcripts are cached by file content
and model alongside other extracted text; reading the same file again reuses them.

Supported formats are WAV, MP3, M4A, AAC, FLAC, Ogg, Opus, WebM, MP4, MOV and MKV.
A 16 kHz mono 16-bit PCM WAV needs no decoder; other files need `ffmpeg` on PATH
(macOS: `brew install ffmpeg`; Debian/Ubuntu: `apt install ffmpeg`;
Windows: `winget install ffmpeg`). Long recordings are transcribed in 30-second
windows. Audio stays on-device. Read uses the same model as `/voice`; if it is
not prepared, the first Read downloads it and names the download in the first
line. Reading a file does not turn microphone dictation on.

## Microphone and privacy

Capture uses Mercury's native voice driver. On macOS the terminal needs
microphone permission in System Settings → Privacy & Security → Microphone.
Windows controls it in Settings → Privacy & security → Microphone.

Audio stays in memory during capture and decoding and is never written to disk.
Cancelling drops the take. `/health` lists the capture backend, the speech
model and the microphone permission status.

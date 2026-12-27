# Voice: speak your prompt

<!-- answers: how to dictate a prompt with your voice, turn voice on or off, choose the language or a better speech model, get the text of an audio or video file, and what happens to the recording. -->

Mercury can write down what you say. The words go into the composer, and you can edit them before you send them. The answer is text, not sound.

Your voice stays on your computer. The speech model runs there also.

## Turn voice on

1. Type `/voice on`. The first time, Mercury downloads the speech model, 60 MB.
2. Hold the space bar for one second. Then say your prompt. The status row shows `recording`.
3. Then stop the key press. Mercury writes the words into the composer.
4. Read the words. Then press `↵`.

To cancel, press `esc` before you stop. A short press of the space bar still writes a space. After five minutes, Mercury stops the microphone itself.

If your keyboard does not repeat a key when you hold it, type `/voice` to start and `/voice` again to stop.

`/voice off` turns voice off. Voice is off until you turn it on.

## Select the language or a better speech model

`/voice model` shows the speech models. `/voice model small.en-q5_1` selects one and downloads it if necessary.

| Model | Language | Size | Use |
| --- | --- | --- | --- |
| `base.en-q5_1` | English | 60 MB | This is the default. |
| `tiny.en-q5_1` | English | 32 MB | It is faster, with more errors. |
| `small.en-q5_1` | English | 190 MB | It makes the smallest number of errors. |
| `base-q5_1` | each language | 60 MB | Use it for all languages other than English. |

## Get the text of a recording

Ask in the chat, for example `Write down what they say in meeting.wav`. Mercury reads the file with the same speech model. The answer has the time of each part.

A WAV file (mono, 16 kHz) needs no other program. For MP3, M4A, MP4 and other formats, install `ffmpeg`.

## The microphone does not work

- **macOS:** open `System Settings`, then `Privacy & Security`, then `Microphone`. Allow your terminal application. Then start the terminal again.
- **Windows:** open `Settings`, then `Privacy & security`, then `Microphone`. Allow access for desktop applications.
- **Linux:** Mercury uses the sound library ALSA. If the message says `voice needs the package libasound2t64`, install that package on Ubuntu 24.04 or later and on Debian 13 or later. On an earlier Ubuntu or Debian system, install `libasound2`. On a Fedora system, install `alsa-lib`.
- Over SSH, Mercury runs on the other machine and cannot use your microphone.

`mercury health` has the row `Voice input`. It shows if the driver and the speech model are there.

To use the microphone of a phone, see [Phone](PHONE.md).

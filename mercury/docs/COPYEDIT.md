# Copyedit

<!-- answers: how to make text sound natural and less like AI, how to turn /copyedit on and off, which engine to pick and how large it is, how to use my own voice, what a rewrite never changes, where the files are. -->

Copyedit rewrites prose with a second model that runs on your own computer. Use it for the text of a page, a message or a README. Your text stays on the computer. Copyedit needs no account.

## Turn Copyedit on

1. Type `/copyedit`. A window shows five engines. The row with `best fit` is the right engine for your computer.
2. Select an engine. Press `Enter`. If the engine is not on the disk, the window shows its size and its folder. Press `Enter` again to download it.
3. Ask for text as usual, for example `Write the text of the pricing page` or `Make the second paragraph sound more natural`.

The model of your chat writes the text. Then it sends each paragraph through Copyedit and uses the new version. Copyedit does not change your files itself. The model of the chat does that with its usual tools, and Mercury asks you as usual.

Copyedit is on for this chat only. In a new chat, type `/copyedit` and press `Enter` again. The window opens on the engine that you used before.

## Turn Copyedit off

Type `/copyedit off`, or select the row `Off` in the window. The engine stops and releases its memory.

## Commands

| Command | Result |
| --- | --- |
| `/copyedit` | Opens the window |
| `/copyedit status` | Shows whether Copyedit is on, and with which engine |
| `/copyedit use humanizer-q4-k-m` | Turns Copyedit on with this engine. The file must be on the disk. |
| `/copyedit voice <file>` | Uses [your own voice](#use-your-own-voice) |
| `/copyedit voice off` | Removes the voice |
| `/copyedit off` | Turns Copyedit off |

## Choose an engine

The five engines are five sizes of one model, `jialinyyzz/humanizer` from Hugging Face. The model is made for English and Chinese text. A larger file is nearer to the original model and needs more memory.

| Engine | Name for `/copyedit use` | File | Memory on a graphics card | Memory on the processor |
| --- | --- | --- | --- | --- |
| `Q8_0` | `humanizer-q8-0` | 13 GB | 12.4 GiB | 14.3 GiB |
| `Q6_K` | `humanizer-q6-k` | 10 GB | 10.0 GiB | 11.9 GiB |
| `Q4_K_M` | `humanizer-q4-k-m` | 7.6 GB | 7.7 GiB | 9.6 GiB |
| `Q3-QAT` | `humanizer-q3-qat` | 5.6 GB | 5.8 GiB | 7.7 GiB |
| `IQ2_XS-QAT` | `humanizer-iq2-xs-qat` | 3.9 GB | 4.3 GiB | 6.2 GiB |

On a graphics card with 6 GB, `best fit` is `IQ2_XS-QAT`. With 8 GB it is `Q3-QAT`, with 12 GB `Q6_K`, and with 16 GB or more `Q8_0`.

If an engine is larger than the graphics card, its row shows `GPU + CPU` or `CPU   slow`. It works, but each rewrite takes longer. Without a graphics card, one paragraph can take many minutes.

Copyedit uses llama.cpp. If the computer does not have it, type `/model`. Press `Enter` on the row `install llama.cpp`. Read [Local models](LOCAL-SETUP.md#start-a-local-model).

## What a rewrite never changes

Mercury compares each rewrite with the original text. The new text must keep:

- each name, number and link
- each piece of code, command and file name
- approximately the same number of words

It must not add a word like `great` or `powerful`, and it must not say `we` where the original does not. If the new text does not pass, the engine tries again, up to four times. If all four fail, the text stays as it was, and the model tells you the reason.

Copyedit rewrites only paragraphs. Lists, tables, headings and code blocks stay as the model wrote them.

Mercury does not compare what the text means. Read the new text before you publish it.

## Use your own voice

A voice is a file with examples of your own prose. The engine then writes like you. Each example is a pair: a plain paragraph, and the same paragraph in your words.

```json
{ "pairs": [{ "bland": "Users are able to configure the settings.", "words": "Change the settings to suit you." }] }
```

Save the file, for example as `~/voice.json`. Then type `/copyedit voice ~/voice.json`. Mercury also uses this voice in later chats. `/copyedit voice` shows the file in use. `/copyedit voice off` removes it.

## Find and delete the files

The engines are in `~/mercury-model-bank`, in the folder with `humanizer` in its name. To remove them, turn Copyedit off. Then delete that folder.

If you press `esc` while Mercury downloads an engine, Mercury keeps the part that it has. The next download continues from there.

You can also put a file in that folder yourself. Keep its original name, for example `humanizer-12b-Q3-QAT.gguf`. Its row then shows `in the Bank`. Press `Enter` on the row. Mercury compares the file with its checksum and downloads nothing.

The engine starts with the first rewrite, so that rewrite takes longer. After ten minutes without use, the engine stops and releases its memory. The next rewrite starts it again.

## When it does not work

| Message | What to do |
| --- | --- |
| `Humanizer · Q3-QAT is not downloaded` | Type `/copyedit`. Press `Enter` on the row of the engine. |
| `Copyedit runs its local engines on llama.cpp and none is installed` | Type `/model`. Press `Enter` on the row `install llama.cpp`. |
| `needs build 11335 or newer` | Update your llama.cpp, or install the one of Mercury in `/model`. |
| `none of its 4 tries passed every check` | Write the paragraph in a different form, or use a larger engine. The text stays as it was. |
| `Copyedit's voice cannot be used` | Correct the file of the voice, or type `/copyedit voice off`. |
| `The voice's 14 examples take 7490 of the engine's 4096 tokens` | Remove examples from the file. The message shows how many tokens to cut. |
| `is not the one Copyedit expects` | Move the file that the message names. Then select the engine again to download it. |

If the window says `No GPU on this machine can hold an engine`, it also names the extension `paraphrase`. That extension sends your text over the internet to Scribbr. Do not use it for text that must stay on your computer.

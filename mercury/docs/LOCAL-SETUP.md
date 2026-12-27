# Local models

<!-- answers: use Mercury without an account or offline, which model fits my computer, how to use Ollama, LM Studio, vLLM or llama.cpp, stop a local model, change its context window, find and delete its files. -->

A local model runs on your own computer. It needs no account and no key. After Mercury downloads it, it needs no internet. Mercury sends your prompts only to the model server on that computer, at `127.0.0.1`.

## Start a local model

1. Start `mercury`. If you have no account, press `s` when it asks you to sign in.
2. Open a new chat. Type `/model`. Go to the group `LOCAL MODELS`. The first time, it is the last group. Press `pgdn` to go there.
3. Select a model from the [table below](#which-model-fits-my-computer). If you do not see it, press `Enter` on the row `↓ 2 more`.
4. Press `Enter`.

Mercury downloads llama.cpp, the program that runs the model (24 MB, or 678 MB for an NVIDIA card). Then it downloads the model, starts it and moves the chat to it. The chat shows who answers, for example `Mercury's engine serves qwen3.5-2b`. The model also becomes the default for new chats.

You can close `/model` while Mercury downloads. Mercury continues. If you send your first prompt before the model starts, Mercury keeps it. When the model starts, it gets the prompt.

```
▾ LOCAL MODELS   no local server   /localsetup sets one up
  Qwen3.5 4B            local/qwen3.5-4b             ↓ 2.7 GB      128k ctx   6.8 GiB
❯ ↓ 2 more   ↵ unfolds the rest
```

| On the row | What it tells you |
| --- | --- |
| `↓ 2.7 GB` | Size of the file to download |
| `pulling 4%`, `starting` | Mercury downloads or starts the model now |
| `on disk` | Downloaded, but not started |
| `serving` | In memory. `current` is the model of this chat. |
| `128k ctx` | Size of the context window |
| `6.8 GiB` | Memory that the model needs with this window |
| `GPU + CPU` | Larger than the graphics card. A part of the model runs on the processor. Answers take longer. |
| `CPU   slow` | Runs only on the processor. Answers take a long time. |
| `does not fit` | Needs more memory than this computer has |
| `↓ 2 more` | More models. Press `Enter` on this row. |

For a different model, use [`/localsetup`](#run-any-gguf-model). If you have a model server, read [Use Ollama](#use-ollama) or [Use LM Studio, vLLM or llama.cpp](#use-lm-studio-vllm-or-llamacpp).

## Which model fits my computer

`/model` puts the right model for your computer first. This table shows the same choice. The context window is the one that the model starts with.

| Your computer | Model | Download | Context window |
| --- | --- | --- | --- |
| Mac, 8 GB of memory | `Qwen3.5 2B` | 1.3 GB | 128k |
| Mac, 16 GB | `Qwen3.5 4B` | 2.7 GB | 128k |
| Mac, 24 GB | `Qwen3.5 4B` | 2.7 GB | 256k |
| Mac, 32 GB | `Qwen3.8 27B` | 16.6 GB | 64k |
| Mac, 36 GB | `Qwen3.8 27B` | 16.6 GB | 128k |
| Mac, 48 GB or more | `Qwen3.8 27B` | 16.6 GB | 256k |
| Graphics card, 4 GB | `Qwen3.5 2B` | 1.3 GB | 128k |
| Graphics card, 6 GB or 8 GB | `Qwen3.5 4B` | 2.7 GB | 64k |
| Graphics card, 12 GB | `Qwen3.5 4B` | 2.7 GB | 128k |
| Graphics card, 16 GB | `Qwen3.5 4B` | 2.7 GB | 256k |
| Graphics card, 24 GB | `Qwen3.8 27B` | 16.6 GB | 128k |
| Graphics card, 32 GB | `Qwen3.8 27B` | 16.6 GB | 256k |
| No graphics card, 4 GB or 8 GB of memory | `Qwen3.5 2B` | 1.3 GB | 32k |
| No graphics card, 16 GB or more | `Qwen3.5 4B` | 2.7 GB | 32k |

A local model works without a graphics card, but each answer takes a long time. The first answer of a chat can take several minutes. A small model makes more errors in long tasks than a large one.

## Use Ollama

If Ollama runs, its models are already in `/model`, in the group `LOCAL MODELS`. Select one. Press `Enter`. You can also type the name, for example `/model local/qwen3.5:4b`.

If Ollama does not run, or is not installed:

1. Type `/localsetup`. Go to the row `OLLAMA`. Press `Enter`.
2. Each step shows its command before it runs. `Enter` runs the step. `s` skips it. `esc` stops.
3. The steps install Ollama, start its server, and list the models with their size. Choose one. Mercury downloads it, sets its context window and selects it.

If another model server already runs, step 1 finds that server and shows its model. To go on with Ollama, press `s` at step 1.

Ollama continues to run after you close Mercury. To remove a model from memory, type `ollama stop <model>` in a terminal.

## Use LM Studio, vLLM or llama.cpp

Start the server. Mercury finds a server on this computer automatically if it uses its usual port:

| Server | Port |
| --- | --- |
| Ollama | `11434` |
| `LM Studio` | `1234` |
| vLLM | `8000` |
| llama.cpp (`llama-server`) | `8080` |

Its models are in `/model`, in the group `LOCAL MODELS`.

If the server uses a different port or runs on a different computer:

1. Type `/localsetup`. Go to the row `A SERVER ALREADY RUNNING`. Press `Enter`.
2. Write the address, for example `http://192.168.1.20:8080`. Press `Enter`.

Mercury asks the server for its models and keeps the address: `llama.cpp at http://192.168.1.20:8080   1 model   remembered`. If the server does not answer later, its row shows `not answering — ↵ forgets it`.

In a script, put the address in a variable: `MERCURY_LOCAL_BASE_URL=http://192.168.1.20:8080 mercury run --model local/<model> "Check the tests"`. If the server needs a key, put the key in `MERCURY_LOCAL_API_KEY`. Mercury does not save this key.

## Run any GGUF model

GGUF is the file format of llama.cpp. `/localsetup` runs a GGUF file from Hugging Face or from your disk.

1. Type `/localsetup`.
2. To search Hugging Face, type a part of the name, or the name of a repository, for example `unsloth/Qwen3.5-4B-GGUF`. Mercury lists its files with their size.
3. Select a file that shows `fits`. Press `Enter`. `Q4_K_M` is the usual choice. A higher number after `Q` means a larger file that is nearer to the original model. If the row adds `with little room for a conversation`, choose a smaller file.

| Group | Content |
| --- | --- |
| `RUNNING HERE` | Models that a server on this computer holds now. `Enter` selects one, or stops a server that Mercury started. |
| `BANK` | GGUF files in the folder `~/mercury-model-bank`. A file that you copy there is also in this list. `Another folder` changes the folder. |
| `HUGGING FACE` | Models that this computer can run, and the results of your search |
| `OLLAMA` | Models of Ollama |
| `A SERVER ALREADY RUNNING` | Servers that you gave the address of |

The line `THIS MACHINE` (on a Mac `THIS MAC`, on Windows `THIS PC`) shows the memory that a model can use.

After `Enter`, one screen shows five lines. Mercury stops only at a line that has a question:

- `the model`: If the model can read pictures, Mercury asks `does it need to see pictures?`. Then it shows the size and the folder. `Enter` downloads the file. Mercury compares the file with the checksum that Hugging Face gives.
- `the engine`: This line shows the llama.cpp that runs the model. If there is none, `fetch llama.cpp` downloads it (24 MB, or 678 MB for an NVIDIA card). To use your own, select `use a llama-server I name`.
- `the window`: Choose a context window. Each choice shows the memory that it takes. `Enter` keeps the one on the screen.
- `start it`: The model loads. A large file can take a few minutes.
- `pick it`: The chat moves to the model `local/<file name without .gguf>`.

If you press `esc` while Mercury downloads a file, Mercury keeps the part that it has. Select the file again to continue: `1.3 GB to pull   16.1 MB of it is here`.

`/localsetup` runs one model at a time. For a second model it asks first: `stop it and start this one`.

## Stop a local model

| Model | How to stop it |
| --- | --- |
| A model that you started in `/model` | Type `/model`. Select its row. Press `s`. If this chat uses the model, press `s` again. |
| A model that you started in `/localsetup` | Type `/localsetup`. Select its row in `RUNNING HERE`. Press `Enter`. Select `stop it`. |
| Ollama | Type `ollama stop <model>` in a terminal. |
| vLLM, `LM Studio`, your own llama.cpp | Stop it where you started it. Mercury never stops a server that it did not start. |

A model that you started continues to run after you close Mercury. A model from `/localsetup` releases its memory after 15 minutes without use. The next prompt loads it again.

## Change the context window

The context window is all the text that the model can use at one time. A larger window needs more memory.

- A model that you started in `/model`: select its row. Press `←` or `→`. Then press `Enter` to start it with the new window.
- A model that you started in `/localsetup`: stop it. Select it again. Choose a different window.
- Ollama: select the row in `/model`. Press `ctrl+w`. You can also use the row `Local model window` in `/config`.
- `LM Studio`: remove the model from memory there. Then set `Local model window` in `/config`. The next prompt loads the model with the new window.
- vLLM or your own llama.cpp: set the window when you start that server.

## Change the settings of the Ollama server

`/config` has four rows for the Ollama server:

| Row in `/config` | Setting | Default of Ollama |
| --- | --- | --- |
| `Keep an idle model loaded` | `local.server.keepAlive` | `5m` |
| `Loaded models at once` | `local.server.maxLoadedModels` | 3 for each graphics card |
| `Parallel requests per model` | `local.server.parallelSlots` | 1 |
| `Default context length` | `local.server.contextLength` | 4096 |

Press `→` to change the value. Press `Enter` to see what will change. Press `Enter` again to save the value. The server must start again to use it. If Mercury cannot do that itself, the window shows the command, for example `OLLAMA_KEEP_ALIVE=10m ollama serve`.

While a chat with an Ollama model is open, Mercury asks Ollama to keep the model in memory. You do not need a setting for that.

## Give small jobs to a small model

Mercury has small jobs of its own: a title for each chat, short summaries, and the check of a goal. A small local model can do them, also when your chats use a cloud provider. To use this, open `/config`. Set `Helper model`. The row stays `off` until the model is on the disk:

| Value | Model that does the small jobs |
| --- | --- |
| `off` | Model of the chat or a model of the same provider. This is the default. |
| `2B (Mercury's engine)` | `Qwen3.5 2B`. Download it first in `/model`. |
| `4B (llama.cpp)` | `Qwen3.5 4B`. Download it first in `/localsetup`. |
| `the session's local model` | Local model of the chat |

The helper model starts with the first small job. It stops when you close Mercury. `mercury health` shows its state in the row `Helper model`.

## Find and delete the files

| What | Folder |
| --- | --- |
| Models from `/localsetup`, and the engines of [Copyedit](COPYEDIT.md) | `~/mercury-model-bank` |
| Models from `/model` | `~/.cache/huggingface/hub` |
| llama.cpp | `~/.local/share/mercury-host/runtime/llama.cpp`, on Windows `%LOCALAPPDATA%\Mercury\host\runtime\llama.cpp` |
| What a model from `/model` read before, 100 MB to 1 GB for each model | `~/.quicksilver/mercury-engine/readings` |
| Models of Ollama | In the folder of Ollama. Use `ollama list` and `ollama rm <model>`. |

To see the sizes on macOS and Linux, type `du -sh ~/mercury-model-bank/* ~/.cache/huggingface/hub/*` in a terminal.

To delete one model, stop it. Then delete its folder. The folder has the name of the repository, for example `unsloth--Qwen3.5-4B-GGUF`. When you open `/model` after that, Mercury also deletes what that model read.

To remove all of it, delete the first four folders in the table. Other programs can also keep models in `~/.cache/huggingface/hub`, so read the names first. These folders stay when you remove Mercury.

## Work without the internet

A model on the disk needs no internet. Start Mercury. Send a prompt as usual. In `/localsetup`, the group `HUGGING FACE` then shows `Hugging Face is unreachable`. The other groups work.

If your network has a proxy, set `HTTPS_PROXY`. Mercury uses it to download files. It never uses the proxy for a model on this computer.

## When it does not work

| Message | What to do |
| --- | --- |
| `API Error: no local server lists this model` | Type `/model`. Select the model again. It does not run, or it has a different name. |
| `Nothing answered at <address>: check the address and that its server is up` | Open the address in a browser. If the server is on a different computer, tell it to accept connections from the network. Many servers accept only `127.0.0.1`. |
| `llama.cpp did not install` | If your computer cannot connect to GitHub, Mercury cannot download llama.cpp. Check your network. Then type `/model` and select the model again. |
| `Hugging Face is unreachable, trying again` | Mercury tries for 5 minutes. After that, select the file again. Mercury continues to download it. |
| `does not fit   needs 18.4 GiB of 10.5 GiB` | Select a smaller file or a smaller model. |
| `21 GB free in <folder>   25 GB needed` | Delete files that you do not need, or select a smaller model. The disk does not have space for this model. |
| `needs 15.4 GiB   1.3 GiB of the card is free` | Close the other program that uses the graphics card, or stop the other local model. |
| `Compute error` | Close other programs that use the graphics card, or choose a smaller window. The card has no memory left. |
| `llama-server stopped before the model was loaded   its log is <file>` | Read the last lines of that file. Close other programs, or choose a smaller window. |
| `gated   sign in with /logins huggingface`, `gated   your Hugging Face account has no access to <repository>` | Accept the terms of the model on its page at Hugging Face. Then sign in with `/logins huggingface`. |
| `loading <model>   15s so far` | Wait. A large model can take a few minutes. |

If answers take a long time, read the row of the model in `/model`. `CPU   slow` and `GPU + CPU` tell you that the model is larger than the graphics card. Choose a smaller model or a smaller window.

If the model does not use the first part of a long conversation, choose a larger window.

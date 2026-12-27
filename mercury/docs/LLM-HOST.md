# Run a model on a rented GPU, on your own computer or on a server

<!-- answers: how to rent a GPU for a model, what it costs and how to stop paying; run a local model on this or another computer; connect a vLLM, SGLang, llama.cpp or Ollama server; where the model weights (the Bank) are: /llmhost, mercury host -->

`/llmhost` opens one list with each location that can run a public model: a rented GPU, your own computers, and a server that runs already. When the setup is complete, the model is in `/model`. For a small model on this computer, use [Local setup](LOCAL-SETUP.md).

To select a row, move to it with `↑` and `↓`. Then press `↵`.

## Stop paying for a rented GPU

The cost starts when you confirm the rental. It continues when you close `/llmhost`, close Mercury, stop your computer or remove the key. To end it:

1. Open `/llmhost`. The group `RUNNING` shows each machine, its price for one hour and the cost until now.
2. Select `Machines I’m paying for →`. Then select the machine.
3. Select `Terminate   delete the machine and its disk`. Then select `Confirm terminate`.

The screen says `Machine terminated   its disk is deleted   ~$0.01 + storage.` The model is no longer in `/model`, and the chat uses its previous model again.

| Row | What it does | Cost after it |
| --- | --- | --- |
| `Terminate` | Deletes the machine and its disk | None, but see the volumes below |
| `Stop   keep the disk (storage still bills)` (Runpod, Vast.ai) | Stops the GPU. Mercury cannot start the machine again. The site of the provider can | The disk |
| `Pause   end compute billing` (Hugging Face) | Stops the model. `Resume endpoint` starts it again | None |
| `Keep running and close` | Closes `/llmhost` | The full price |

**A volume stays.** Weights that you kept on a volume at Runpod, Vast.ai or Modal have a cost each month until you delete the volume. `Machines I’m paying for →` lists each volume. Select the volume. Then confirm the deletion.

**Mercury ends an unused rental itself, but only while a Mercury window is open.** It deletes the machine after 2 hours without a prompt to the model, or 2 hours after a setup paused. The chat then says `no model request reached it for 2 hours`. With all windows closed, nothing ends the rental. Before you close Mercury, select `Terminate`.

If Mercury cannot read a provider, `Machines I’m paying for →` says `unread` for that provider. The site of the provider always shows each cost.

## Rent a GPU for a model

1. Open `/llmhost`. Select the heading of a provider, for example `RUNPOD   no key — ↵ attaches one`.
2. The card names the page that makes the key. Paste the key. Then press `↵`. Mercury checks the key at the provider, and that rents nothing. Mercury keeps the key in a file that only you can read.
3. The group shows the models that are available now, the lowest price first. Select a model.
4. Select a row, for example `Rent   Runpod 1× H200   $3.99/hr   US-KS-2`.
5. Read `Confirm the hourly price`. It shows the price, the disk, and what `Terminate` does.
6. Select `Confirm $3.99/hr + storage   create this pod`. Before this step, nothing is rented.

`Machine controls` shows the step of the setup, the time and the cost until now. The setup downloads the weights and starts the engine. A large model can take an hour. If you press `esc`, the setup continues, and also the cost.

When the setup is complete, the chat says `ready   now your model`, and it uses the new model. In a different chat, select the model in `/model`. `/usage` shows the cost until now.

### Providers, keys and prices

| Provider | What to paste | Cost |
| --- | --- | --- |
| Runpod | API key | Per hour, plus the disk |
| Vast.ai | API key | Per hour, plus the disk |
| Lambda | API key | Per hour until `Terminate`. No `Stop` |
| Hyperstack | API key | Per minute, also when the machine is off |
| Verda | `Client ID:Client Secret` | Per ten minutes, plus the root disk |
| DigitalOcean | API key | Per second, five minutes or more, also when the machine is off |
| Hugging Face | Your sign-in, or `HF_TOKEN` | Per minute. Has `Pause` |
| Modal | Token ID (`ak-…`) and secret (`as-…`) | Per second. After 15 idle minutes, $0 |

For Modal, Mercury first asks to install the tool of Modal in its own folder (60 MB). An idle Modal server starts again when you send a prompt. The status row says `waking on Modal` until the model answers. `Terminate` leaves the weights on a Modal volume.

To replace or remove a key, select `MORE` in `/llmhost`. Then select `Vendor keys →`. If you remove a key, the machines continue to run, and Mercury cannot end them.

### What a rental costs, and a budget

- The price is for all GPUs of the machine. The time of the setup also has a cost.
- The cost until now, for example `~$1.25 so far + storage`, is an estimate: the price and the time, without the disk.
- **Mercury has no cost limit for rentals.** `MORE`, `More options →`, `Rent a GPU` asks for an `Optional spending budget in USD`. That budget shows only how many hours you get. The machine does not stop when the budget is used.
- If your provider has a cost limit, set it there.

### Change the quality or the context

- `Choose quality →` on the screen of a model shows its other versions, for example `Balanced   4-bit` or `Best quality   8-bit FP8`. A version with a lower number of bits needs less GPU memory.
- `Tune: … — change` on the confirmation screen sets the quality, the number of conversations, the context of each conversation, and the thinking level. If a choice is not possible, its row says why: `needs 2× B300`.
- `Weights: … — change` sets the source of the weights. It can be Hugging Face, a private repository, your Bank or a volume.
- For a llama.cpp model on Runpod, `Tune` in `Machine controls` changes the engine while the machine runs. It downloads nothing.

### Wait for a GPU or a lower price

If a model is not available, select `No stock   watch` on its screen. If it is available, the row is `Watch stock`.

1. Select `Set a lower price ceiling`. Write the maximum price for one hour.
2. Select `Watch for stock and rent at this price or less`.

**The stock watch rents the machine without another question** when a connected provider has it at that price. The stock watch itself has no cost, and it ends after 12 hours. To cancel it, select it in the group `RUNNING`. Then select `Cancel   stop watching for stock`.

## Find a model that is not in the list

`/llmhost` shows models that have a recipe: the engine, the GPUs and the options. To find a different model, enter its name or its Hugging Face repository in `/llmhost`. The group `HUGGING FACE` shows a maximum of 20 results. When you select one, Mercury reads its files and makes a recipe.

- GGUF files use llama.cpp. Safetensors files use vLLM.
- `gated`: the owner of the model must give you access. Sign in with `/logins huggingface`. Then accept the terms on the page of the model.
- `— not a chat model`: Mercury cannot use it. An embedding model is an example.

`PRIVATE RECIPES` adds a JSON file with your own recipes. A recipe can contain install commands. Use only a file that you trust.

## Use your own computer, or a computer in the next room

Your own computers have no cost and need no key. In `/llmhost`, select `MY COMPUTERS`. Then select `This computer`, or `Add a box over SSH` for a different computer. Select `Choose a model`, a folder for the weights, and `Confirm installation and start`.

These commands do the same for a Linux computer with the name `studio`:

```sh
mercury host add studio --ssh 192.168.1.20 --user me --os linux
mercury host recipes studio
mercury host start studio gemma4-26b --download /home/me/models --yes
```

- `--ssh` is the address. The `ssh` command must sign in to it with a key, without a password.
- `--os` is `linux`, `windows` or `darwin` (macOS).
- `--download` is a folder on the computer that runs the model. `--bank` uses a folder that has the weights already.
- Without `--yes`, `start` only shows its plan.
- For this computer, use the name `this-computer` without `add`.

| Recipe | Memory | Download |
| --- | --- | --- |
| `qwen38-27b` | 26 GB | 18 GB |
| `qwen38-27b-gguf` | 26 GB | 17 GB |
| `gemma4-26b` | 28 GB | 19 GB |
| `gemma4-31b` | 32 GB | 20 GB |
| `nemotron35-bolt` | 32 GB | 25 GB |
| `qwen36-35b` | 32 GB | 24 GB |
| `glm53-flash-gguf` | 200 GB | 200 GB |

`mercury host recipes studio` says which of them the computer can run. The two `gguf` recipes use llama.cpp, and the other recipes use Ollama. If the engine is missing, Mercury installs it. On Windows, install `llama-server` yourself.

When the setup is complete, each session has the model in `/model`, in the group `CUSTOM ENDPOINT   BOX STUDIO`.

| Command | What it does |
| --- | --- |
| `mercury host status` | Shows each saved computer and its model |
| `mercury host stop studio` | Stops the model, and its memory becomes available |
| `mercury host restart studio` | Starts the model again |
| `mercury host logs studio` | Shows the last 100 lines of the engine log |
| `mercury host uninstall studio` | Removes the service. The weights stay |
| `mercury host remove studio` | Removes the computer from your list. A model that runs there continues, so use `uninstall` first |

The model runs while you are signed in to that computer. When you start the computer again, the model starts at your next sign-in. On Linux, `loginctl enable-linger` on that computer keeps it active without a sign-in.

For the large models, on a machine with NVIDIA GPUs that you already have, select `MORE`, `More options →` and `A box I can reach by SSH`. The model continues to run there when you close Mercury, but the connection ends. To use it again, open an SSH tunnel as in the next section.

## Connect a server that runs already

This works for vLLM, SGLang, llama.cpp, Ollama, `LM Studio` and each other server with the OpenAI API.

1. In `/llmhost`, select `MORE`, `More options →` and `A server that’s already running`.
2. Write the address with `http://` and the port, for example `http://192.168.1.20:8000`. Mercury adds `/v1`.
3. Select the type of the server. The type that Mercury found is the first row.
4. Paste the key. If the server has no key, press `↵`.
5. If the server has more than one model, select one. Then write a name, or keep `llmhost`.
6. Select `register and check`. Mercury sends one short prompt and shows the reply.

The model is now in `/model` as `compat/llmhost/<model>`. The chat keeps its model until you change it. While you use the server, it gets your prompts, the files that the model reads, and the results of tools.

Mercury reads the context window from the server, for example `32,768 tokens   served window`. If the screen says `window not stated by server`, set the window in `settings.json`:

```json
{ "models": { "compat/llmhost/my-model": { "contextWindow": 32768 } } }
```

If only the machine of the server can reach the port, open a tunnel in a terminal. Do not close that terminal. Then connect `http://127.0.0.1:8000`.

```sh
ssh -N -L 8000:127.0.0.1:8000 me@192.168.1.20
```

To check, change or remove a server, select `A server that’s already running` again. Then select the server. If you remove it, the server itself continues to run.

## Where the weights are: the Bank

The Bank is a folder on your computer with the weights that you downloaded. The heading `BANK` in `/llmhost` shows the folder, the models and the available disk space. The first time, Mercury asks `Where should the bank live?`. The default is `~/mercury-model-bank`, with one folder for each model.

Select `BANK`. Move to a model. Then press a key:

| Key | What it does |
| --- | --- |
| `b` | Downloads the weights to the Bank. If it stopped before, it continues from there |
| `v` | Checks each file again |
| `k` | Copies the weights to a different disk, or uploads them at the next rental |
| `m` | Keeps the weights on a volume at Runpod or Vast.ai, with a cost each month |
| `d` | Deletes that volume. The files on your computer stay |

To get disk space back, delete the folder of the model yourself. The Bank then shows `not banked` for the model. `Change folder` uses a different folder and moves no files.

Without a volume, each rental downloads the weights again. A volume works only in its own location: one data centre at Runpod, or one machine at Vast.ai.

## When something fails

| Message | What to do |
| --- | --- |
| `returned HTTP 401 … nothing was saved` | Paste a key that can read and create machines. The provider refused this key |
| `key refused (HTTP 401) — ↵ replaces it` | Press `↵`. Then select `Replace key` |
| `could not be read — ctrl+u tries again   ↵ shows why` | Press `ctrl+u`. The provider did not answer. Its machines continue to run |
| `could not place … no pod was created   nothing bills` | Select a different row, or use `Watch stock`. The GPU is not available now |
| `may exist; check Machines I’m paying for before retrying` | Before you rent again, read that list and the site of the provider. The answer of the provider was not clear |
| `setup paused … still billing   Resume or Terminate in /llmhost` | Read the reason on the screen. Then select `Resume setup`, which tries again on the same machine, or `Terminate` |
| `the shape was too small for this quality` | Select `Terminate`. Rent more GPU memory, or select a quality with less bits |
| `the engine ran out of GPU memory at … tokens of context` | Select `Resume setup`. Then use a shorter conversation, or set a smaller context with `Tune` |
| `The SSH tunnel to … dropped and 5 reconnects failed` | Select `Resume setup`. The network or the machine stopped |
| `is no longer in the account — its model entry was removed` | Select a different model in `/model`. The machine ended at the provider |
| `termination sent; … did not confirm` | Read the site of the provider. Then select `Terminate` again |
| `box studio   engine stopped — /llmhost starts it` | Run `mercury host restart studio` |
| `Another engine answers on port 30000` | Stop the other program on that computer. Then start the model again |
| `127.0.0.1:8000 is unreachable` | Start the server, or open the port in the firewall. If only its own machine can reach it, use a tunnel |
| `This server requires a key.` | Paste the key. If you see the message again, the server refused the key |

## Images and video on a rented GPU

A rented Linux machine can also run models for images and video. See [Images and video](MEDIA.md#use-a-rented-gpu-for-images-and-video).

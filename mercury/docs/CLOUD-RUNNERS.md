# Cloud runners

<!-- answers: How do I run my tests or an agent on my own server or on a rented machine (Modal, Vast.ai)? Does my API key go there? How do I stop a runner and stop paying? How do I get the changes back? `mercury cloud`, `/cloud`, .mercury/cloud-ci.json, limits, and what each error means. -->

A cloud runner does one task on another Linux machine. It runs a command, for example your tests (`mercury cloud ci`), or a Mercury agent (`mercury cloud agent`). The machine is your own server, or Mercury rents one from Modal or Vast.ai for this task. Mercury asks you before it starts one.

| Question | Answer |
| --- | --- |
| Does your API key go there? | No. Your computer makes all model calls. Keys, sign-ins and settings stay on it. |
| How do you stop it and its cost? | Press `ctrl+c`, or run `mercury cloud down <runner>`. See [Stop a runner and its cost](#stop-a-runner-and-its-cost). |
| How do you get the changes? | The commits of an agent arrive in your repository. See [Get the changes](#get-the-changes). |
| Which files go there? | The files of the current commit go there. See [What goes to the machine](#what-goes-to-the-machine). |

## Run a command on your server

1. In your own terminal, run `ssh ana@web1.example.com true`. It must end without a question.
2. Save the server with a short name:

   ```sh
   mercury host add web1 --ssh web1.example.com --user ana --os linux
   ```

   If your server needs it, add `--port 2222` or `--key ~/.ssh/id_ed25519`.
3. In your project, start the command:

   ```sh
   mercury cloud ci --target box:web1 -- npm test
   ```

4. Read the card. It shows what Mercury sends, who can read it, what it costs and when it ends. Then answer `y`.

You see the output while the command runs:

```text
box:web1   connected   runner run-5e151171-aa52-4f6c-85e5-7cdcd1212773   ends by 14:03
box:web1   commit 8098c25 sent with your tracked changes   runs on the machine itself
│ 12 tests passed
box:web1   npm test passed   4s
box:web1   done   6s   Mercury’s folder is removed   the machine stays on
```

The exit code is 0 if the command passed, and 1 if it failed. Mercury deletes the files that the command makes there.

The server must have Linux, `git` and the usual shell tools. The project and the server decide where the command runs:

| Your project has | Where the command runs |
| --- | --- |
| `--image node:22` on Modal or Vast.ai | It runs in `node:22` on the rented machine. |
| a devcontainer | It runs in that devcontainer. The server needs the `devcontainer` program. |
| a `Dockerfile` | It runs in the image that Docker builds from that file. |
| no container file, and the server has no Docker | It runs on the server itself. |
| no container file, and the server has Docker | It runs in the image `debian:bookworm-slim`. That image has no Node and no Python. |

To run it on the server itself in all cases, add `--runtime bare-ssh`. To use a different image, add for example `--image node:22`.

## Run an agent there

1. Commit your work. The agent gets only the current commit.
2. Start the agent with a task and a budget for its model calls:

   ```sh
   mercury cloud agent --target box:web1 --model-budget 5 -- "Fix the failing test and commit."
   ```

3. Read the card, and answer `y`.

- Your computer must stay on. It makes the model calls on your accounts.
- The agent never asks before an action. It can do all that the SSH user can do there. Do not use an account that can delete important data.
- The agent reads the `MERCURY.md` and `AGENTS.md` of your commit. Your settings, hooks and MCP servers do not go there.
- To select a model, add for example `--model sonnet`. Without it, the agent uses your default model.
- You can start the agent from macOS, Windows or Linux. Mercury gets its Linux program before it rents the machine. The first start sends that program to the machine. The next starts on the same machine can use that copy.

## Get the changes

Only an agent returns changes, and only as commits. Mercury gets them after each command that the agent runs, and saves them in your repository as `refs/mercury/cloud/<runner>/head`. It does not merge them. The last line of the output contains the command for your runner:

```sh
git diff HEAD...refs/mercury/cloud/<runner>/head | cat -v
```

Read the diff first. The commits have your name, but the agent made them, and the owner of the machine can edit them. Then merge them:

```sh
git merge refs/mercury/cloud/<runner>/head
```

If the commits edit settings, hooks or instruction files, the output names those files. Read them first.

Changes that the agent did not commit do not arrive. Put `and commit` in the task.

## Stop a runner and its cost

| Where you are | What to do |
| --- | --- |
| The terminal that shows the runner | Press `ctrl+c`. |
| A different terminal | Run `mercury cloud ls` to find the runner ID. Then run `mercury cloud down <runner>`. |
| A chat | Type `/cloud`, select the runner in `RUNNERS`, and select `Stop it now`. |

Mercury stops the task and deletes its folder. The cost depends on the machine:

- **Your server** stays on. Mercury adds no cost. If you rent the server from a provider, stop it there.
- **A Modal sandbox** ends. Modal also ends it at the time limit, also when your computer is off.
- **A Vast.ai machine** is deleted. A timer on the machine also deletes it at the time limit, when your computer is off.

If the output or `mercury cloud ls` contains `unconfirmed`, the provider did not confirm that the machine is deleted. Open the site of the provider. Delete the machine there.

Each runner ends at its time limit. The default is one hour. `mercury cloud mode off` refuses new runners, but it does not stop one that runs.

A runner that you started in `/cloud` stops when you close Mercury with `ctrl+c`.

If Mercury stops but your computer stays on, a separate process tries to end the rental. For `mercury cloud agent`, it first tries to get the commits. If a commit did not arrive, read `mercury cloud logs <runner>`.

If only the connection stops, the time limit does not change. If your computer stops, examine the machine on the site of the provider.

## Set limits

| Option | What it limits |
| --- | --- |
| `--max-seconds 1800` | It limits the time of the runner. The default is 3600. |
| `--model-budget 5` | It limits the cost of the model calls of an agent, in US dollars. An agent does not start without it. |
| `--max-calls 200` | It limits the number of model calls. The default is 1000. |
| `--cap-usd 2` | It limits the cost of a Modal sandbox. Modal does not start without it. |
| `--max-network-usd 0.50` | It limits the network cost of a Vast.ai machine. The default is 1. |

When the model budget is used, Mercury starts no new call. Up to four calls that already run can go above it. If Mercury has no price for a model, add `--max-calls`.

## Rent a machine

| | Modal | Vast.ai |
| --- | --- | --- |
| Start | `mercury cloud ci --target modal --cap-usd 2 -- python3 -m unittest` | `mercury cloud ci --target vast -- python3 -m unittest` |
| First use | At the prompt, paste the ID and the secret of a token. | At the prompt, paste your API key. |
| The machine | It has 2 processors and 4 GiB of memory. | It is the machine with the lowest price that Mercury accepts. |
| Cost limit | Modal stops it at `--cap-usd`. | Vast.ai has no cost limit. The card shows the price of one hour. |
| Your selection | Use `--target modal:im-ID` for your own image. | Use `--target vast:ID` for a machine from its site. |

Mercury does not show the key as you paste it. It saves the key on this computer. You can also add or replace the key in `/cloud`.

In mode `ask`, Mercury rents nothing before you answer `y`. It deletes the machine when the runner ends. `mercury cloud agent` accepts the same targets.

The default image has `git` and Python. It does not use your `Dockerfile` or devcontainer. To install a tool, use `--setup`, for example `--setup "pip install -r requirements.txt"`.

## What goes to the machine

The branch must have a commit. For `cloud ci` and `cloud agent`, Mercury copies the files when you answer `y`, before it rents the machine. Changes that you make while the machine starts stay on your computer.

| It goes there | It stays on your computer |
| --- | --- |
| Each file of the current commit | API keys, sign-ins and your settings |
| Your changes to tracked files (`ci` only) | Untracked files, and files outside the repository |
| The command or the task | The git history |
| Mercury itself (`agent` only) | Your chats and your memory |

CAUTION: Remove secrets from tracked files before you start. The owner of the machine can read all that Mercury sends and all that runs there.

When the runner ends, Mercury deletes its folder. Two folders with copies for the next start stay in the home folder of the SSH user. The next start of an agent deletes each copy of Mercury that had no use for 14 days. To delete the two folders, run this command on the machine:

```sh
rm -rf ~/.cache/mercury-runner ~/.cache/mercury-ci
```

## Save the CI of your project

In mode `ask`, run this command in your terminal:

```sh
mercury cloud ci --target box:web1
```

Mercury uses the command in `.mercury/cloud-ci.json`. Without that file, it reads your GitHub workflows and `package.json`. Read the command and its source on the card. Answer `y` to run it. This does not save a profile.

To see the profile and then save it for other runs, use these commands:

```sh
mercury cloud profile
mercury cloud profile --save
```

You can also write `.mercury/cloud-ci.json` yourself. This is a complete file:

```json
{ "version": 1, "command": "npm test" }
```

This example installs and builds one time, and then runs the tests in three parts, two at the same time:

```json
{
  "version": 1,
  "setup": ["npm ci"],
  "build": ["npm run build"],
  "command": "npx jest --shard=$((CI_SHARD_INDEX + 1))/$CI_SHARD_TOTAL",
  "shards": { "total": 3, "parallel": 2 },
  "limits": { "maxSeconds": 1200 }
}
```

Each part gets its own number in `CI_SHARD_INDEX`: 0, 1 or 2. The command must use it. For a command that you type, use `--shards 3 --parallel 2`.

The saved command runs on the machine itself. To run it in an image, add `"runtime": { "kind": "image", "image": "node:22" }`. Mercury does not copy the secrets of a workflow into the file.

## Start runners from a chat

Type `/cloud` in a chat. Use `↑` and `↓` to move. Press `↵` to select a row, `tab` to search, and `esc` to go back.

| Heading | What it does |
| --- | --- |
| `START` | It starts an agent, or permits this chat to run your CI. |
| `RUNNERS` | It lists the runners of the last day. Select one to follow it, read its log or stop it. |
| `MY COMPUTERS` | It adds, checks or removes a server. |
| `MODAL` and `VAST.AI` | They add, replace or remove the key of that provider. |
| `MODE` | It sets who can start a runner. |

To permit the agent of this chat to run your CI, select `CI`. Then select one of these rows:

- `Manual setup` permits the command of `.mercury/cloud-ci.json` on one machine. You set how many runs it can start. It works with your own server, Modal and Vast.ai.
- `Let the agent handle it` gives the chat a total budget in US dollars on Modal or Vast.ai. The agent selects the commands and rents the machines without a question. Mercury keeps each limit you set. It uses the balance to set the other limits. When CI starts, the message shows the time limit and the network limit, if applicable.

Then write `Run the CI.` in the chat. The permission ends when you close Mercury. To remove it, select `CI` again.

## Who can start a runner

`mercury cloud mode` shows the mode. `mercury cloud mode off` sets cloud runners to off. Only your user settings contain it. A project cannot set it.

| Mode | You, in a terminal | The agent of a chat |
| --- | --- | --- |
| `off` | Mercury refuses each start. | Mercury refuses each start. |
| `ask` (default) | Mercury asks you before each start. | It can start only what you permitted in `/cloud`. |
| `auto` | Mercury starts without a question. | It can start all runners without a question. |

## See a runner again

- `mercury cloud ls` lists your runners with their ID and state.
- `mercury cloud logs <runner>` prints the output from the first line.
- `mercury cloud attach <runner>` follows a runner that still runs. Here `ctrl+c` stops only the output on your screen.

If the connection stops, the runner continues. Mercury connects again and shows the output that you did not see. After 20 minutes without a connection it stops the output on your screen, and prints the command to follow the runner again.

For a script, add `--json`, or send the output to a pipe. Then each line is a JSON row, and the last row has the type `finished`.

## Cloud crewmates

A [crewmate](CREW.md) of a chat can work on another machine. For example, ask: `Start a crewmate on Vast.ai to fix the parser tests and commit the changes.`

In mode `ask`, paste the key if Mercury asks for it. Read the machine, price and budget on the card. To start, select `Yes` and press `↵`. The commits arrive as the commits of an agent do.

In mode `auto` there is no card. The crewmate starts only if your user settings contain all these limits. For Modal or Vast.ai, add `capUsd`:

```json
{
  "cloudRunners": {
    "mode": "auto",
    "seat": { "targets": ["box:web1"], "modelBudgetUsd": 5, "maxCalls": 200, "maxSeconds": 1800 }
  }
}
```

## When it fails

| Mercury says | What to do |
| --- | --- |
| `Cloud runners are off` | Run `mercury cloud mode ask` in your own terminal. |
| `This needs your own yes` | Run the command in your own terminal, or permit it in `/cloud`. In mode `ask`, the agent of a chat cannot start it. |
| `No computer is saved as web1` | Save it with `mercury host add`. The message lists the names that you have. |
| `could not sign in` | Run the `ssh` command from the message. Edit the user or the key until it works. |
| `no answer from web1.example.com port 22` | Start the machine. Then examine the address and the port. |
| `its host key has changed` | If you installed the machine again, run the `ssh-keygen -R` command from the message. If not, do not connect. Ask its owner. |
| `Install git on the machine before starting again.` | Install the tool that the message names on the machine. |
| `the machine has no Docker` | Install Docker there, or add `--runtime bare-ssh`. |
| `npm: not found` | Add `--runtime bare-ssh`, `--image` or `--setup`. The image or the machine does not have that tool. |
| `gave up reaching the machine` | Repair the connection. Then run `mercury cloud attach` or `mercury cloud down` from the message. |
| `stopped at its time limit` | Start it again with a larger `--max-seconds`. |
| `the agent stopped early (exit 1)` | Read `mercury cloud logs <runner>`. Usually the budget was used, or the model is not available. |
| `No Modal token is connected` | Select `MODAL` in `/cloud`. Paste the ID and the secret of a token. |
| `No Vast.ai API key is connected` | Select `VAST.AI` in `/cloud`. Paste a key. |
| `This session has no cloud CI grant` | Select `CI` in `/cloud` in the same chat. |
| `This session’s CI grant is used up` | Select `CI` in `/cloud` again and permit more runs. |
| `.mercury/cloud-ci.json changed after the operator granted this session` | Read the file. Then select `CI` in `/cloud` again. |

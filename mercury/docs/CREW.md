# Crewmates

<!-- answers: how to work on two things at once with crewmates (subagents, parallel agents): start, watch, message, stop, pause, resume; which model they use and what they cost; where the report and the changes (worktree) are; what running, waiting, landed, parked, paused, held mean -->

A crewmate is a separate agent that does one task for your chat. It has its own conversation and its own context. It works at the same time as the chat and as other crewmates. When it finishes, it gives the chat a report.

## Start a crewmate, or work on two things at once

Ask for crewmates in the chat, in plain words. For example:

```text
Use two crewmates. One fixes the parser tests. One writes docs/guide.md.
```

The chat writes a brief for each crewmate and starts them. A row says `2 background crewmates launched`, and the card `crew 2` opens at the left side of the screen.

A crewmate does not see your chat. It reads its brief and the `MERCURY.md` of the project. Put the facts that it needs in your prompt. If Mercury writes a summary while a crewmate works on its brief, the brief stays word for word.

You can add these words to your prompt:

| What you want | Example |
| --- | --- |
| A name, to write to it later | `named heron` |
| A different model or effort | `on Sonnet 5.5 at effort low` |
| Its own copy of the project | `in its own worktree` |
| Its own copy, and an automatic merge | `in its own worktree, merged back when it is done` |
| Files that no other agent can write | `with a lease on docs/` |
| A different project | `in /path/to/other/project` |
| A team | `both in team docs, heron is the captain` |
| An answer with set fields | `answer as JSON with the fields file and line` |

A team of five or more crewmates must have a captain.

A crewmate has the tools of the chat, with a few exceptions. For example, it cannot start crewmates, give you choices to select, or operate your desktop.

If you do not want to wait for a crewmate, write your next prompt. The crewmate continues in the background, and you get your answer. When a crewmate asks the chat a question, the chat also stops its wait and answers.

`/verify` starts a crewmate that tries to find defects in the changes of this chat. It ends with a verdict: `PASS`, `FAIL` or `PARTIAL`.

## Which model a crewmate uses

A crewmate uses the model of the chat and its effort, with a maximum of `high`. For a short search the chat can choose a lower effort.

- **One crewmate:** put the model or the effort in your prompt.
- **All new crewmates:** open `/config`, and type `crewmate` to find the rows. With `Crewmate default model` selected, press `→` and choose a model. With `Crewmate default effort` selected, press `→` or `←`. Press `↵` to save. `esc` discards the change.
- **A crewmate that you already have:** open its conversation. Type `/model` or `/effort`. The change applies from its next turn.

`Inherit` in the row `Crewmate default model` means the model of the chat.

If you are not signed in to the provider of a model, Mercury does not start the crewmate. The row says `Engine provider openai is unavailable`. Sign in with `/logins`. Then ask again.

## What a crewmate costs

Each crewmate sends its own requests, with the same sign-in as the chat. With an API key, its tokens add to your cost. With a subscription, they use the quota of your plan.

- The usage card at the right side shows the tokens of all crewmates: `crewmates 46k spent`.
- Each row of `/crewmates` shows the context, the input (`in`) and the output (`out`) of one crewmate.
- `/usage` in the conversation of a crewmate shows the cost of that crewmate. `/usage` in the chat includes all crewmates.

To use less, ask for only one crewmate, for effort `low`, or for a smaller model. A crewmate that is `parked` or `landed` sends no requests.

## Watch your crewmates

The card `crew` at the left side has one row for each crewmate. Click a row to open its conversation. Click `Mercury Lead` to go back to your chat. Without a mouse, press `tab` in the empty composer. Move with `↑` and `↓`. Press `↵`.

A small window does not show the card. Use `/crewmates` to open a crewmate. To go back to your chat, open `/runs`, select `Mercury Lead` and press `↵`.

`/crewmates` shows all crewmates of the chat, with state, model, tokens and time. It has these keys:

| Key | Effect |
| --- | --- |
| `↑` `↓` | Select a crewmate. |
| `↵` | Open its conversation. |
| `x` `x` | Stop it. Press the second `x` within 2 seconds. |
| `r` | Start it again from its last step: `stopped`, `failed`, `paused` or `landed`. |
| `p` | Stop all crewmates and the chat for a time. Press `p` again to continue. |
| `c` | Remove its row after it ends. The transcript stays on disk. |
| `m` | Send all your prompts to this crewmate. In the chat, the composer then says `message` and its name. |
| `tab` | Show the messages between crewmates. |
| `esc` | Close `/crewmates`. The crewmates continue. |

To undo `m`, open `/crewmates`, select the same crewmate and press `m` again. The chat then says `what you type goes to Mercury Lead again`.

`/runs` shows the crewmates that run now, the background commands and the services. To stop a crewmate, use `/crewmates`.

When a crewmate finishes, Mercury stops the commands and the services that it started. Its report to the chat names them. A `project` service continues.

## What the state of a crewmate means

You see the state in the chat, in the card `crew` and in `/crewmates`.

| State | What it means | What you can do |
| --- | --- | --- |
| `running` | It works. The chat shows its current step, for example `reasoning` or `streaming`. | |
| `retrying` | It asks the provider again, because the provider did not answer or sent an error. The row shows the time of the next try and the reason. | It continues automatically. |
| `initialising…` | It has not asked the provider. | |
| `waiting for an answer` | It needs your approval. | Select an answer on the card. See [Permissions](#permissions). |
| `waiting its turn`, `waiting for a seat` | The maximum number of crewmates or of requests is in use. In `/crewmates` you see only `waiting`. | It continues automatically. See [How many crewmates can work at once](#how-many-crewmates-can-work-at-once). |
| `landed`, `completed` | It finished. | Read its report, or write to it to give it more to do. |
| `parked` | It waits for a message. The chat row says which one: `waiting on seat main posts`. `main` is the chat. | Write to it to wake it. |
| `paused` with a reason | The provider refused its request, usually because of a usage limit, or it gave no answer. | Wait, or use a different model. See [A crewmate reached a usage limit](#a-crewmate-reached-a-usage-limit). |
| `paused by the operator` | You pressed `p` in `/crewmates`. | Press `p` again. |
| `stopped`, `interrupted` | You or the chat stopped it. | Press `r` in `/crewmates`. |
| `failed` | It had an error. | Open it to read the error. After you correct it, press `r`. |

## Read the report of a crewmate

The chat gets the report immediately and uses it for its answer. You find the report in this row of the chat:

```text
[Crewmate] Count the tests   completed   4 lines ›
```

Click the row to open the report. `ctrl+o` opens all reports and all details of the chat. The report is also the last message in the conversation of the crewmate. If the crewmate gets a message immediately after its report, the chat gets the report and then the answer to that message.

While other crewmates work, the report of a crewmate that is `parked` waits for the next turn of the chat. The same is true for a crewmate that only gave an answer to another crewmate.

If the row starts with `held`, the chat has not read the report. It reads the report in its next turn. To start that turn, send a prompt.

## Write to a crewmate

Open the conversation of the crewmate. Type your message. Press `↵`. If the crewmate runs, it reads the message at its next step. If not, the crewmate starts again with your message and with its full conversation.

You can also write to crewmates from the chat:

| Command | Who gets the message |
| --- | --- |
| `/whisper heron look at the tests` | One crewmate |
| `/team docs stop at noon` | One team. If it has a captain, only the captain gets it. |
| `/general the build is green` | All crewmates |

A crewmate that runs gets the message after its current step. A crewmate that is `parked` wakes immediately. `/whisper` and `/team` also wake a crewmate that is `landed`. With `/general`, a crewmate that is `landed` does not wake, and it gets the message when it starts again.

After `/whisper`, press `tab` to insert a name. A crewmate without a name has its task as its name: `/whisper "Count the tests" which are slow`.

Your messages show in the chat with the name `[owner]`. The chat also gets them, and it can reply. As an alternative, tell the chat in plain words: `tell heron that the build is green`.

Crewmates also send messages to each other. A message wakes a crewmate that is `landed` only if it is for that crewmate, not if it only contains the name. You see these messages in the chat, and `/swarm` shows all of them in one list. `←` and `→` select one team there. `/swarmchat main` hides those that are not for the chat. `/swarmchat all` shows them again.

## Stop crewmates or hold them for a time

- **One crewmate:** select it in `/crewmates`. Press `x` twice. As an alternative, press `esc` in its conversation.
- **All crewmates:** press `ctrl+x ctrl+k` twice within 3 seconds.
- **For a time:** press `p` in `/crewmates`. All crewmates and the chat finish their current step, and then they wait. Press `p` again to continue.

You can also tell the chat to stop a crewmate. If you do this for a crewmate that is `landed`, no message of the chat or of a crewmate wakes it again. It starts again only if you write to it, or if you tell the chat to resume it.

`esc` in the chat stops only the chat. The crewmates continue, and a row says `2 crewmates still running`.

`esc` in the conversation of a crewmate that runs stops that crewmate. To go back to the chat and not stop the crewmate, click `Mercury Lead` in the card `crew`.

A stopped crewmate keeps its conversation, and the files that it changed stay changed. To continue, select it in `/crewmates` and press `r`. As an alternative, write to it.

If a crewmate makes no progress for 15 minutes, Mercury stops it. The state is then `failed`.

## A crewmate reached a usage limit

The state is `paused`. The row gives the words of the provider and the time of the next try:

```text
retries by itself at 21:28 (in 9s)   r retries now
```

Mercury starts the crewmate again at that time, on the same model. It continues from its last step. The same occurs when the chat of the crewmate is at rest: Mercury wakes the chat at that time. Mercury also wakes it when you sign in to a different account. If that account is also at its limit, the crewmate stays paused, and the agent tells you.

If the provider gives no answer, for example because there is no network, the row says `resumes by itself when the provider answers`. For one hour, Mercury asks the provider again at intervals. When the provider answers, the crewmate continues from its last step.

If the provider does not tell when a usage limit ends, the row says the same. Mercury then asks the provider again every 10 minutes until it answers.

If the account of an API key has no credit, the chat and its crewmates wait. Add credit, or save a different key. Then they continue by themselves. In the first 10 minutes, Mercury asks the provider again each minute. After that, it asks every 10 minutes.

If a provider refuses the sign-in or the API key of a crewmate, the crewmate waits. This is also true when the chat uses a different provider and continues. Sign in again with `/logins`, or press `Sign in` [on your phone](PHONE.md#use-mercury-on-the-phone). Each crewmate that waits for this sign-in then continues from its last step.

If a usage limit or an ended sign-in stops all crewmates, the chat shows one line. The line names the crewmates, the reason and the time. The agent reads it immediately and can continue the crewmates on a different model.

If the provider refuses the chat after a turn starts, or in a turn that a report started, Mercury also continues that turn. The chat shows a line, for example `Mercury continues this turn by itself at 21:28 (in 2h)`. Your next prompt continues it immediately. If the provider permits requests before that time, the chat and its crewmates continue then.

To continue now, ask the agent to continue the crewmate on a different model. As an alternative, select the model:

1. Select the crewmate in `/crewmates`. Press `↵`.
2. Type `/model` and choose a model that is not at its limit.
3. Open `/crewmates` again. Press `r`.

## How many crewmates can work at once

Two rows of `/config` limit the number:

- `Crewmates at once` is 16 by default. On a computer with less than 16 GB of memory it is less, but not less than 8. When the usage limit of your plan is near, Mercury starts 8 at most. If the chat starts more crewmates, those crewmates wait: `waiting its turn — 16 of 16 at work`. Each one starts when another crewmate ends.
- `Seats` is the number of requests to models that can run at the same time, in all your sessions together. A crewmate that gets no seat waits, but your chat does not. If the provider permits a smaller number of requests at the same time, the other crewmates also wait for a seat. `/seats` shows the number. `/seats 8` changes it, and `/seats auto` sets it back to the number for your computer.

## Leave the chat or close Mercury

If you go to the Session Manager or to another chat, the crewmates continue. The Session Manager shows `2 crewmates running` below the session.

If you press `ctrl+c` to close Mercury, it tells you first: `2 crewmates still running   ctrl+c again to quit`.

By default, the crewmates stop when you close the last terminal and no phone is connected. To let them continue, set `Work with all windows closed` to `on` in `/config`.

When you open a stopped chat again with `Continue Last` or `/sessions`, the crewmates stay `stopped`. To continue one, press `r` on its row, or tell the agent to resume it. After a crash, or after you update Mercury, they continue from their last step by themselves, and the chat says so: `2 background crewmates continue after a crash`.

Crewmates that finished keep their rows and reports in the saved chat.

A headless `mercury run` waits for its crewmates and then ends.

## Where the changes of a crewmate are

Without a worktree, a crewmate changes the files of your project directly, as the chat does.

With its own worktree, it works in a separate copy, and your files stay the same:

- The folder is `.mercury/worktrees/agent-…` in your project. `git worktree list` shows it with its branch, `worktree-agent-…`.
- The worktree starts as your folder is: from your last commit, with your uncommitted changes. Mercury gives the names of these files to the chat and to the crewmate. The worktree does not include files that a deny rule covers.
- Files that git ignores, for example `node_modules` or `.env`, are also in the worktree. If the file system cannot share disk space between copies, only the dependency folders are there, as links.
- The project must be a git repository with a commit. If not, the crewmate does not start: `Could not resolve the worktree base ref HEAD`.
- In Flow mode and in Default mode, Mercury refuses the changes of the crewmate in your folder and in the other worktrees of the repository: `Writing notes.txt is refused: this lane works in its own worktree`. If it must write in your folder, tell the chat to move the crewmate there.

The folder and the branch stay after the crewmate ends. To get the changes, ask the chat to merge the branch, or use git:

```bash
git merge worktree-agent-aqiizuja
git worktree remove .mercury/worktrees/agent-aqiizuja
```

When you merge, you get only commits. The chat also gets a command that puts all changes of the crewmate in your files, also uncommitted changes. If the crewmate removed your own uncommitted changes from its worktree, for example with `git stash`, they stay in your files.

If the crewmate left uncommitted files, `git worktree remove` refuses. Copy those files first. It also refuses if Mercury stopped while the crewmate worked. Then open a chat in the project. Try again.

In each of your projects, Mercury automatically removes a worktree that has nothing to keep: no uncommitted file, and each commit is also on another branch. It does this after seven days on which you use Mercury. If git ignores a new or changed file, for example `out/report.md`, Mercury moves that file to the folder `.mercury/worktrees/agent-aqiizuja.kept`. It does not do this for a folder that your project also has and in which more than 100 MB changed.

If a worktree has something to keep, Mercury removes the folder after 30 days of use without a change in it. Its files stay in git: uncommitted files go on the branch `mercury/lane/agent-aqiizuja`, and commits stay on the branch of the worktree. A worktree that has a conflict or a different repository in it stays.

To keep a worktree, lock it:

```bash
git worktree lock .mercury/worktrees/agent-aqiizuja
```

## Merge the changes of crewmates automatically

Ask for it in your prompt (`merged back when it is done`), or set it for all worktrees in `settings.json` (see [Settings](SETTINGS.md)):

```json
{ "fold": { "auto": true, "verifyCmd": "make test" } }
```

When the crewmate ends, Mercury puts its commits and its uncommitted files on the branch that you were on. If you set `fold.verifyCmd`, Mercury runs that command first and merges only if it passes. If you have uncommitted changes in the same files, Mercury puts the changes of the crewmate in your files and commits nothing.

If Mercury cannot merge, your branch does not change. The changes are on the branch `mercury/lane/agent-…`, and the chat gets the reason:

| Reason | What to do |
| --- | --- |
| `verify_failed` | Read the output of your command in `.git/mercury-fold/verify/`. Tell the crewmate to fix the error. When it finishes, Mercury tries to merge again. |
| `target_overlap` | You and the crewmate changed the same lines, and your change is not committed. Make a commit with your change. Then tell the chat to merge again. |
| `conflicts`, `reconcile_failed` | You and the crewmate changed the same lines. Tell the chat to resolve the conflict and to merge. |

For a conflict, Mercury first starts one more crewmate that tries to resolve it. To disable that, set `fold.autoReconcile` to `false`.

## Two agents and the same file

If two crewmates can write the same file, give each its own worktree, or give one of them a lease. A lease names files or folders that only one agent can write:

- The crewmate with the lease can write only those files of the project.
- Another agent that tries gets a refusal: `Writing notes.txt is refused: it is leased by heron`. It can wait or ask.
- The lease ends when the crewmate ends. If Mercury then merges its work, the lease ends after that.
- After a conflict, the chat can write these files in the worktree of the crewmate.
- If another crewmate has a lease on the same files, the new crewmate does not start. Its state is `failed`.

## Permissions

A crewmate follows the permission mode of the chat. If it needs your approval, the usual card opens in the chat. The line `△ crewmate Push the branch` on the card tells you which crewmate asks. The crewmate waits until you select an answer.

In Default mode Mercury also asks before a crewmate starts in a folder outside the project.

## Other agents and remote computers

`/crew attach` connects an agent program that is on this computer: `codex`, `opencode`, `goose` or `antigravity`. The program uses its own sign-in, tools and permissions. `opencode`, `goose` and `antigravity` can also read the memory of the project, ask the language server of Mercury and rename a symbol with it. Before the program can rename a symbol, Mercury asks you, as it does for its own agent.

- `/crew seats` shows each agent with its identifier and its last reply.
- `/crew send <id> <prompt>` gives it a task. `/crew cancel <id>` stops that task.
- `/crew detach <id>` removes it from the crew.

A crewmate can also work on a remote computer: see [Cloud runners](CLOUD-RUNNERS.md).

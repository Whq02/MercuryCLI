# Sessions

<!-- answers: how to start Mercury, get back to yesterday's chat or a chat from 1.1, where a chat went, two chats at once, what stops when you close the window, delete a chat, start fresh with /clear or /handoff, the Session Manager, names, worktrees, profiles, where chats are kept -->

A session is one chat with the agent in one project folder. Mercury saves it while you work. You can have many sessions, leave one while the agent works, and open each one again. The Session Manager shows them all.

## The short answers

| You want to | Do this |
| --- | --- |
| Get back to your last chat | Go to the project folder. Then type `mercury -c`. |
| Get back to an older chat | Go to the project folder. Then type `mercury -r` and select the chat. |
| Get back a chat that is not on the screen | Press `shift+←`. The Session Manager shows it. See [Where did my chat go](#where-did-my-chat-go). |
| Run two chats at once | Press `shift+←`, then `n`. The first chat continues. |
| Close the terminal while the agent works | To let the agent continue, set `Work with all windows closed` to `on` in `/config`. See [What stops when you close a window](#what-stops-when-you-close-a-window). |
| Delete a chat | Type `mercury sessions` to see the identifiers. Then type `mercury sessions delete <id>`. |
| Find why a task on your screen failed | Type `mercury sessions why`. See [Computer use](COMPUTER-USE.md#when-something-goes-wrong). |
| Stop all chats | Press `ctrl+c` two times in each Mercury window. |

## Start Mercury

Go to your project folder and type `mercury`. This folder is the project of the chat: the agent works in it. When you start in a folder for the first time, Mercury asks if you trust it. See [Trust and permissions](TRUST.md).

The home screen opens. You can type your first prompt there. The first letter opens a new session, and `Enter` sends the prompt.

You can also select a row with `↑` and `↓`. Then press `Enter`.

| Row | Effect |
| --- | --- |
| `New Session` | Opens an empty chat in this folder. |
| `Continue Last` | Opens the last chat of this folder. In a folder without a chat, it opens the last chat of a different folder. The row then names that folder. The row is absent when there is no saved chat that you can open. |
| `Logins/Keys` | Adds a sign-in or an API key. See [Providers](PROVIDERS.md). |
| `Session Manager` | Shows your sessions. |
| `Default Model` | Selects the model for new sessions. See [Models](MODELS.md). |
| `Profiles` | Adds a second Mercury with its own sign-ins and chats. See [Profiles](#profiles). |

The line below the rows shows the model and the folder. `shift+←` goes from the chat to the Session Manager and then to the home screen. `shift+→` goes back.

You can also start without the home screen:

| Command | Effect |
| --- | --- |
| `mercury "fix the failed test"` | Opens a new chat and sends this prompt. |
| `mercury -c` | Opens the last chat of this folder. |
| `mercury -r` | Shows the chats of this folder. `mercury -r parser` opens the chat with `parser` in its name, if there is only one. |

These options apply to the home screen also:

| Option | Effect |
| --- | --- |
| `--title "Parser port"` | Gives the first new chat this name. |
| `--project ../site` | Starts in a different folder. |
| `-w parser` | Starts in its own copy of the project. See [Give a chat its own copy of the project](#give-a-chat-its-own-copy-of-the-project). |
| `--chat` | Starts without the Session Manager. |

On Windows, the path of a project folder must have 258 characters or less. If it has more, Mercury does not start there and tells you how many characters it has.

`mercury --help` lists all options.

## Open an earlier chat

- **The last one:** type `mercury -c`, or select `Continue Last` on the home screen.
- **From the chats of this project:** type `mercury -r`. `/` finds a chat by its name, or by the words that you and the agent wrote in it. `Enter` opens it. `ctrl+v` shows it before you open it. `ctrl+a` adds the chats of all projects.
- **From a chat:** type `/sessions` and a part of the name. If Mercury then shows more than one chat, select one. Then press `Enter`.
- **In the Session Manager:** select the chat below `parked`. Then press `Enter`.
- **By its identifier:** type `mercury -r <id>`. `mercury sessions` shows the identifiers.

The chat continues where it stopped, on its own model and in its own permission mode. If the card in it says `✓ resumed clean`, the last turn left nothing open. The card says this also when tool calls failed and the agent continued, and after the window closed while a command ran. `The window closed` is then below that turn, and the command does not start again by itself.

If the chat stopped when you closed the window, write `continue`: the crewmates stay `stopped` until you or the agent resume them. After a crash, or after you update Mercury, a chat with crewmates continues by itself.

If the card says `▲ resumed — 1 tool call cut off (Bash)`, Mercury stopped while the command ran, for example in a crash. The command does not start again by itself. Write `continue`. The agent then reads which command stopped.

If the card says `✕ prior run ended on an error`, the last turn stopped at an error. Write `continue`.

If the chat is open in a different window, both windows show it and you can type in both.

## Ask about an earlier chat

You do not have to open an earlier chat to use what is in it. Ask the agent, for example `What did we decide about the retry last week?`. The agent then searches the earlier chats of this project and reads the parts that it needs.

## Where did my chat go

Mercury does not delete a chat by itself. These are the usual reasons:

| Reason | Where the chat is |
| --- | --- |
| You entered `/clear` or `/handoff`. | In the Session Manager below `parked`. |
| The chat is older than 7 days, or it is not one of the last ten. | In the Session Manager, select the row `older chats` or `history`. Then press `Enter`. |
| You started Mercury in a different folder. | Type `mercury sessions list --all`. Each row ends with the folder of the chat. Go to that folder. Then type `mercury -c`. |
| You worked in a worktree. | Start with the same name again, for example `mercury -w parser`. Then select `Continue Last`. |
| You worked in a different profile. | Start that profile, for example with `mercury2`. |
| The chat is from Mercury 1.1. | The first start of 2.0 copies the chats of 1.1. Go to the project folder of the chat. Then type `mercury -r`. |
| `records.retentionDays` is `0`. | Mercury did not save it. See [Where Mercury keeps your chats](#where-mercury-keeps-your-chats). |

## Run two chats at once

1. In the first chat, press `shift+←`. The Session Manager opens and the agent continues.
2. Press `n`. A new chat opens in the same project.
3. To go back to the first chat, press `shift+←` and select it. Then press `Enter` two times.

You can also open a second terminal and type `mercury` there.

Two chats in one folder work on the same files. To prevent this, [give a chat its own copy of the project](#give-a-chat-its-own-copy-of-the-project).

The Session Manager shows how many sessions are live, for example `2/5 seats`. After you leave a chat and its work is done, it can rest. The last three of these chats rest after 30 minutes, an earlier one within one minute. When a new chat needs a seat, one of them rests immediately. A chat at rest uses no memory and no seat. It keeps its row, and it continues when you open it or send it a message.

A chat does not rest while its [sample](SAMPLES.md) is open in your browser. It also does not rest after the model used one of its [MCP servers](KIT.md). That server keeps what it holds, for example a page in a browser.

A chat can also rest while a crewmate waits for a usage limit. Mercury wakes that chat at the time of the next try, and when you sign in to a different account. The crewmate then continues. When you select the chat in the Session Manager, its row says `waits until 06:16`, `waits for a sign-in` or `waits for the provider`.

A chat with a [schedule](SATURN.md) can also rest, but not in the last hour before a run. Mercury starts it for the run.

When all seats are taken, a new chat waits 20 seconds for one. The screen then says `every seat is taken`. Stop a chat, or type `/seats 8` for eight seats. `/seats auto` goes back to the number that Mercury chose for your computer.

## What stops when you close a window

This table shows the default. A connected [phone](PHONE.md) is like another window.

| You do this | The chat on the screen | The other chats |
| --- | --- | --- |
| `shift+←` | continues | continue |
| `ctrl+c` two times, or `/exit` | stops | If a different Mercury window is open, they continue. If not, they stop. |
| A closed terminal | If a different Mercury window is open, it continues. If not, it stops. | They continue or stop with it. |
| `/restart` | stops, and then opens again | continue |
| `mercury daemon stop` | stops | stop |

To let all chats continue after you close the last terminal, set `Work with all windows closed` to `on` in `/config`. Only the row `A closed terminal` changes. The Session Manager shows the chats at work below `working`.

A chat stops with all that it started: its turn, its crewmates, its background commands, its watches, its services and its schedules. A machine that a crewmate rented also ends.

If a different chat works, the first `ctrl+c` shows `1 working session still running   ctrl+c again to quit`. After the window closes, the terminal says `1 working session stopped` or `Session saved`.

The chat that stopped is then below `parked` in the Session Manager. When you select it, the last line of the screen says `stopped: window closed`, or `stopped: Mercury closed` after `/exit`. Open it. Then write `continue`.

The turn does not continue by itself. The crewmates stay `stopped` until you or the agent resume them. The [schedules](SATURN.md) of the chat continue when you open it. A schedule that you paused stays paused.

To keep a window open without the chat on the screen, press `shift+←` two times to go to the home screen: the chat continues there.

For a task without a window, start `mercury run` from a script. See [Automation](AUTOMATION.md).

## Use the Session Manager

Press `shift+←` in a chat, or type `/sessions`. The Session Manager shows the sessions of this project. The live view beside them shows the selected session. In a window with less than 100 columns or 26 rows, the sessions are below the live view. The keys `m` and `s` then do nothing.

| Group | Its sessions |
| --- | --- |
| `needs you` | They wait for your answer, or they `crashed`. Open the session. Then give your answer, or write `continue`. |
| `ready to review` | Their turn is complete. |
| `working` | Their agents work. |
| `paused` | You paused them. |
| `stopped` | You stopped them. |
| `other projects` | They are live in a different project, for example `1 running in site`. `Enter` shows that project. |
| `parked` | They do not run, but you can open them again. The last row leads to the older chats. |

| Key | Effect |
| --- | --- |
| `↑`, `↓` | Select a session. |
| `Enter` | Open the session. If it does not open, press `Enter` again. |
| `n` | Start a new session in this project. |
| `tab` | Go to the message box of the live view. You can write to the session from there. |
| `i` | Interrupt the turn. |
| `p` | Pause the session. The current turn continues, but the session takes no new prompt. A message that you send waits. Press `p` again to continue. |
| `x` | Stop the session. |
| `a` | Move the session to `parked`. |
| `r` | Give the session a new name. |
| `m`, `e` | Change the model or the effort of the session. |
| `space` | Mark a session. A message then goes to all marked sessions. |
| `/` | Show only the sessions with this word in the name. In the chats of this project, Mercury also finds the words that you and the agent wrote. `esc` shows all. |
| `s` | Show the chat beside the sessions. `s` again closes it. |
| `ctrl+g` | Select a different project. |
| `?` | Show all keys. |
| `esc` | Go back to the chat. |

The first time, the Session Manager asks `may I run a one-time check of this machine`. The answer sets how many sessions can work at the same time. Press `y` to let it examine the processor cores, the memory and other agent programs. Press `n` to use the estimate that it already has. It does not ask again.

To see the Session Manager first when you start Mercury, open `/config` and set `Session Manager at start` to `always`. With `auto`, it opens first when more than one chat is live or a chat waits for you. The row `Session Manager` in `/config` turns it off.

## Delete a chat

1. In the project folder, type `mercury sessions`. It lists the chats with their identifiers.
2. Type `mercury sessions delete` and the full identifier.
3. Type `y`. You cannot undo this.

Mercury deletes the chat with all its files: your prompts and drafts, pictures, screenshots, samples, the task list, outputs of commands and the file copies for `/rewind`. The files that the agent changed in your project stay. A branch of the chat keeps all files that it uses.

If [a schedule](SATURN.md) or [your phone](PHONE.md) started the chat, the chat can have a git worktree of its own. Mercury deletes this worktree with the chat, and tells you what stays:

- The commits of the chat stay on their branch, for example `mercury/night`.
- Mercury moves files that git ignores to a folder in your project, for example `.mercury/worktrees/night.kept`, if they are new or changed.
- If changes in the worktree are not committed, the worktree stays. It also stays if you lock it with `git worktree lock`.

`--yes` deletes without a question. If the terminal says that the session `is live`, stop it in the Session Manager first.

To delete all chats that are older than 30 days, open the Session Manager and select the row `older chats` or `history`. Press `Enter`, then `d`. The card shows what it deletes. `No` is selected.

In the Session Manager, `ctrl+x ctrl+x` pressed two times removes only the row of a parked chat. The screen says `removed from the board — the transcript survives`.

## Stop everything

Press `ctrl+c` two times in each Mercury window. Close Mercury on your phone. When the last window closes, Mercury stops all chats, their crewmates and their commands. `mercury daemon status` then says `not running`. If it shows a `next run`, the daemon continues for a [schedule](SATURN.md#run-schedules-without-an-open-window). `mercury daemon stop` stops it.

If a window does not answer, open a terminal and type `mercury daemon stop`. It stops the sessions of all projects. Mercury saves the chats.

To stop only the agent on the screen, press `esc`. See [The chat](CHAT.md).

## Give a chat a name

The first line of your first prompt is the name. After the second answer, Mercury asks a model for a short title.

- `/title Parser port` sets the name. `/title` alone asks the model for a new one.
- `/rename` does the same. Without a name, it makes a short one, for example `count-herons`.
- In the Session Manager, press `r`, write the name and press `Enter`.

`mercury sessions`, `mercury -r` and `/sessions` show the same name.

## Start again with an empty context

| Command | Your old chat | Your new chat |
| --- | --- | --- |
| `/clear` or `/new` | Goes to `parked`. | Is empty. |
| `/handoff` | Goes to `parked`. Before that, the agent writes a note about the task. | Starts from this note. The screen says `Started from the note the last session left`. |
| `/compact` | Continues with a summary in place of its older part. See [The chat](CHAT.md). | There is no new chat. |

Use `/handoff` when the task continues, and `/clear` for a new task. A new chat in a folder sees which models you used there and when the last chat ended. It does not read the old conversation.

Memory is off by default. With `/memory on`, a new chat can also read the title and last request of the previous chat. On Windows, if another program holds that file, the new chat starts without the title and the last request.

If the agent works, `/clear` says `this session is mid-turn`. Press `esc` first.

## Give a chat its own copy of the project

If two chats change the same files, start one of them in a git worktree:

```
mercury -w parser
```

Mercury makes the folder `.mercury/worktrees/parser` and the branch `worktree-parser`. The agent works there, and your own files do not change. The files that git ignores, for example `node_modules`, are also there. The project must be a git repository with one commit or more.

When you type `/exit`, Mercury removes a worktree without changes. Mercury moves files that git ignores to the folder `.mercury/worktrees/parser.kept` if they are new or changed, and names them. A new file replaces an older file with the same name there.

If something else changed, Mercury asks. With `Keep worktree`, the folder and the branch stay. With `Remove worktree`, Mercury deletes the folder, the branch and all changes in them. If you close Mercury with `ctrl+c`, the worktree stays.

If you lock the worktree with `git worktree lock`, it always stays.

To continue later, type `mercury -w parser` and select `Continue Last`.

To get the changes into your branch, commit them in the worktree. Then use git, for example `git merge worktree-parser`.

On macOS and Linux, `--multiplex` with `-w` also makes a tmux session in the worktree, for a shell of your own.

## Where Mercury keeps your chats

Each chat is the file `<id>.jsonl` below `projects` in Mercury's home folder. After a compaction, the older part of the chat is in the folder `<id>/history` beside that file. To copy a chat, use `/export`, or copy the file and the folder. On macOS and Linux, this is `~/.quicksilver/projects`. On Windows, it is `%LOCALAPPDATA%\Quicksilver\projects`.

Mercury keeps the chats until you delete them.

When you do not use a chat for 30 days, Mercury deletes its long tool outputs, task list, pictures and file copies for `/rewind`. A day without Mercury is not one of the 30 days. `records.retentionDays` in `settings.json` changes this number. With `0`, Mercury does not save new chats, and you cannot open them again. When all pictures together use more than 2 GB, Mercury deletes the oldest pictures. When all file copies for `/rewind` use more than 500 MB, it deletes the oldest copies.

If a chat has a git worktree of its own, Mercury also deletes that worktree after these 30 days. The commits stay on their branch, for example `mercury/night`. Files that are not committed go on a different branch, for example `mercury/lane/night`. When you open the chat again, it works in your project folder and tells you the branch.

To make a file from a chat, type `/export notes.txt` in it. The file goes into the project folder. A name that ends with `.json` gives JSON. `/export` alone shows a card with the choices.

## Profiles

A profile is a second Mercury with its own sign-ins, settings and chats. For example, use it for a second account.

1. On the home screen, select `Profiles` and press `Enter`.
2. Press `n`. The screen says `Profile 2 created — mercury2 starts it`.
3. In a terminal, type `mercury2`. Sign in there.

Mercury copies your skills to the new profile and switches them off. On macOS and Linux, its folder is `~/.quicksilver2`. `r` changes the name of a profile.

To remove a profile, select it and press `Backspace`. Mercury asks first. The command `mercury2` goes, but its folder and its sign-ins stay. To remove the sign-ins also, [sign out](PROVIDERS.md#sign-out) in that profile first. You cannot remove the first profile or the profile that you use now.

## The daemon

The daemon is the background process that runs your sessions. Mercury starts it when a session needs it. By default, it stops when the last window closes and no phone is connected. With `Work with all windows closed` on, it continues after you close the last terminal. If a schedule starts a new chat later, it continues without a window.

| Command | Effect |
| --- | --- |
| `mercury daemon status` | Shows if the daemon runs, for how long, and the time until the next run of a schedule. |
| `mercury daemon stop` | Stops the daemon and all sessions. Your next prompt in a window starts it again. |
| `mercury daemon restart` | Starts the daemon again when its sessions are complete. |

When you update Mercury, each open chat continues in the new version between two of its steps. Each crewmate follows at its own next step, so no crewmate waits for a different one. A long reply, a long command and a background command end in the version before. On Windows, a chat that started a background command stays in its version until that command ends.

`/restart` stops a chat with all that it started, also while the agent works, and opens it again in the new version. If there is no new version, the chat opens again in the same version. Your prompts that still wait go to the agent when the chat opens again, one time each. If the chat does not stop in 20 seconds, Mercury opens it again when it stops.

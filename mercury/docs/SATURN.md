# Schedules

<!-- answers: how to run a prompt every morning, each hour or one time at 3pm; how to start work when a file, a branch or a test result changes; why a schedule did not run; how to see, run now, pause, change or delete a schedule; the computer is off or asleep; time zone and summer time; /schedule, /loop -->

A schedule runs a prompt at the time that you choose, one time or again and again. The computer must be on, and not in sleep mode. On the screen, the scheduler has the name `Saturn`.

## Make a schedule

Write the time and the task in a chat:

- `every weekday at 09:00, read the new issues and write a summary`
- `tomorrow at 07:30, run the tests`
- `in 20 minutes, check the build`

The answer contains a row like this. Read the time and the time zone in it:

`Scheduled 328f3154 "morning brief" (Tue 22 Dec 2026 09:00 UTC)`

Each run goes into this chat, and the agent sees the earlier conversation. `/loop 10m check the build` repeats a prompt in the chat every 10 minutes.

After you move from Mercury 1.1 to 2.0, type `/schedule`. If a schedule of 1.1 is not there, make it again.

## Start a new chat for each run

1. Type `/schedule`. Press `a`.
2. Select `When`. Press `Enter`. Write the time, for example `weekdays 9am`. Press `Enter`.
3. Select `Opening mission`. Press `Enter`. Select `custom…`. Press `Enter`. Write your prompt. Press `Enter`.
4. Press `s` to save the schedule.

If you do not set `Opening mission`, the new chat opens and waits for you. The rows `Model`, `Workspace` and `Title` set the model, the project folder and the name of the chat. If you set `Presence` to `screen-present`, the schedule runs only when a window is open.

`When` accepts these forms:

| Runs | Examples |
| --- | --- |
| One time | `6am`, `18:30`, `tomorrow 07:30`, `in 20m` |
| Again and again | `every 5 minutes`, `every hour at :07`, `every day 09:00`, `weekdays 9am`, `every mon,fri 17:00` |
| From a cron expression | `0 9 * * 1-5` |

**A new chat does not always see your files.** If a different chat is open in the same folder, the new chat works in a git worktree: a separate copy of the last commit on `main`. It does not see changes without a commit. Its own changes are on the branch `mercury/<title>`, not in your folder. If the task needs the current files in your folder, [make the schedule in a chat](#make-a-schedule).

If you delete the new chat, Mercury keeps its commits and its new files. See [Delete a chat](SESSIONS.md#delete-a-chat).

If the project has no commit, the run waits, and the Session Manager asks `Start a git repository`. With `Yes`, Mercury makes a first commit without files, and the new chat sees an empty folder. Commit your files before that.

## Run a schedule only when something changes

Tell the agent in a chat what must change and what to do then:

- `when the tests on main fail, find the cause`
- `when a new commit arrives on main, read it and tell me what it changes`
- `when a file arrives in the inbox folder, write a summary of it`

The agent makes a schedule that contains a command of your shell, for example `git ls-remote origin main`. At each time of the schedule, Mercury runs the command. The prompt runs only when the command prints something different from the time before. The agent then gets the new output.

If the output did not change, Mercury sends nothing to the model, and the chat gets no row. A schedule of this type uses tokens only when something changes.

The command runs as a command of the agent in that chat, with the same permissions and in the same folder each time. Mercury asks you about the command only when the agent makes the schedule. It must end in 10 seconds. While the agent works on a turn, Mercury waits. It runs the command when the turn ends.

If the command fails, the prompt does not run. `/schedule` shows `watch failed` in the row of that schedule. Ask the agent for its schedules. The answer shows the error.

Mercury 2.0.1 and earlier versions cannot run the command. If you go back to one of them, the schedule is paused there, and its note contains the command. When you update again, the schedule continues.

## See, run, pause or delete a schedule

Type `/schedule`. Mercury shows the schedules of all your chats and the time until the next run. Select one. Then press a key:

| Key | What it does |
| --- | --- |
| `n` | Runs it now. This works only for a schedule that runs in a chat. |
| `p` | Stops it for a time. `p` again continues it. |
| `x` | Deletes it immediately. Mercury does not ask. |
| `esc` | Closes the schedule screen. |

To change a schedule, tell the agent in its chat, for example `move the morning brief to 08:00`. You can also delete it and make a new one.

After `/clear`, the schedule continues in the old chat. At the next time, that chat starts again and uses tokens. After `/exit`, the schedules of the chat pause until you open the chat again. A schedule that you paused with `p` stays paused. To end a schedule, delete it.

## A schedule did not run

| Why | What occurs |
| --- | --- |
| The chat was closed, or the computer was off or in sleep mode. | It runs when the chat is open again, if its last time was within the previous 6 hours. You get one run, not one for each time that passed. A schedule that starts a new chat for each run does not wait for a chat. It runs when Mercury runs again. |
| Its last time was more than 6 hours before that. | Mercury skips it. A schedule that repeats continues at its next time. A schedule for one time is deleted. |
| You were signed out, or your account was at its usage limit. | `/schedule` shows `1 held`. It runs when you sign in again or when the usage limit ends. |
| The chat is in Default mode. | The run stops at its first permission card and waits for your answer. |
| You pressed `p`. | `/schedule` shows `paused`. Press `p` again. |

## Run schedules without an open window

A schedule that [starts a new chat for each run](#start-a-new-chat-for-each-run) also runs when no window is open. After you close the last window, Mercury continues in the background for it. By default, it stops after the last run. `mercury daemon status` shows the time until the next run. To stop it immediately, run `mercury daemon stop`. No schedule runs until you start Mercury again.

By default, schedules in a chat pause when you [close the last terminal](SESSIONS.md#what-stops-when-you-close-a-window) and no phone is connected. They continue when you open the chat again. To let the chat and its schedules continue without a window, set `Work with all windows closed` to `on` in `/config`.

You can also run `mercury daemon run` in a terminal. Keep that terminal open. `ctrl+c` stops the command.

Nothing runs while the computer is off or in sleep mode. After the computer starts again, start Mercury or this command again.

The scheduler of your system can also start `mercury run "your prompt"`. Then Mercury does not need to be open. See [Automation](AUTOMATION.md).

## Time zones and summer time

A schedule uses the time and the time zone of your computer. If the time zone of the computer changes, `every day 09:00` runs at 09:00 in the new time zone. A schedule for one time does not move.

When summer time starts, one hour does not exist. A schedule in that hour runs at the first minute after it. When summer time ends, one hour repeats. A schedule for a specified time in that hour runs only the first time.

If you ask for one run at a time that does not exist, Mercury refuses it: `the clocks skip that time that night`.

## What a run can do

A run in a chat uses the model and the permission mode of that chat. A new chat starts in your default mode. The default mode is Flow until you change `Default permission mode` in `/config`. In Flow mode, most work continues without a question. In Default mode, a run waits for your answer. [Permissions and trust](TRUST.md) tells what Flow permits.

## Find the result

In a chat, a run starts with a row like `09:00:00 [Saturn]   morning brief   weekdays at 9:00 AM`. The answer is below it. A new chat is in the Session Manager, with the title that you gave.

## What a schedule costs

Each run is a usual turn on the account of the chat. A run in a long chat sends the full conversation again. If the task does not need the conversation, start a new chat for each run.

## Limits

A chat can have 50 schedules. A prompt can have 20,000 characters. A command of a schedule can have 2,000 characters. Mercury refuses a prompt that contains a known type of key or token.

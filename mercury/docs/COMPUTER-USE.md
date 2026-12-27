# Computer use

<!-- answers: can Mercury click and type in my applications, how do I stop it at once, how long does a yes last, does it see my screen and my passwords, and which permissions macOS, Windows and Linux need. -->

Mercury can use your computer as you do. It works in one window, which is the window in front or the window of an application that it selects. There it clicks, types, presses keys, scrolls and moves items. The model does this with a tool that has the name `Computer`. For a page of a site, use the [browser of Mercury](BROWSER.md): it does not need your screen.

## Let Mercury use an application

1. Open the application.
2. Tell Mercury what you want, for example `write a short note in Mousepad and save it`.
3. Before the first click or key, a card with the title `Computer` asks you. Select an answer.
4. Do not use the window that Mercury uses.

On a Mac, Mercury does not put its window in front, and it does not move your pointer. You can work in a different window. If an action needs your pointer, Mercury uses the pointer for that action. It can then put its window in front.

On Windows, Mercury also works in a window that is not in front, and your pointer stays where it is. You can type and click in a different window. If an application accepts a key only when its window is in front, Mercury puts that window in front for less than one second. The keys that you press during that time go to your window. When Mercury moves an item, for example a file, it can use your pointer for approximately one second.

In an X11 session on Linux, Mercury also works in a window that is not in front, and your pointer stays where it is. This is so in an application that uses `gtk` or `Qt`, if `at-spi2-core` is installed. In a different application, Mercury uses your pointer and your keyboard. Then do not use the mouse or the keyboard until Mercury stops.

In a Wayland session on Linux, Mercury puts its window in front, and it uses your pointer and your keyboard. Do not use the mouse or the keyboard until Mercury stops.

While Mercury works, the last line of the chat says `hands off — Mercury is driving Mousepad   esc stops it`.

On Windows and Linux, your answer puts the terminal in front. Then the first action can fail with `the screen moved from Mousepad (Mousepad) to …`. Nothing was done. Mercury goes back to the application and tries again.

## Stop it at once

Click `Stop` on the [message bar](#the-message-bar-computer-pilot), or press `esc` or `ctrl+c` in the terminal of Mercury. Mercury stops, and the turn is over. The chat says `the interrupt ended Computer — the turn is over`.

- If `Voice Control` or `Switch Control` clicks for you, `Stop` on the message bar does not stop Mercury. Press `esc` in the terminal of Mercury.
- Your own mouse and keys do not stop Mercury. If Mercury uses your pointer, your click or key can go into the window that Mercury uses.
- Mercury releases each key and button that it held. It does not undo its earlier actions.
- 30 seconds after its last action, Mercury releases the window. Then a different chat can use it.

To continue, send a message, for example `continue`.

## How long a yes lasts

The card asks `Do you want to allow Mercury to drive your mouse and keyboard, and for how long?`.

| Answer | What it allows |
| --- | --- |
| `Yes, for this session — every application` | Each action in each application, in this chat. |
| `No, and tell Mercury what to do differently (esc)` | Nothing. |
| `Yes, for 1 hour — every application` | Each action in each application, in this chat, for one hour. Then the card asks again. |
| `Yes, for 24 hours — every application` | Each action in each application, in this chat, for 24 hours. |
| `Enable sovereign mode to avoid further permissions by default` | All tools without a question, in this chat and in each new chat. That includes commands and files. |

- An answer is for one chat. A new chat asks again, also after `/clear`. When you go back to the same chat, the answer is still there.
- To take back a yes, type `/clear`, or set the `Computer use` row of `/config` to `off`.
- To take back `sovereign` mode, open `/config` and set `Default permission mode` to `Flow`. In this chat, press `shift+tab` until the mode is `flow`.

Mercury does not ask before it takes a picture of the screen. It asks the same question before it reads the names and values in a window. On macOS, the clipboard has its own question.

## What Mercury sees and keeps

- **Pictures.** A picture shows the window that Mercury uses, or a full display. It goes to the provider of your model. The model can read all text on it.
- **Passwords.** A password field on a picture is the same as on your screen. When Mercury lists the controls of a window, the field is `(secure)`, without its value. A password that is visible on your screen is also visible to the model. Close that window first.
- **Files.** Mercury keeps the last 200 pictures in `desktop-shots` in Mercury's home folder. It deletes a picture after 30 days, or after the number of days in `records.retentionDays`. When all pictures together use more than 256 MB, it deletes the oldest pictures. You can delete them.
- **Steps.** Mercury writes each step to a file in the folder of the chat: the controls that it saw, the action, and the time of each part. If a word on your screen is not in the chat, the file has different letters in its place. The maximum size is 4 MB for one chat. When you delete the chat, Mercury also deletes this file.

## Allow or refuse one application

Write a rule in `settings.json` in Mercury's home folder:

```json
{
  "guardrails": {
    "allow": ["Computer(app:notepad.exe)"],
    "deny": ["Computer(app:1password.exe)"]
  }
}
```

The card shows the name for the rule between `(` and `)`, for example `in Mousepad (Mousepad)`. On Windows it is the program file in lower case. On macOS it is the identifier of the application, for example `com.apple.Safari`. On Linux it is the `WM_CLASS` of the window.

- `allow`: Mercury does not ask for this application.
- `deny`: Mercury does not use it, also in `sovereign` mode. A picture can still show its window.
- `ask`: Mercury asks before each action in it.

The rule `Computer`, without a name, is for all applications and also for pictures.

[Trust and permissions](TRUST.md) tells more about rules.

## Ask less, or turn it off

Two rows of `/config` control computer use. A change starts with your next message.

| Row | Value | Effect |
| --- | --- | --- |
| `Computer use` | `on` | The model has the tool. This is the initial value. |
| `Computer use` | `off` | The model does not have the tool. |
| `Computer access` | `asks` | The first action of a chat asks. This is the initial value. |
| `Computer access` | `permissive` | Actions in the application that is in front at the first use in a turn do not ask. A different application asks one time. |
| `Computer access` | `full` | There is no question. |

In `sovereign` mode there is no question, with each value of `Computer access`.

## What macOS, Windows and Linux need

**macOS.** Your terminal application needs two permissions: one to see the screen, and one to use the mouse and the keyboard. Their names are different in each version of macOS. macOS asks for them when Mercury first uses the screen. See [Mercury has no permission on the Mac](#mercury-has-no-permission-on-the-mac).

**Windows.** There is nothing to allow. The screen must show your desktop, not the sign-in screen. Windows ignores clicks and keys from Mercury in a program that runs as `administrator`. To use that program, start your terminal with `Run as administrator`.

**Linux.** You need an X11 session, or a Wayland session of GNOME or KDE Plasma. KDE Plasma asks on its screen if Mercury can see the screen and use the pointer and the keyboard. Approve this one time.

- To type, Mercury must identify the window of your terminal, because it never types there. Start Mercury in a terminal window on the desktop. In `tmux` or `screen` this can fail. Then Mercury can take pictures and use the mouse, but it cannot type.
- If `at-spi2-core` is installed, Mercury can use a button by its name. If not, it uses pictures.

## Mercury has no permission on the Mac

The messages are `screen capture is not granted (denied)` and `input control is not granted (denied)`. macOS gives these permissions to the terminal application, not to Mercury.

1. Open `System Settings`, then `Privacy & Security`.
2. In `Screen & System Audio Recording`, turn on your terminal application, for example Terminal or iTerm2. In macOS 14, the name is `Screen Recording`.
3. In macOS 27.3 and later, open `System & App Protection Override`. Click `+`. Then select your terminal application and one of these:
   - `Choose Apps`: add each application that Mercury can use. macOS asks you at the first action in an application, and again the next day. Click `Allow Until Tomorrow`. If you set the application to `At Any Time`, macOS does not ask.
   - `Override System Protections`: Mercury can use all applications. macOS shows this warning: `Your Mac will not be able to protect your data from "Terminal".` Below it, macOS shows what your terminal application can then do. Read each row. Then click `OK`.

   In macOS 27.0 to 27.2, open `Device Control and Data Access`. In macOS 26 and earlier, open `Accessibility`. There, turn on your terminal application.
4. Stop the terminal application with `cmd+q`. Then open it again.

If you see the message again, run `mercury daemon stop`. Then start Mercury again. If you use Mercury in a second terminal application, that application also needs the permissions. An `ssh` session on the Mac has no terminal application, so it cannot get them.

## The message bar (Computer Pilot)

Computer Pilot is a small message bar at the side of the screen. It is there while Mercury uses the screen. It shows the last words of the chat, or the action that Mercury does now. With it you can write to Mercury or stop it from each application. Mercury cannot see it or click it.

- `Stop` ends the turn. `Off` removes the message bar, and the turn continues.
- To write, click the message bar, type and press Enter. A key also opens it: `Option` two times on macOS, or the left `Ctrl` two times on Windows and Linux.
- `/computerpilot off` removes it. `/computerpilot` adds it again. `/computerpilot shortcut` with `option`, `ctrl` or `none` sets the key.
- `Not sent` on a line: click the line to write it again. `Not confirmed`: click it to ask again.
- To write on the message bar on macOS, your terminal application also needs `Input Monitoring` in `Privacy & Security`, and in macOS 27.3 and later `Override System Protections`. Without them, the message bar says `Type to Mercury in the terminal.` `Stop` and `Off` always work.

## What it cannot do

- It does not type or click in the terminal window that runs Mercury.
- Only one chat uses a window at a time. A second chat that wants the same window says `another session is driving the desktop`. Wait until the first one stops. On a Mac, two chats can use two different windows at the same time. On Linux, they can do this in the applications where Mercury does not use your pointer.
- Crewmates and `mercury run` cannot use the screen.
- The model must accept images. If not, the message is `the Computer tool needs a model that receives images`. Select a different model with `/model`.
- If a window says `I'm not a robot` or `verify you are human`, a card asks you: do it yourself, or let Mercury try. The rule `Computer(captcha)` in `allow` or `deny` gives that answer for you.

## When something goes wrong

Run `mercury health`. Its row `Computer use` shows the permissions, the type of session, and whether the tool is on.

If a task on your screen failed, run `mercury sessions why`. It tells which step failed, why it failed, and where the time went:

```
→ call 1, step 3 [not found] click menu "Insert": nothing has that name. Nearest: AXMenuItem "Insert" (in a closed menu) (12.1 s)
```

If Mercury stopped during the task, the command tells which step it did at that time. It reads the last chat of this project that used your screen. For a different chat, add its identifier. `mercury sessions list` shows the identifiers. If a crewmate used your screen, the answer includes its calls with its name. `(hidden words)` replaces a text on your screen that is not in the chat.

- `--all` shows each action and what it changed on the screen.
- `--call 1` shows what Mercury asked your desktop in that call, and each answer.
- `--cases <folder>` writes each failed step to a file in this folder. You can send a file with a report. It contains the words that your chat has for this step. Read it before you send it.

| Message | What to do |
| --- | --- |
| `DISPLAY is not set: no X11 session to drive` | Start Mercury in a terminal on the desktop, not through `ssh`. |
| `Mercury can use a Wayland desktop of GNOME or KDE Plasma, and this one is …` | At the sign-in screen of your system, select GNOME, KDE Plasma or an X11 session. |
| `the desktop asks on its screen whether Mercury can see the screen …` | Approve this in the window that KDE Plasma shows. If you did not approve it, start Mercury again. |
| `the terminal running this session could not be identified` | On Linux, start Mercury directly in a terminal window, not in `tmux` or `screen`. |
| `the application in front is the terminal running this session` | Put the other application in front, or tell Mercury to do it. |
| `the application answered no accessibility element` | Tell Mercury to use pictures. This application does not give the names of its controls. On Linux, install `at-spi2-core`. |
| `the input desktop is …, not the interactive Default desktop` | On Windows, unlock the screen. |
| `Driving … is denied by the rule …` | Remove the rule from the settings that the message names. |

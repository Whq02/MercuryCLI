# Your terminal: colours, keys, sound and motion

<!-- answers: how to change the theme, make shift+enter add a new line, turn off the sound at the end of a turn, stop the motion, use the mouse or select text, use Mercury in tmux or over SSH, and repair a broken screen. -->

This page tells how to change what Mercury shows in your terminal, and which keys arrive.

## Change the colours

Open `/appearance`. Select a theme. Then press `↵`.

| Theme | Colours |
| --- | --- |
| `True Black` (1) | `#000000` as the background. This is the default. |
| `Oasis dark` (2) | the same colours on the Oasis background |
| `Black and white` (3) | no colours. The terminal keeps its own background. |

`/appearance accent #3388ff` changes the accent colour until you close Mercury. `/appearance accent reset` goes back. In `/appearance`, `ctrl+t` turns the colours of code off.

Mercury uses 24-bit colours if your terminal reports them. If the colours are incorrect, set the environment variable `MERCURY_TRUECOLOR` to `1` to force them.

## Make shift+enter add a new line

Ghostty, Kitty, iTerm2, WezTerm, Warp and Windows Terminal need no setup.

For VS Code, Cursor, Windsurf, Zed and Alacritty, open Mercury in that terminal and type `/keysetup`. It adds one key to the settings of the terminal.

In each terminal, `ctrl+j` adds a new line. `\` and then `↵` does the same.

## Turn off the sound at the end of a turn

When a turn ends while you are in a different window, Mercury rings the bell of the terminal. In iTerm2 it shows a notification. To stop it, open `/config`, type `ping` and press `↵` to select the row `Ping`. Press `→` for `off`. Then press `↵` to save. The same keys change each row of `/config`.

## Stop the motion

Open `/config`, type `motion` and change the row `Motion`. You can also press `m` in `/appearance`. With `reduced`, only the progress moves. With `off`, nothing moves. With `auto`, Mercury reduces the motion itself when the computer has no time for it.

For a screen reader, set the environment variable `MERCURY_ACCESSIBILITY` to `1` before you start Mercury. The cursor then stays visible.

## Use the mouse, or select text

Mercury uses the mouse for clicks and the wheel. To select text as in each other program, type `/mouse off`. `/mouse on` goes back. In `/config` this is the row `Mouse capture`.

## The progress bar of the terminal

If your terminal can show progress in its tab, Mercury uses that. To turn it off, open `/config` and set `Terminal progress bar` to `off`.

## tmux, SSH and the Linux console

- **`tmux` and `screen`:** Mercury works in them. To add the key `shift+enter`, close `tmux` first. Open Mercury in the terminal itself and type `/keysetup`. Then go back to `tmux`.
- **SSH:** Mercury runs on the other machine, so it cannot see the clipboard of your computer. [The chat](CHAT.md#add-a-file-a-picture-or-a-long-text) tells how to add a picture.
- **The Linux console without a desktop:** Mercury uses simple characters and 16 colours there.

## Repair a broken screen

- Press `ctrl+l`. Mercury then writes the full screen again.
- If the terminal shows incorrect characters after Mercury closed, run `reset`.
- `mercury health` has the row `Terminal profile`. It tells what your terminal does not have.

`/keys` lists the keys of each part of the screen.

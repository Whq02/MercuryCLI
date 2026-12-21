# Install, update and remove Mercury

<!-- answers: how to install Mercury on macOS, Linux or Windows, how to update it, how to move from 1.1 to 2.0 and back, how to remove it, where its files are, and what to do when the command is not found. -->

Mercury is one program. The installer puts it in your own user folder. It does not need administrator access.

## Install

If you already use Mercury 1.1, run `mercury update` first, then start `mercury`. See [Move from Mercury 1.1 to 2.0](#move-from-mercury-11-to-20).

On macOS or Linux, run this line in a terminal:

```sh
curl -fsSL https://mercury-cli.ai/install | sh
```

On Windows, run this line in PowerShell 7 or in Windows PowerShell 5.1:

```powershell
irm https://mercury-cli.ai/install.ps1 | iex
```

In the Windows Command Prompt, run this line:

```bat
powershell.exe -NoProfile -Command "irm https://mercury-cli.ai/install.ps1 | iex" && set "PATH=%LOCALAPPDATA%\Quicksilver\bin;%PATH%"
```

Then open a new terminal, go to your project folder and type `mercury`. [Sessions](SESSIONS.md) tells what to do next. You can run the install line again at any time. Your settings and sessions stay.

If another `mercury` command is present, the installer stops and names it. Move that command aside or use the `--force` line that the installer prints for your shell. This puts the new command first and can replace an existing file at its path. Save that file first.

The npm, bun, mise and Homebrew commands install 1.1.11 first. Start `mercury` and choose **Yes** to move to 2.0.

## What your computer needs

| System | Processor |
| --- | --- |
| macOS | Apple silicon or Intel |
| Linux | x64 or arm64 |
| Windows | x64 or arm64 |

- The download is 350 MB to 410 MB. An installed version uses approximately 1 GB on the disk.
- The installer for macOS and Linux uses `curl`, `tar` and `sha256sum` or `shasum`. If one is missing, it says which one and stops.
- Mercury uses `git` for worktrees, `/diff` and the state of your branch. Install `git` separately.
- Node, Python, the language servers and the debuggers that Mercury uses are in the download. You do not install them.

## What the installer does

1. It downloads the archive for your system from the Mercury releases on GitHub.
2. It compares the archive with the checksum of the release. If they are different, it installs nothing.
3. It runs `mercury install` from the archive. That command checks the signature of the release and refuses a payload that the Mercury key did not sign.
4. It adds the folder of the command to your `PATH`. On macOS and Linux, this is one line in the startup file of your shell, for example `~/.bashrc`.

A line that starts with `#` is a comment, not a `PATH` setting. If the folder is already on your `PATH`, the installer normally does not write that line. The last lines of the installer tell you what it did.

To install a specified version, set `MERCURY_VERSION` before the `sh` command, for example `curl -fsSL https://mercury-cli.ai/install | MERCURY_VERSION=2.0.0 sh`.

## Where the files are

| What | macOS and Linux | Windows |
| --- | --- | --- |
| the `mercury` command | `~/.local/bin` | `%LOCALAPPDATA%\Quicksilver\bin` |
| installed versions | `~/.quicksilver/versions` | `%LOCALAPPDATA%\Quicksilver\versions` |
| settings, sign-ins, sessions | `~/.quicksilver` | `%LOCALAPPDATA%\Quicksilver` |

`mercury update --status` shows the version that runs, the installed versions and these folders.

## Update

Run `mercury update` in a terminal. It downloads the latest release, checks it and activates it. You do not need a GitHub account. Your settings and sessions stay.

- `mercury update --check` tells whether there is a new release. It installs nothing.
- `mercury update --status` shows the versions on this computer.
- `mercury update --rollback` goes back to the version before the last update.

When a new release is out, the home screen and the chat show `v2.0.1 available` with the command `mercury update`. To hide that notice, set the environment variable `MERCURY_UPDATE_NOTICE` to `0`.

A window that is open during an update continues with its old version. To move one chat to the new version, type `/restart` in it. You can also close the window and open it again.

## Move from Mercury 1.1 to 2.0

1. In a terminal, run `mercury update`. Version 1.1.10 then becomes 1.1.11.
2. Start `mercury`. When 2.0 is available, it asks `Move to the new Mercury?`.
3. Choose one of the three answers.

| Answer | What occurs |
| --- | --- |
| yes | Mercury downloads 2.0 and shows a progress bar. Then it closes. The next `mercury` is 2.0. |
| later | You stay on 1.1. Mercury asks again at the next start. |
| no | You stay on 1.1. Mercury does not ask at the start. The next `mercury update` moves you to 2.0. |

This is the same if you installed 1.1 with the install script, the PowerShell script, npm or Homebrew.

The first start of 2.0 copies your settings, your sign-ins, your skills, your `MERCURY.md`, your key bindings and your phone connections from 1.1. It does not change the folder of 1.1, `~/.mercury`. [Compatibility](COMPATIBILITY.md) lists what moves to 2.0.

## Go back to Mercury 1.1

The folder of 1.1 stays on your computer. To use 1.1 again:

1. Run `mercury daemon stop`.
2. Run `~/.mercury/versions/1.1.10/mercury install --force`.

Your 1.1 sign-ins and settings are still there.

## Remove Mercury

Close the other Mercury windows. Run `mercury daemon stop` and wait for the command to finish.

On macOS or Linux, run `mercury install --uninstall`. On Windows, use the command script so the running program is not the file you remove. In PowerShell:

```powershell
& "$env:LOCALAPPDATA\Quicksilver\bin\mercury.cmd" install --uninstall
```

In Command Prompt:

```bat
"%LOCALAPPDATA%\Quicksilver\bin\mercury.cmd" install --uninstall
```

This removes the managed `mercury` command. It keeps the installed versions, the `PATH` entry, your settings and your sessions. Package managers keep their own commands.

To remove the installed versions and your data as well, delete the folder `~/.quicksilver`. On Windows, the folder is `%LOCALAPPDATA%\Quicksilver`.

CAUTION: If you want to keep your chats, do not delete that folder. It holds all settings, sign-ins and sessions. You cannot get them back.

## When something goes wrong

**`mercury: command not found`.** Open a new terminal. If the terminal still does not find the command, add its folder to your `PATH`. On macOS and Linux, the line is `export PATH="$HOME/.local/bin:$PATH"`.

**A different version starts.** A second `mercury` is before this one on your `PATH`. Run `mercury update --status`: the line `stable command` shows the one that the installer made. `mercury health` also tells you about it.

**`checksum mismatch`.** The download is not the file that the release lists, and nothing is installed. Run the install line again.

**`install refused at verify`.** The Mercury key did not sign this payload. Your active version does not change. Download the release again. Do not use `--allow-unsigned` for a file that you did not build.

**`another install/update is already running`.** Wait until the other installation stops. Then run the command again.

**`GitHub could not be reached for the release listing`.** Check your network and your proxy, and run `mercury update` again. Your active version does not change.

**The new version does not start.** Mercury starts each new version one time before it uses it. If that start fails, the old version stays active. You can also run the install line again.

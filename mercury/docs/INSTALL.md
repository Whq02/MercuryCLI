# Install, update and remove Mercury

<!-- answers: how to install Mercury on macOS, Linux or Windows, what it needs, which version you have, how to update it, move from 1.1 to 2.0 and back, remove it, where its files are, and what to do when the command is not found or not recognized. -->

Mercury is one program. The installer puts it in your own user folder. It does not need administrator access.

## Install

If Mercury 1.1 is on this computer, first run `mercury update`. Then start `mercury`. [Move from Mercury 1.1 to 2.0](#move-from-mercury-11-to-20) tells the steps.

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

Then open a new terminal. Go to your project folder and type `mercury`. [Sessions](SESSIONS.md) tells what to do next. You can run the installer again at any time. Your settings and sessions stay.

If a different `mercury` command is on your computer, the installer stops. It says `another mercury command is at` and the path. If that command is Mercury 1.1, read [Move from Mercury 1.1 to 2.0](#move-from-mercury-11-to-20). For a different program, use the line with `--force` that the installer prints. That line puts the new command first on your `PATH` and can replace a file with the name `mercury`. If you need that file, copy it first.

You can also install Mercury with a package manager. Only `npm` needs Node.js.

| Tool | Command |
| --- | --- |
| `npm` | `npm install -g mercury-tech-cli` |
| `bun` | `bun install -g --trust mercury-tech-cli` |
| `mise` | `mise use -g github:Whq02/MercuryCLI` |
| Homebrew | `brew install Whq02/mercury/mercury` |
| `nix` | `nix profile add github:Whq02/MercuryCLI` |

With `bun`, keep `--trust` in the command. If you do not, the `mercury` command needs Node.js to start.

By default, `mise` selects the latest release that is 24 hours old or older. To get the new release immediately, write `@` and its version after the name.

When Homebrew asks `Do you want to proceed with the trust change?`, press `y`. Always use this full name. `brew install mercury` installs a different program. On Linux, Homebrew also needs a C compiler. On Ubuntu and Debian, install it with `sudo apt-get install build-essential`.

## What your computer needs

| System | Processor |
| --- | --- |
| macOS | Apple silicon or Intel |
| Linux | x64 or arm64 |
| Windows | x64 or arm64 |

- On Linux, Mercury needs the GNU C library (`glibc`). The installer stops on a system with only `musl`.
- The installer downloads 320 MB to 370 MB. An installed version uses approximately 1 GB on the disk.
- The installer for macOS and Linux uses `curl`, `tar` and `sha256sum` or `shasum`. If one is missing, it says which one and stops.
- Mercury uses `git` for worktrees, `/diff` and the state of your branch. Install `git` separately.
- The installer also downloads Node, Python, the language servers and the debuggers that Mercury uses. You do not install them.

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

`mercury --version` shows the version. `mercury update --status` shows also the installed versions and these folders.

## Update

Run `mercury update` in a terminal. It downloads the latest release, checks it and activates it. You do not need a GitHub account. Your settings and sessions stay.

Mercury downloads approximately 50 MB. It takes the tools that did not change, for example Node and Python, from the version that you have. On macOS and Linux, these tools do not use more space on the disk. It downloads only the tools that are new.

If you installed Mercury with Homebrew, run `mercury update` and not `brew upgrade`. `brew upgrade` downloads the new release, but it does not change the version that `mercury` starts.

If `mise` or `nix` installed Mercury, `mercury update` changes nothing and tells you what to run. For `mise`, that is `mise upgrade --bump github:Whq02/MercuryCLI`.

- `mercury update --check` tells whether there is a new release. It installs nothing.
- `mercury update --status` shows the versions on this computer.
- `mercury update --rollback` goes back to the version before the last update.

When a new release is out, the home screen and the chat show `v2.0.6 available` with the command `mercury update`. To hide that notice, set the environment variable `MERCURY_UPDATE_NOTICE` to `0`.

When you run `mercury update`, each open chat continues in the new version, with its crewmates, its windows and your phone. A chat at work moves between two of its steps, and each crewmate follows at its own next step. A long reply, a long command and a background command end in the version before. On Windows, a chat that started a background command stays in its version until that command ends.

The terminal names each chat that stays, and gives the reason. To move that chat immediately, type `/restart` in it. `/restart` stops that chat with all that it started, and all of that stays stopped.

On macOS and Linux, a window of Mercury 2.0.2 or later continues in the new version, and your draft stays. A window that cannot continue tells you to close it and to open Mercury again. When you open that chat again, the agent and its crewmates continue by themselves.

## Move from Mercury 1.1 to 2.0

1. In a terminal, run `mercury update`. Version 1.1.10 then becomes 1.1.11.
2. Start `mercury`. When 2.0 is available, it asks `Move to the new Mercury?`.
3. Choose one of the three answers.

| Answer | What occurs |
| --- | --- |
| `Yes` | Mercury downloads 2.0 and shows a progress bar. Then it closes. The next `mercury` is 2.0. |
| `Later` | You stay on 1.1. Mercury asks again at the next start. |
| `No` | You stay on 1.1. Mercury does not ask when it starts. The next `mercury update` moves you to 2.0. |

This is the same if you installed 1.1 with the shell script, the PowerShell script, npm or Homebrew.

If you installed 1.1 with Homebrew, `brew upgrade` installs Mercury 2.0. Mercury does not ask first. If `brew upgrade` does not show Mercury, run `brew upgrade Whq02/mercury/mercury`. When Homebrew asks a question, press `y`.

The first start of 2.0 copies from 1.1 your settings, sign-ins, chats, memory, earlier prompts, skills, `MERCURY.md`, key bindings and phone connections. It does not change the folder of 1.1, `~/.mercury`. [Compatibility](COMPATIBILITY.md) lists what moves to 2.0.

To open a chat of 1.1, go to its project folder and type `mercury -r`. [Sessions](SESSIONS.md#open-an-earlier-chat) tells more.

## Go back to Mercury 1.1

The folder of 1.1 stays on your computer. To use 1.1 again:

1. Close all Mercury windows. Then run `mercury daemon stop`.
2. Run the line for your system:

| System | Line |
| --- | --- |
| macOS, Linux | `~/.mercury/versions/1.1.11/mercury install --force` |
| Homebrew | `mercury install --uninstall` |
| Windows PowerShell | `& "$env:USERPROFILE\.mercury\versions\1.1.11\mercury.cmd" install --force` |
| Windows Command Prompt | `"%USERPROFILE%\.mercury\versions\1.1.11\mercury.cmd" install --force` |

3. Start `mercury`. When it asks `Move to the new Mercury?`, select `No`.

Your 1.1 sign-ins, settings and chats are still there. Chats that you made in 2.0 stay in 2.0. `mercury update` moves you to 2.0 again. `mercury update --rollback` in 2.0 does not go back to 1.1.

If `brew upgrade` installed Mercury 2.0, version 1.1.11 is not on your computer, and the Homebrew line in the table does not go back to 1.1. To see the version that Homebrew installed, run `brew list --versions mercury`. If it shows 2.0 or later, use these two lines in step 2:

```sh
mkdir -p ~/mercury-1.1.11 && curl -fsSL https://github.com/Whq02/MercuryCLI/releases/download/v1.1.11/mercury-v1.1.11-macos-arm64.tar.gz | tar -xz -C ~/mercury-1.1.11
~/mercury-1.1.11/mercury/mercury install --force
```

For an Intel Mac, write `macos-x64` in the address. For Linux, write `linux-x64` or `linux-arm64`.

## Remove Mercury

Close the Mercury windows. Then run `mercury install --uninstall`.

This removes the `mercury` command, the installed versions, the tools, the browser and the models that Mercury downloaded. Your settings, chats, memory and sign-ins stay in the folder `~/.quicksilver`. On Windows, the folder is `%LOCALAPPDATA%\Quicksilver`. The last lines give the size of that folder and the command that removes it.

To remove your settings, chats, memory and sign-ins at the same time, run `mercury install --uninstall --all`. Mercury first shows each folder that it removes, and asks you. If you have more than one profile, this removes all of them.

To remove only a second profile, use the command of that profile, for example `mercury2 install --uninstall --all`. Mercury and the other profiles stay.

CAUTION: If you want to keep your chats, do not use `--all`. Do not delete that folder. You cannot get them back.

If you installed Mercury with `npm`, `bun` or Homebrew, their `mercury` command stays, and it installs Mercury again when you run it. The last line gives the command that removes it. If `mise` or `nix` installed Mercury, the last line gives the command that removes it.

On macOS and Linux, two small items stay after that. You can also delete them:

- The `PATH` line in the startup file of your shell. It ends with `# quicksilver-managed-path`. For fish, it is the file `~/.config/fish/conf.d/quicksilver.fish`.
- An empty file in your home folder. Its name starts with `.quicksilver-locks-`.

## When something goes wrong

**`mercury: command not found`.** Open a new terminal. If the terminal still does not find the command, add its folder to your `PATH`. On macOS and Linux, the line is `export PATH="$HOME/.local/bin:$PATH"`.

**`mercury` `is not recognized` (Windows).** Close the terminal. Then open a new terminal. If it still does not find the command, add the folder `%LOCALAPPDATA%\Quicksilver\bin` to the `Path` of your user. To start Mercury without that, use `& "$env:LOCALAPPDATA\Quicksilver\bin\mercury.cmd"` in PowerShell.

**A different version starts.** A second `mercury` is before this one on your `PATH`. Run `mercury update --status`: the line `stable command` shows the one that the installer made. `mercury health` also tells you about it.

**Homebrew says `Refusing to load formula` and `from untrusted tap`.** Run `brew trust --formula Whq02/mercury/mercury`. Then run your command again.

**`checksum mismatch`.** The downloaded file is not the file that the release lists, and nothing is installed. Run the installer again.

**`install refused at verify`.** The Mercury key did not sign this payload. Your active version does not change. Download the release again. Do not use `--allow-unsigned` for a file that you did not build.

**`still runs` (Windows).** A window of the version that the command must replace is open. Close all windows of that version. Then run your command again. If you see the message again, run `mercury daemon stop`, which stops all sessions. Your active version does not change.

**`another install/update is already running`.** Wait until the other command stops. Then run your command again.

**`GitHub could not be reached for the release listing`.** Check your network and your proxy, and run `mercury update` again. Your active version does not change.

**`Mercury could not finish copying your 1.1 chats and memory`.** Mercury starts, but chats of 1.1 can be absent. The files in `~/.mercury` do not change. If the line says `The disk is full`, make space on the disk. Then start Mercury again.

**The new version does not start.** Mercury starts each new version one time before it uses it. If that start fails, the old version stays active. You can also run the installer again.

# Build Mercury from source

<!-- answers: how to build Mercury from its source on macOS, Linux and Windows, how to start or install your own build, and how to update a source build. -->

You do not need a source build to use Mercury. [Install](INSTALL.md) gives the release. Make a source build to read or change the program.

The source is at https://github.com/Whq02/MercuryCLI. Mercury is written in Quicksilver, a language that the same repository contains. You do not install a compiler, Node or a package manager. The command makes its own compiler first.

## Build it

On macOS or Linux:

```sh
git clone https://github.com/Whq02/MercuryCLI
cd MercuryCLI
./build
```

On Windows, in PowerShell or the Command Prompt:

```bat
git clone https://github.com/Whq02/MercuryCLI
cd MercuryCLI
build.cmd
```

The first time, the command downloads approximately 300 MB of tools, for example Node, Python and the debuggers. These go into `.mercury/bin/vendor` in the repository. If a tool does not arrive, Mercury downloads it when it needs it.

The last line that it prints is the path of the program: `.mercury/bin/quicksilver`, or `.mercury\bin\quicksilver.exe` on Windows.

## Start your build

Start the program with its path. Go to a project folder first:

```sh
~/MercuryCLI/.mercury/bin/quicksilver
```

A source build has the name `quicksilver`, and its messages use that name. It is the same program as `mercury`. It uses the same home folder, `~/.quicksilver`, so it shows the same settings, sign-ins and sessions.

## Use your build from each folder

Run `./build deploy`. It builds, copies the program into your home folder and prints the path of the command, `~/.quicksilver/bin/quicksilver`. Add the folder `~/.quicksilver/bin` to your `PATH`.

`mercury install` refuses this program, because it installs only a signed release.

## Update your build

Run `git pull` in the repository. Then build it again, with `./build` or `./build deploy`. `mercury update` does not change a source build. It answers `rebuild it from new source with ./build`.

## Other forms of the build

| Command | What it does |
| --- | --- |
| `./build check` | Examines the source and writes no program. If it prints nothing, it found no error. |
| `./build --target linux-arm64` | Builds for a different system, in place of the program in `.mercury/bin`. The names are `macos-arm64`, `macos-x86-64`, `linux-x86-64`, `linux-arm64`, `windows-x86-64` and `windows-arm64`. |
| `./build ready FOLDER URL` | Builds the archives of a release for all six systems into `FOLDER`. |

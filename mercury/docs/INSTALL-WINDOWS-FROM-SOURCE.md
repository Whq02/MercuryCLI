# Mercury on Windows: install from source

The release route on Windows is one line in PowerShell 7 (`irm … | iex` in the
README's Install section) and needs Git and nothing else.

This page is the other route: building Quicksilver from source on a Windows
machine, for an agent (or a person) with a terminal. Do the steps in order.
Each step has a check: do not start the next step until the check passes. No
step needs administrator rights unless the installer that you pick asks for them.

---

## 1. Open PowerShell 7

Use Windows Terminal (or the VS Code integrated terminal) as the host, and run
PowerShell 7 (`pwsh`) in it, not `cmd.exe` or Windows PowerShell 5. Every
command below is PowerShell 7.

Check:

```powershell
$PSVersionTable.PSVersion
```

The version must start with `7`. If it starts with `5`, install PowerShell 7:

```powershell
winget install --id Microsoft.PowerShell --source winget
```

Then close the terminal, open PowerShell 7 and do the check again.

## 2. Install Git

Check:

```powershell
git --version
```

If that shows a version, go to step 3. If the command is not recognised:

```powershell
winget install --id Git.Git --source winget
```

Close the terminal, open a new one and do the check again. Git for Windows also
installs `bash.exe`. The Bash tool runs in a bash 5: the bash of the machine when
it is one, else the bash that the release carries.

## 3. Get the source

In the command below, `SOURCE` is the repository address that the release names.

```powershell
git clone SOURCE quicksilver
cd quicksilver
```

Check: `Test-Path build.cmd` shows `True`.

## 4. Get a compiler

`build.cmd` needs `quick.exe`, the Quicksilver compiler. It uses
`.mercury\quick.exe` in the tree when `.mercury\quick.src` is beside it, else a
`quick.exe` in the tree or on `PATH`. A release has one compiler file for each
target: `quick-windows-x86-64.exe` and `quick-windows-arm64.exe`. Copy the file
for your machine into the tree as `quick.exe`.

Check:

```powershell
Test-Path quick.exe
```

## 5. Build

```powershell
.\build.cmd
```

The build makes `.mercury\quick.exe` from `compiler\`, then builds
`.mercury\bin\quicksilver.exe` and the language server
`.mercury\bin\quickls.exe`, and shows the full path of the first one. A failed
step stops the build with a non-zero exit code.

Check:

```powershell
.mercury\bin\quicksilver.exe --version
```

## 6. Run

From a repository, start the program that the build made:

```powershell
& C:\path\to\quicksilver\.mercury\bin\quicksilver.exe
```

Quicksilver keeps its settings and sessions in `%LOCALAPPDATA%\Quicksilver`.
The build never writes there; the first run makes it.

To build again after a change to the source, run `.\build.cmd` again: it uses
the compiler from the previous build.

# Mercury changelog

## 2.0.3
- After you make a Git repository during a chat, a crewmate gets its own worktree in each folder of that repository.
- The chat can move a crewmate out of its worktree with the next task, and Mercury tells them first where the crewmate can write.
- After you sign in to another account, only the crewmates that wait for that provider continue, and the other crewmates keep their wait.
- For a crewmate with its own worktree, Mercury tells you only what it refuses: changes in the other worktrees of the repository.
- In Flow mode, after a `cd` into a folder in quotation marks, Mercury asks only about files that the command can change.
- In Flow mode and in Default mode, `echo` and `printf` can print text in quotation marks that names the folder of your sign-ins.
- For `echo` and `printf`, Mercury reads a word that has a variable or a command in it as before.
- Mercury no longer keeps chat messages as rules or sends saved rules with each request.
- The chat guide and the language reference no longer describe the removed rules command.
- Mercury builds on Windows from a default copy of the Git repository.
- When you write while the agent works, Mercury sends your words to the model and adds no instructions.
- Memory is off until you type `/memory on`, your stored memory stays, and the agent can search your earlier chats while memory is off.
- When the board cannot resume a crewmate, it no longer wakes the lead or adds a notice to the chat.
- When the model calls Answer with other tools, the turn ends immediately after their results are saved.
- The prompt line no longer shows text from your earlier prompts before you type or while you type.
- When the agent reads a long file, a local import no longer hides the methods it asked for.
- When Mercury copies chats from 1.1, it tells you how many did not move before.
- `/exit`, `/restart`, `mercury daemon stop` and the last closed window stop a chat with all that it started, and it stays stopped.
- `mercury daemon stop` also stops Mercury when you run it from a chat.
- `/restart` in a chat that has not started opens a new chat in the installed version, and the command list tells all that `/restart` stops.
- After Mercury starts again, a chat does not tell you a second time that the API removed part of an earlier reply.
- A compaction writes a plain summary, no longer repeats your first message, and keeps the chat as it was if the summary fails.
- When a window tells you to close it after you update Mercury, the chat and its crewmates continue after you open the chat again.
- When no other crewmate can wake a parked seat, Mercury tells the lead once and skips old waits.
- When you sign in to another provider, a crewmate that uses a key from your shell keeps its wait.
- `/restart` in a chat without a prompt opens a new chat in the installed version, or tells you that there is nothing to restart.
- After you change a setting, the next prompt in a chat uses the new setting, also when you send it immediately.

## 2.0.2
- Use `/wish` to tell Mercury what to change in Mercury itself. It shows you the change and builds a new version on your computer.
- Press `ctrl+x u` or type `/undo` to take back your last prompt and its changes to your files.
- `Undo the rewind` in `/rewind` puts back the files and the chat.
- Run `mercury update` in a terminal. Your open chats and their crewmates move to the new version between steps.
- Mercury has separate archives for the program and its tools. When you update, Mercury can use the tools that you already have.
- To go back, run `mercury update --rollback`. On Windows, the agent finishes its turn before the chat goes back to 2.0.1.
- In Sovereign mode, the wards of Mercury do not apply. The protection of key files does not apply outside the folder with your Mercury sign-ins and API keys.
- While you type a prompt that you sent before, Mercury can show the rest of it. Press `tab` to take the words. `Enter` sends only what you type.
- Use `/btw` to ask a question while the agent works. The answer stays out of the conversation.
- In `mercury -r`, each chat that your search finds shows the line with your words.
- A long chat opens faster.
- Mercury reads project instructions in `MERCURY.md` or `AGENTS.md` when you start a chat.
- Send a crewmate to a Mac that you saved with `mercury host add`. You get its changes in your project.
- With a Claude model, a crewmate can cost less. In `/caching`, you can see how long a provider keeps a prompt and what it costs.
- Your phone shows your chats faster and uses less data. You can send a message while the agent runs a command.
- While the agent writes an answer, your message and its `Send now` button stay on the screen of your phone.
- When you sign in with ChatGPT, you can ask more questions about a picture that the agent read.
- A chat with Claude can continue after a code cell gives the agent a JPEG picture.
- Describe the code in your own words. The agent can find the functions that do that work in one step.
- `Grep` and `Glob` find files when the folder name has `[` and `]`, for example `[slug]`.

## 2.0.1
- The list of chats opens quickly in a project that has many chats.
- A model that the provider did not find one time is in `/model` again after one hour. `mercury health --fix` removes the refusal at any time.
- `npm`, `bun`, `mise` and Homebrew install Mercury 2.0. If you have Mercury 1.1 from Homebrew or npm, `brew upgrade` or `npm update -g` installs 2.0 and does not ask first. The folder of 1.1 stays on your computer.

## 2.0.0
- If `~/.mercury` is a `symlink`, your settings and sign-ins move. Your chats and memory stay in 1.1. Mercury 2.0 tells you this at each start.
- After you go back to 1.1, end each chat with `/exit` or `ctrl+c`. If you close the terminal window, the new turns of that chat stay in 1.1. Mercury 2.0 then shows `1 change stayed in 1.1.`
- After you go back to 1.1, a setting that you change with `/config` stays in 1.1. Set it in 2.0 again.
- If 2.0 says at every start that a project's chats stayed in 1.1, or that it could not finish copying, make that folder under `~/.mercury/projects` readable and start 2.0 again. Set again in 2.0 anything you changed in 1.1 in the meantime. A chat made in 1.1 in the meantime stays readable there (in its project folder: `mercury -r`).

## 1.1.11
- Added the question "Move to the new Mercury?". Once the new Mercury is published, a start of `mercury` in a terminal asks it. Yes downloads the new Mercury, installs it and closes the window: the next `mercury` is the new Mercury. Later asks again at the next start. No stays on 1.1.11 and does not ask again. The mark starts on Later. An Enter in the question's first second answers nothing: the line "Are you sure?" appears under Later, and the next Enter takes the marked row.
- Close other Mercury windows before you answer Yes. The move ends the daemon of this line, so a turn that is at work in another window is cut; the question says so when one is working.
- Mercury looks for the new Mercury once a day, behind the first screen, and the next start asks. No start waits for the network. A start with a prompt (`mercury "…"`) does not ask. A command with no person at it (`mercury run`, a script) never asks and never moves. Set `MERCURY_UPDATE_NOTICE=0` and Mercury neither looks nor asks.
- Changed `mercury update`. It moves this install to the new Mercury and asks nothing, also after No. It does not start from a shell inside a Mercury session, because the move ends the daemon that runs that session: run it from a plain shell.
- The move is the same for every installation method (the install scripts, npm, bun, mise and Homebrew): Mercury downloads the new Mercury's archive, checks it against `SHA256SUMS.txt` and against its signature by the Mercury release key, runs its installer and ends the background daemon of this line. An archive without that signature stops the move before anything is unpacked. Nix owns a Nix install: `mercury update` says what to change there.
- Every profile moves with the first Yes. After the move `mercury2` and your other profile commands start the new Mercury, each with its own settings and sign-ins. If the new Mercury on your machine cannot take the other profiles yet, the move names the commands that stay on Mercury 1.1.11, and each of those profiles asks its own question when the new Mercury can take it.
- A home in a folder of your own does not move yet. That is a home that `MERCURY_HOME` names, or that `MERCURY_CONFIG_DIR` names when it is not `~/.mercury`, `~/.mercury` with a number (`~/.mercury2`) or `~/.mercury` with a name (`~/.mercury-work`). No start asks there, and `mercury update` says that the home stays on Mercury 1.1.11. It moves when a new Mercury on your machine can take it over.
- Schedules do not move. A schedule of Mercury 1.1.11 does not run after the move, because the move ends the daemon that runs it. The question and `mercury update` say how many will not run; `/schedule` lists them. They stay in your 1.1 home. After the way back Mercury 1.1.11 runs them again: a run whose time passed less than six hours before runs once, late, and an older one is recorded as missed.
- The move says what holds when it ends. When it stops, it names the step and says what `mercury` starts now. When the new Mercury's installer ends with an error after its command is in place (a full disk, for example), the move is done all the same: Mercury ends the old daemon, moves the phone door and says that `mercury update` finishes the install.
- ctrl+c twice stops the move until the archive is unpacked. While the new Mercury's installer runs, ctrl+c does not stop it, in the question and in `mercury update`; an installer that runs for 15 minutes is ended with everything that it started. When the terminal is closed during the move, Mercury removes what the move left. If the new Mercury's command is in place by then, its installer goes on to its end, Mercury ends the old daemon, and the next `mercury` is the new Mercury. On Windows the installer shares the terminal of `mercury update`, so a ctrl+c there or a closed window ends it too: the move then says that `mercury update` finishes the install.
- A move that is cut (the power, a kill) leaves a folder `.port-over-…` in `~/.mercury/versions`. The next start of Mercury 1.1.11 removes it, and so does the next move. When the cut came after the new Mercury was in place, remove the folder by hand.
- After the move the `mercury` command starts the new Mercury. On Windows the new Mercury's command has a folder of its own; the old folder keeps a `mercury.cmd`, for Git Bash a `mercury` and, where Mercury 1.1 had one, a `mercury.ps1`, and they start the new Mercury, in a terminal that was open during the move and in a new one. The npm launcher starts the new Mercury too. A Homebrew install keeps its 1.1.11, which hands every start over to the new Mercury. Remove them with `npm uninstall -g mercury-tech-cli` or `brew uninstall mercury` when you like.
- The new Mercury takes over your settings and sign-ins on its first start, and your chats and memory when it carries them: the line after the move says which. A phone door that was on opens again on the same port, and a paired phone stays paired.
- Changed `mercury update --check`. It says whether the new Mercury is published. Until it is, `mercury update` says so and changes nothing, and no start asks.
- To go back, run `~/.mercury/versions/1.1.11/mercury install --force` (on Windows, `%USERPROFILE%\.mercury\versions\1.1.11\mercury.cmd install --force`); `mercury update --help` shows the command for your machine. It needs no program of the new Mercury. It ends the new Mercury's background daemon and makes `mercury` 1.1.11 again; on Windows it also sets the new Mercury's two launchers aside as `.bak` files. With Homebrew or npm, remove `~/.mercury/new-mercury.json` and `~/.local/bin/mercury` instead. Mercury 1.1.11 then asks again at its next start: answer No to stay. Do not run `mercury update` there again: it moves you over again. On macOS and Linux an older version that is still in that folder can be put back with the same command by its own path; run `mercury daemon stop` first, because only 1.1.11 ends the new Mercury's daemon.
- The move writes one file into your 1.1 home, `~/.mercury/new-mercury.json` (your answer, and where the new Mercury is); nothing else in that home changes. The new Mercury's installer can add its folder to your PATH in your shell's startup file.
- When a newer release of this line is listed, `mercury update` installs it and does not move, and no start asks until it is installed.
- The voice model now comes from Mercury's own copy on GitHub first and from Hugging Face second.
- On Linux and macOS, mercury update and Yes need tar and gzip on PATH, not curl or git.

# QUICKSILVER-REAL-USER-WINDOWS — results from the Windows box

## Restatement (QS-WIN SUBMIT 0, 2026-12-20T15:25Z)

The owner wants to release Quicksilver Mercury, which is Mercury rewritten in its own language, in place of today's Mercury. On Windows it has only had one smoke test, in a guest.

**My job.**
- **Build:** build it cold from a fresh clone of the private tree, as a stranger would. Do it again from a second clone under a path longer than 150 characters with a space in it.
- **Live in it:** use it on this real Windows machine as my working harness on a real repository, end to end, as a real user would. Today's installed Mercury stays beside it as the standard: today's running screen.
- **Walk the floor:**
  - every slash command and every tool;
  - a user's day;
  - the owner's own rules;
  - every Windows terminal;
  - the machine's numbers beside today's;
  - a local model.
- **Report:** send each fault to the mini the minute I find it, one commit each, so lanes there can fix it while I go on. When a TIP names a fixed main, I pull, rebuild and run that row again.

**What I keep to.**
- Ours keeps its own home. Today's Mercury, its daemon and its settings stay exactly as they are.
- No product code changes from this box, and nothing pushed to the quicksilver repository.
- Every model turn uses the owner's login already on this machine. If ours asks to sign in, that is a fault.
- I never ask the owner for anything.

## The box

- **Windows:** Windows 10 Pro 22H2, build 19045.6466.
  - `ver`: `Microsoft Windows [Version 10.0.19045.6466]`
  - `[System.Environment]::OSVersion`: `Microsoft Windows NT 10.0.19045.0`
- **Processor:** Intel Core i7-4720HQ at 2.60 GHz, 4 cores and 8 logical processors, x64 (AMD64).
- **Memory:** 15.9 GB physical.
- **Build wall time:** no build of ours passes yet.
  - From a fresh clone with nothing handed to it: cmd 0.4 s, PowerShell 7 0.6 s, Windows PowerShell 5.1 0.4 s, each exit 1 with nothing built (F1).
  - With the stand-in of TIP 39r205 at its own commit: cmd 12.2 s, PowerShell 7 10.9 s, Windows PowerShell 5.1 11.3 s, each exit 1 when the climb fails (F3).
- **Ours for the rows:** TIP 39r208's `quicksilver.exe` (main `505baced2`, 143,258,388 bytes, not signed). Unpacked with Expand-Archive from the field channel, it carries no mark of the web.
- **First launch of ours:** 3.2 s, all of it the sign-in copy of F5; after that, 0.17 s. Defender's real-time protection is on, and it logged nothing for the first launch.

## Findings

### F1 · QS-WIN SUBMIT 1 · 2026-12-20T15:30Z: build.cmd cannot build a fresh clone on Windows, because there is no quick.exe and no Windows seed

- **What I did:**
  - Cloned github.com/account/quicksilver fresh, branch main at `68968a990` ("Land B20's lane at d277f233e"), into a folder of its own. The clone took 56 s: 4,410 files, 112 MB of `.git`.
  - Ran `build.cmd` in the clone from cmd.exe, then `.\build.cmd` from PowerShell 7.6.4, then again from Windows PowerShell 5.1.
  - Each ran with a user's own environment (the harness's own `NoDefaultCurrentDirectoryInExePath` removed) and its output captured.
- **What ours did:** the same in all three, at 15:30:26Z, 15:30:27Z and 15:30:28Z:
  ```
  'quick.exe' is not recognized as an internal or external command,
  operable program or batch file.
  ```
  - Exit 1 after 0.4, 0.6 and 0.4 s; peak memory is only the shell's own.
  - `.mercury\bin` was made, and it stays empty.
- **Why:**
  - `build.cmd` sets `quick=quick.exe`. It uses `.mercury\quick.exe` only when the tree already holds both `.mercury\quick.exe` and `.mercury\quick.src\main.qk`, and a fresh clone holds neither.
  - The tree has no `.exe` at all (`git ls-files`), and there is none on PATH.
  - The POSIX `./build` falls back to `seed/build`, but `seed/build` serves only macOS arm64, Linux arm64 and Linux x86-64; Windows has no seed. LANGUAGE.md:263 states it: `build.cmd` takes "a `quick.exe` in the tree or on `PATH`".
  - Nothing in the tree tells a Windows stranger where to get one, so the first step fails for every Windows user who clones the tree.
- **What today's does:** today's tree builds from a fresh clone with a public toolchain. It needs nothing built from its own tree first.
- **The build:** `68968a990`. **Windows:** 10 Pro 22H2, build 19045.6466. **Shells:** cmd.exe, PowerShell 7.6.4 and Windows PowerShell 5.1. The failure is the shell's own command lookup, so the terminal window makes no difference.
- **Receipts:** `submit-1/build-{cmd,pwsh,powershell}.txt`, each with the command, the UTC start, the wall time, the exit code, the peak working set of the whole process tree and the last lines. The raw output is beside each.
- **What I do next (decision log, D2):** I go on with the newest `quick.exe` the field channel already carries, `field/artifacts/quicksilver-net/quick.exe` (589,824 bytes, from TIP 39r144 on 16 Dec). I put it on PATH as a stranger handed a compiler would, and say whether it can build this main. A Windows seed, or a published `quick.exe` named in the tree, would close F1.

### F2 · QS-WIN SUBMIT 2 · 2026-12-20T15:44Z: no Windows compiler on hand reaches main, so F1 still holds the whole walk

- **Step 1, the channel's newest Windows compiler:** I put `field/artifacts/quicksilver-net/quick.exe` (16 Dec, 589,824 bytes) on PATH and ran `build.cmd` from cmd in the fresh clone at 15:32:04Z. Exit 1 in 0.4 s:
  ```
  compiler\rt_arena.qk: rt_ names belong to the runtime; rename the file
  ```
- **Step 2, carrying it forward the way build.cmd does:** I put it in a scratch clone as `.mercury\quick.exe`, with the sources it came from as `.mercury\quick.src`. Exit 1 in 1 s:
  ```
  .mercury\quick.src\layout.qk: differs from the trusted compiler/layout.qk; rename it or run quick from its tree
  ```
- **Step 3, finding its commit:** its 85 sources match main's tree exactly at `76da50f01` (16 Dec 01:53Z), which predates build.cmd (first added at `17638de31`, 17 Dec 17:29Z). At that commit it builds itself in 5.2 s with `--target windows-x86-64`. Without the flag it builds Mach-O arm64, whatever the host.
- **Step 4, climbing from there:** a binary-search climb along main's 5,290 first-parent commits finds no step it can take, not even one commit:
  - `68968a990` (main) and every midpoint down to commit 661 stop on `compiler/rt_arena.qk: rt_ names belong to the runtime; rename the file`;
  - commits 330 down to 10 stop on `compiler/rt_codec.qk: …` in the same words;
  - commits 5, 2 and 1 (`add2c6d5f`) stop on `compiler/json.qk:15:10: remove unused function parse`.
- **Why it cannot be climbed:** between `76da50f01` and main the tree adds 23 runtime units, changes `layout.qk` 113 times and `inputs.qk` 78 times. On macOS and Linux the seed rebuilds past every such step; on Windows nothing does.
- **What today's does:** see F1. Today's tree builds from a fresh clone with a public toolchain.
- **What would let me go on:** a `quick.exe` of main for `windows-x86-64`, cross-built on a Mac (`quick --target windows-x86-64 quick.exe compiler/*.qk` in the tree), put in the field channel, with its commit named in a TIP. With it I put it on PATH and do the cold `build.cmd` from cmd and PowerShell as the task asks, then the walk. A Windows seed, or a published `quick.exe` named in the tree, closes F1 for every stranger.
- **Until then:** I do the rows on today's side that need no build of ours: today's slash commands and tools, today's numbers on this machine, and today's screen in every terminal. I also make a real repository ready for the walk.
- **Receipts:** `submit-2/build-cmd-net-quick.txt`, `submit-2/climb-cmd.txt`, `submit-2/climb.log`.

### F3 · QS-WIN SUBMIT 3 · 2026-12-20T16:00Z: the stand-in quick.exe of TIP 39r205 does not build main, and at its own commit the builder's climb fails with "the compiler built by itself differs"

- **What I did:**
  - Pulled the field channel and checked the sha256 of `field/artifacts/quicksilver-quick-x64/quick.exe`: `8fc2c8a9…a6bf`, the same as SHA256SUMS. I put it alone in a folder of its own, first on PATH, and deleted the 16 Dec compiler.
  - Cloned main fresh at `505baced2` (15:50:01Z, "Land B20's lane at 78f80db3a"). The clone took 150 s.
  - Ran `build.cmd` from cmd, then `.\build.cmd` from PowerShell 7.6.4 and from Windows PowerShell 5.1, each with a user's environment and a clean tree.
- **What ours did at main:** all three exit 1 at once, in 3.1, 0.7 and 0.7 s, with nothing built:
  ```
  compiler\rt_fault.qk: differs from the trusted compiler/rt_fault.qk; rename it or rebuild quick from the matching source tree
  ```
  - It fails the same way at `50feeacc6`, main at 15:32:47Z, in 0.4 s.
- **Why at main:** the stand-in is not main of 15:33Z.
  - Its runtime units match main's tree only up to `6f484411f` (15:11:49Z, "Land B20's lane at 295bfb697"). All 52 `compiler/rt_*.qk` files of that commit are inside the stand-in, word for word.
  - From `7be5cb71f` (15:17:12Z), main's `rt_safeopen.qk` is not in it. From `bb423d853` (15:24:41Z, landing `646778ec1`), `rt_fault.qk`, `rt_linux.qk`, `rt_macos.qk` and `rt_windows.qk` are not in it either. So the trust check refuses every main since 15:17Z.
- **What ours did at the stand-in's own commit, `6f484411f`:** I checked that commit out in the same clone, cleaned it, and ran the same three shells.
  - `.mercury\bin\builder.exe` is built (5,038,220 bytes). Then the build exits 1 after 12.2 s from cmd, 10.9 s from PowerShell 7 and 11.3 s from Windows PowerShell 5.1. The peak working set of the whole tree is 270, 351 and 368 MB. No `quicksilver.exe` is made:
  ```
  stack: native 8323072 bytes (checked recursion), job 0 bytes
  stack: native 8323072 bytes (checked recursion), job 0 bytes
  stack: native 8323072 bytes (checked recursion), job 0 bytes
  stack: native 8323072 bytes (checked recursion), job 0 bytes
  the compiler built by itself differs from the one that built it
  ```
  - The message comes from `climb()` in `library/builder.qk:294`. The bridge's hybrid `h1` builds `g1`, `g1` builds `g2`, and `g1` and `g2` differ. The climb then clears `.mercury\climb`, so the two images are gone.
- **The compiler alone reaches its fixpoint in one step.** In a scratch checkout of `6f484411f`, I ran `quick --target windows-x86-64 <out>.exe compiler/*.qk`:
  - The stand-in builds `a.exe` twice, with the same bytes both times.
  - `a.exe` builds `c.exe`, the same bytes as `a.exe`, and `c.exe` builds `d.exe`, the same again.
  - So a plain self-build on Windows is stable at once. The difference comes from the builder's hybrid path, not from the compiler.
  - The stand-in and `a.exe` are both 4,505,452 bytes and differ in 8 bytes, in 3 places: a 64-bit value just before the embedded list of compiler sources, and two short values after it. So the stand-in was built from a slightly different tree, or on another host.
- **Also seen:** every compile prints `stack: native 8323072 bytes (checked recursion), job 0 bytes` to stderr, four times in each build.cmd run here. If it is still there once a build passes, I report it on its own.
- **What today's does:** today's tree builds from a fresh clone with a public toolchain.
- **The build:** `505baced2`, `50feeacc6` and `6f484411f`. **Windows:** 10 Pro 22H2, build 19045.6466. **Shells:** cmd.exe, PowerShell 7.6.4 and Windows PowerShell 5.1, each started as a user types it.
- **What would let me go on:** either of these:
  - a stand-in cut from main's own tree, with its commit named;
  - a builder whose climb passes on Windows from the stand-in's commit.
- **What I do next (decision log, D5):** I try the road build.cmd offers for a carried compiler, in a second clone of main. The stand-in goes in as `.mercury\quick.exe`, with its own sources (`6f484411f`'s `compiler/*.qk`) as `.mercury\quick.src`. It is a workaround, not a pass, since a stranger has neither.
- **Receipts:**
  - `submit-3/build-{cmd,pwsh,powershell}.txt` at main;
  - `submit-3/build-cmd-at-50feeacc6.txt`;
  - `submit-3/build-{cmd,pwsh,powershell}-at-6f484411f.txt`;
  - `submit-3/fixpoint.txt`.
  - Each build receipt has its raw output beside it.

### F4 · QS-WIN SUBMIT 4 · 2026-12-20T16:08Z: why the compiler does not rebuild itself byte for byte on Windows: every image it writes carries an address from inside the compiler that wrote it

This is the cause of the second half of SUBMIT 1, as TIP 39r208 puts it ("a compiler that does not rebuild itself byte for byte on windows"). I found it before TIP 39r207 reached me.

- **What I did:** I ran build.cmd from cmd in a scratch clone at `6f484411f` with the stand-in first on PATH. A watcher kept copies of the climb's `h1.exe`, `g1.exe` and `g2.exe` before the builder deleted them. Its read handles allow deletion, so the build ran as before and failed as in F3, in 10.6 s.
- **What I found:**
  - `g1` and `g2` differ in 3 bytes, in one 64-bit value at file offset 4,305,704. It comes just after the "stack overflow" text and a 64-bit 81,326.
  - Read as an address in the compiler that wrote the image, the value lands at the same spot in both cases, 84,932 bytes before that compiler's end: `g1` points into `h1`, and `g2` points into `g1`.
  - So any two compilers of different sizes write images that differ there. The hybrid `h1` is 2,914,492 bytes and `g1` is 4,505,452, so the climb's check that `g1` equals `g2` (`library/builder.qk:294`) can never hold on Windows.
  - `g2` is already the fixpoint: it is byte-identical to the direct self-build of F3, and it builds `g3` identical to itself.
  - Programs carry it too. The builder written by `h1` and by `g1` differs in the same 3 bytes; written by `g1` and by `g2`, the same size, it is identical.
  - I did not test whether a program reads that value at run time. If it does, it reads from the writer's layout, not its own.
- **The carried road fails the same way at main:** in a second clone at `4cb6c5e0d` (16:01:33Z), I gave build.cmd the stand-in as `.mercury\quick.exe` with `6f484411f`'s `compiler/*.qk` as `.mercury\quick.src`. It exits 1 after 14.4 s, peak 275 MB, on the same line.
- **What would fix it:** the windows-x86-64 writer storing the image's own address there. That would also make Windows builds reproducible. Short of that, the climb could compare `g2` with `g3`; here those two are equal.
- **Also seen:** images keep their source paths as given. build.cmd passes `library\builder.qk` where the builder passes `library/builder.qk`, so the same builder built both ways differs in 166 bytes, every one `/` against `\`.
- **The build:** `6f484411f`, and `4cb6c5e0d` for the carried road. **Windows:** 10 Pro 22H2, build 19045.6466. **Shell:** cmd.exe started as a user types it.
- **Receipts:** `submit-4/climb-images.txt` (sizes, sums, the bytes and the addresses), `submit-4/events.txt` (the build's file events), `submit-4/grab-climb.ps1` (the watcher), `submit-4/build-cmd-carried.txt` with its raw output. The images stay on the box.

### F5 · QS-WIN SUBMIT 5 · 2026-12-20T16:12Z: the first `quicksilver --version` silently copies the owner's sign-ins and secrets from today's home into a new home of ours

- **What I did:** I followed TIP 39r208. I checked both sums and ran Expand-Archive into a folder of its own, which took 0.6 s. The zip holds only `quicksilver.exe` (143,258,388 bytes, not signed). Then I ran `quicksilver.exe --version` from cmd three times, as a user checks what they unpacked.
- **What ours did:**
  - It printed `Mercury 2.0.0` and exited 0. The first launch took 3,179 ms; the next two took 168 and 171 ms.
  - In those 3 s it made `%LOCALAPPDATA%\Quicksilver`, which did not exist before, and copied 16 entries from today's home into it:
    - the ChatGPT subscription with its id, its refresh token and its shared copy;
    - the OpenRouter and Z.ai keys;
    - `openai-auth.json`, the sign-in ledger, and the sign-in refusals for Anthropic, OpenRouter and Z.ai;
    - `settings.json` and today's `.mercury.json` (927,322 bytes).
  - Nothing on screen said so. The only output was the version line.
  - Defender logged nothing in that window, so the first launch's 3 s is the copy, not a scan.
- **Why:** `takeOver()` in `mercury/boot/first-run/takeOver.qk` runs on any start while ours has no global file of its own. It does not check which command started it, so a print-and-exit flag does the whole migration.
- **What today's does:** today's 1.1.10 `mercury --version`, given an empty home of its own, writes nothing (155 ms). It says it has no managed install there.
- **What a user would expect:** `--version` prints and exits, touching nothing. The copy belongs to the first start of a session, where it can say what it carried over.
- **Today's own home** was unchanged before and after: its versions, settings, binary and daemon.
- **The build:** TIP 39r208's `quicksilver.exe`, main `505baced2`. **Windows:** 10 Pro 22H2, build 19045.6466. **Shell:** cmd.exe with a user's environment.
- **Receipts:** `submit-5/unpack.txt` (the sums, the unpacking, the three launches, Defender) and `submit-5/version-home.txt` (names and sizes in ours' home; nothing was opened).

### F6 · QS-WIN SUBMIT 6 · 2026-12-20T16:15Z: ours has no Godot or Aseprite tools, and its first start says so only in three cut-off warnings in jargon

- **What I did:** I started ours for the first time in a maximised conhost window, with PowerShell 7 in the repository, by its full path at 16:13:25Z. Its first screen is "Workspace trust", with "▸ 3 boot notes" below the dialog. I clicked the notes open.
- **What ours showed:** three warnings, each cut off at the dialog's edge, with no way to read the rest:
  ```
  ▲ boot-env refused MERCURY_GODOT — not a startup-menu row (anti-smuggling: unregistered keys ar…
  ▲ boot-env refused MERCURY_GODOT_TOOLS — not a startup-menu row (anti-smuggling: unregistered k…
  ▲ boot-env refused MERCURY_ASEPRITE — not a startup-menu row (anti-smuggling: unregistered keys…
  ```
  - The whole line, from the source, is "not a startup-menu row (anti-smuggling: unregistered keys are never applied) · <the file's path>". The dialog keeps its width in a maximised window, so the path never shows.
- **Why:**
  - Ours has no `boot-env.json` of its own, so it reads today's (`bootEnvReadPath`, `mercury/platform/substrate/startupMenu.qk:319`).
  - Today's file holds the owner's boot-menu choices for the Godot and Aseprite tools, and ours has no row for them.
  - The three names appear nowhere in ours' tree, and no file under `mercury/` names Godot or Aseprite. So the owner's Godot editor control, its GDScript language server and debugger, and the Aseprite tool do not come over.
- **What today's does:** today's 1.1.10 on this box applies these three keys at every start. This session's own tools include the Godot editor control, the GDScript language server and debugger, and the Aseprite tool.
- **What a user would need:** the tools in ours. Short of that, one plain line at the first start, saying that ours has no Godot or Aseprite tools and that today's settings for them stay behind.
- **The build:** TIP 39r208's `quicksilver.exe`, main `505baced2`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4.
- **Receipts:** `submit-6/ours-first-run-2-boot-notes.png` (the screen) and `submit-6/ours-first-run-2-boot-notes-zoom.png` (the dialog at full size).

### F7 · QS-WIN SUBMIT 7 · 2026-12-20T16:21Z: ours does not find the owner's Anthropic login, which today's uses on this box

- **What I did:** I set ours' home aside (D8) and started ours in a maximised conhost window with PowerShell 7, in the repository. I trusted the folder, chose New Session, then opened `/logins` to look and chose nothing.
- **What ours did:**
  - The session screen says "○ no Anthropic account · /logins connects, or / for commands", and the usage panel says "not connected".
  - In `/logins`, the line "Anthropic — Claude subscription or API key" shows no account.
  - From today's home ours did find the owner's OpenAI (ChatGPT subscription), OpenRouter and Z.AI logins.
- **What today's does:** today's 1.1.10 on this box runs Opus 5.5 on the owner's Anthropic login. Every turn of this field session carries Anthropic's own message ids.
  - `ANTHROPIC_API_KEY` is in neither the user nor the machine environment, and the Windows Credential Manager has no entry for it. So today's keeps the login in its own home.
  - Today's and ours' `settings.json` hold the same four keys, so nothing was dropped there.
- **Where ours looks:** only `<home>\.mercury\.credentials.json` (`claudeAiOauth`) and `.provider-secrets.json` (`…ApiKey`), in `takeOver.qk`.
  - Today's writes its store under `getAuthConfigHomeDir()`, which is the auth scope when one is set (`src/utils/envUtils.ts:52`). `/logins` labels the owner's other keys "auth-scoped".
  - I could not open the credential files: this harness refuses commands that name them. So I cannot say which of the two ours misses.
- **Bringing it over (TIP 39r189):** ours offers two roads, a browser sign-in for the Claude subscription or pasting an API key.
  - The owner's standing rule on this box bars me from driving his logins and browser sign-ins, and I have no key to paste.
  - So the rows that need Anthropic wait. I go on with the owner's logins ours did find.
- **The build:** TIP 39r208's `quicksilver.exe`, main `505baced2`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4.
- **Receipts:** `submit-7/ours-first-run-4-session-no-anthropic.png`, `submit-7/ours-first-run-5-logins-redacted.png` (the account's address blacked out) and `submit-7/anthropic.txt`.

### F8 · QS-WIN SUBMIT 8 · 2026-12-20T16:22Z: with no Anthropic account, ours moves the session to another provider's model by itself, at max effort, and says nothing

- **What I did:** the same first session as F7. I chose New Session at 16:16:21Z, and my only input after it was `/logins` at 16:17:14Z.
- **What ours did:**
  - The session opened on "Opus 5.5", the owner's model, carried from today's settings (`engine.model` `claude-opus-5-5`, effort max).
  - Ours' own session facts, written at 16:16:24.667Z, already hold `model/setting = glm-5.4` and `effort = max`. By my next look the screen showed "glm-5.4" too, with the usage panel on the owner's Z.AI key. No prompt had been sent.
  - Nothing said so:
    - The header and the status line still say "no Anthropic account".
    - The hint under the composer says "No Anthropic account for the current model · /model switches to a connected provider", though the current model was already glm-5.4 on a connected provider.
  - The owner's settings still say `claude-opus-5-5`, so the switch lives in the session alone.
- **Why it matters:** the next prompt a user types goes to a provider and a key they did not pick, at max effort.
- **What today's does:** today's keeps the model the user chose. This field session has run Opus 5.5 on it since 14 Dec. When it is not signed in, today's says "not signed in · /logins · choose a model" and switches nothing.
- **What a user would expect:** ours keeps the chosen model and says plainly that it has no account for it, or asks before it moves to another provider.
- **The build:** TIP 39r208's `quicksilver.exe`, main `505baced2`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4.
- **Receipts:** `submit-8/ours-first-run-4-session-no-anthropic.png` (Opus 5.5 at the start), `submit-8/ours-first-run-6-after-logins.png` (glm-5.4 and the hints) and `submit-8/model-switch.txt` (the timeline from ours' own records).

### F9 · QS-WIN SUBMIT 9 · 2026-12-20T16:37Z: in ours a shell command (`!`) shows twice in the chat, the second time without its output; today's shows it once

- **What I did:** conhost with PowerShell 7, maximised, in the repository. In ours I typed `!`, which turns the composer yellow with the hint "! for shell mode", then `git log --oneline -3` and Enter, at 16:32:16Z. In today's, in the same shell at the same window size, the same at 16:33:18Z.
- **What ours showed** (the user name blacked out in the capture):
  ```
  16:32:16 [user] ! git log --oneline -3
    └ 38a26e6 Merge pull request #1403 from pochmann/patch-17
      25c42bc Faster locate() for window_size=1
      a54fa18 Merge pull request #1401 from more-itertools/issue-1360-stagger
    └ exit 0 · 341ms
  16:32:16 [user] ! git log --oneline -3
  ```
  - Ours' own transcript holds the command once: one input, one output, one turn. So the second line exists only on the screen.
- **What today's showed:** the line once, with its output and "exit 0 · 1.6s".
- **The build:** TIP 39r208's `quicksilver.exe`, main `505baced2`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4.
- **Receipts:** `terminals/conhost-pwsh7/ours-2-chat-shell-turn.png` and `terminals/conhost-pwsh7/today-2-chat-shell-turn.png`. The folder also holds the row's other captures for both products: the first screen, the `/model` popup and the footer.

### F10 · QS-WIN SUBMIT 10 · 2026-12-20T16:49Z: in conhost ours draws empty boxes where its marks go and never says why; today's warns that the window cannot show the design

- **What I did:** opened both products in conhost with PowerShell 7, maximised, in the repository, with the console's default font, which this box has never changed. I looked at the session screen, the chat and the footer of each.
- **What ours showed:** every mark outside the font is an empty box with nothing said about it.
  - That covers the mark before each prompt in the chat, before "sovereign mode on", in the composer, before each panel name and before `master`.
  - The braille orbit of a running turn is a box too ("⍰ Swerving… (↓ 0)"). Only the window's title bar, which Windows draws in its own font, shows the ◆ and the orbit.
  - The box lines, ▸ ▾ and ━ draw, and so do the colours.
- **What today's showed:** the same empty boxes for the same kinds of marks, and a line under the composer that says so: "This window cannot show Mercury the way it is designed: the screen will not be the complete design · /health".
- **What a user needs:** ours to say the same, so that a box reads as the window's limit and not as ours being broken.
- **The build:** TIP 39r208's `quicksilver.exe`, main `505baced2`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4, default console font.
- **Receipts:** `terminals/conhost-pwsh7/ours-8-marks-footer-zoom.png` and `terminals/conhost-pwsh7/today-8-marks-footer-zoom.png` (the footers, enlarged), with `ours-1c-session-screen.png` and `today-1b-session-screen.png` (whole screens) beside them.

### F11 · QS-WIN SUBMIT 11 · 2026-12-20T16:49Z: after a kill, ours gives the console back whole and today's leaves its last frame with the prompt inside it (ours is the better one)

TIP 39r214 asks for every difference between ours and today's in the same shell, so this one goes in too, though here ours does better.

- **What I did:** conhost with PowerShell 7, maximised, in the repository. In each product I started a new session, then force-stopped the program the window's shell had started, as Task Manager's End task does. Ours was stopped at 16:44:54.904Z, today's at 16:47:27.192Z, by `kill-window-tui.ps1`, which touches only that window's own process tree.
- **What ours did:**
  - The console came back whole: the PowerShell prompt on the next line, on a clean screen.
  - 1.2 s later ours' daemon logged "the last window (pid 8960) is gone (owner-gone) — every session is parked and the daemon leaves". It exited with 0 at 16:45:01Z, and no process of ours was left.
- **What today's did:**
  - Its last frame stays on screen: the panels, the header and the old footer. The PowerShell prompt comes back inside it, on the row above the old "? for shortcuts" line.
  - Today's scratch-home processes were all gone within 15 s.
- **Ctrl+C twice and `/exit`:** both products give the console back whole.
  - After a session whose turns had failed, ours adds "Something broke? https://mercury-cli.ai/report" to its "Session saved" line.
  - Today's prints "MERCURY · starting" as it opens.
- **The build:** TIP 39r208's `quicksilver.exe`, main `505baced2`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4.
- **Receipts:** `terminals/conhost-pwsh7/ours-7-after-kill.png` and `terminals/conhost-pwsh7/today-7-after-kill.png`, with `…-5-after-ctrl-c-twice.png` and `…-6-after-exit.png` for both products.

## Row 5 · the terminals (TIP 39r214: PowerShell 7 and Windows PowerShell 5.1 first, then cmd)

### Ours at `bf217051d` (TIP 39r219), 17:37–17:52Z

- **Each window:** ours by its full path, with a real tool turn on Opus 5.5 on the owner's login. The prompt was "Run git log --oneline -1 and reply with just its subject."
  - In every window the model ran the command through the Bash tool and answered "Merge pull request #1403 from pochmann/patch-17".
  - Asked for the PowerShell tool, it said "There's no PowerShell tool in this session". That is the same as today's by default on a box with Git Bash: both products add that tool only with `MERCURY_USE_POWERSHELL_TOOL=1` (row 2).
- **Load:** at most 10 % processor and 205 MB for ours' nine processes during a turn, with 8.7 GB or more free.
- **Today's side:** unchanged from the captures below.

| | conhost · PowerShell 7 | conhost · Windows PowerShell 5.1 | conhost · cmd | Windows Terminal · PowerShell 7 / 5.1 / cmd |
|---|---|---|---|---|
| frame, box lines, colours | draw | draw | draw | draw |
| marks | plain forms (":" thinking, "\|" or "/" spinner, ">" prompt, "»" flow), no box in the footer or panels; boxes remain on the trust dialog and the branch mark (SUBMIT 10 rerun) | as PowerShell 7 | as PowerShell 7 | every mark in its real form: ∴ ❯ ≫ ⌥ ↵ ▸ |
| real tool turn | works | works | works | works (the starting prompt) |
| `/model` popup | draws, Opus 5.5 current, the Claude Max login and its 13 models live | draws | draws | inconclusive (keys, D11) |
| arrows · shift+tab · esc | work | work | work | inconclusive (D11) |
| ctrl+v paste | nothing (F13 still holds) | nothing | nothing | inconclusive (D11) |
| ctrl-c twice · `/exit` | "Session saved", the console whole | the same | the same | inconclusive (keys) |
| kill | the console whole; mouse moves type nothing; `echo ok` works | the same | the same | the window clean |

- **Between the shells:** no difference.
- **Receipts:** `terminals-bf217051d/<terminal>/ours-…`.

### Ours at `505baced2` and today's (TIP 39r208's exe), 16:13–17:21Z
- **How each product ran:** from the same shell window: ours by its full path, today's as `mercury` in its scratch home.
- **conhost windows:** started from Explorer, maximised, with the default console font.
- **Windows Terminal windows:** a new window each, at the default profile and size, captured from outside only (D11). Each started with `!git log --oneline -3` as its starting prompt.

| | conhost · PowerShell 7 | conhost · Windows PowerShell 5.1 | Windows Terminal · PowerShell 7 | Windows Terminal · Windows PowerShell 5.1 |
|---|---|---|---|---|
| frame, box lines, colours | draw in both | draw in both | draw in both | draw in both |
| marks ◆ ∴ ▸, orbit, ━ | both: boxes for ◆, ❯, the orbit and the panel marks; ▸ ▾ ━ draw. Today's warns, ours does not (F10) | as in PowerShell 7 | both draw every mark | both draw every mark |
| chat with a tool turn (`!`) | ours shows the line twice (F9); today's once | as in PowerShell 7 (F9) | a starting `!` prompt goes to the model in both | as in PowerShell 7 |
| `/model` popup | draws in both | draws in both | inconclusive (keys); `/model` as a starting prompt opens no popup in ours | inconclusive (keys) |
| footer | draws in both | draws in both | draws in both | draws in both |
| arrows | work in both | work in both | inconclusive (D11) | inconclusive (D11) |
| shift+tab | cycles and names the mode in both (ours: sovereign, default, flow; today's: default, implement) | as in PowerShell 7 | inconclusive | inconclusive |
| ctrl-c twice | ends the session in both; the console comes back whole | as in PowerShell 7 | inconclusive | inconclusive |
| paste of 30 lines | ctrl+v, ctrl+shift+v and right-click paste nothing in either product, though a plain PowerShell 7 prompt in the same conhost takes ctrl+v; the window menu's Edit → Paste gives one block of 30 lines in both (F13) | as in PowerShell 7 | inconclusive | inconclusive |
| esc | closes a popup in both | as in PowerShell 7 | inconclusive | inconclusive |
| `/exit` | the console comes back whole in both | as in PowerShell 7 | inconclusive (keys) | inconclusive (keys) |
| kill | ours comes back whole; today's keeps its last frame (F11) and leaves mouse reporting on, so every mouse move types an escape sequence into the shell (F12) | as in PowerShell 7 | ours clean, today's keeps its frame | as in PowerShell 7 |

- **Between the two shells:** no difference, in either product, in either host.
- **Start time:** once, today's took more than 5 s to start in Windows PowerShell 5.1 conhost, and the `/exit` I typed during the start was lost. Ours showed its enter screen within 2.5 s in every window. Row 6 measures start times.
- **Receipts:** `terminals/conhost-pwsh7/`, `terminals/conhost-winps51/`, `terminals/wt-pwsh7/` and `terminals/wt-winps51/`, named `ours-…` and `today-…` by step. The scripts used are in `terminals/tools/`.

### F12 · QS-WIN SUBMIT 12 · 2026-12-20T17:24Z: after a kill, today's leaves the console reporting mouse moves as typed input and ours does not (ours is the better one)

- **What I did:** conhost with PowerShell 7, maximised, in the repository. After each product was killed (F11), I moved the mouse across the window three times and typed `echo ok`.
- **What today's did** (killed at 16:47:27Z):
  - Each mouse move typed a mouse report into the PowerShell prompt, the mouse's column and row: `[555;67;29m[555;112;24m[555;156;19mecho ok`. PowerShell answered with a ParserError.
  - Bringing the window to the front had already done the same to my first command: `[555;15;46mmercury`.
  - So after today's is killed, the window's shell is broken for anyone who touches the mouse, until something resets the console. Starting today's again and leaving it with Ctrl+C twice cleared it.
- **What ours did** (killed at 17:19:54Z): the same three moves typed nothing, and `echo ok` printed `ok`.
- **After a graceful exit** (Ctrl+C twice): both products leave the console clean.
- **The build:** TIP 39r208's `quicksilver.exe`, main `505baced2`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4.
- **Receipts:** `terminals/conhost-pwsh7/today-9-after-kill-mouse-then-echo.png` and `terminals/conhost-pwsh7/ours-9-after-kill-mouse-then-echo.png`, with `today-9b-after-ctrl-c-mouse-then-echo.png` (today's after a graceful exit).

### F13 · QS-WIN SUBMIT 13 · 2026-12-20T17:24Z: in conhost, Ctrl+V does not paste into ours (nor into today's); only the window menu's Edit → Paste does

- **What I did:** conhost with PowerShell 7, maximised. I put 30 lines of text on the clipboard and checked them (30 lines). In each product's composer I tried Ctrl+V, Ctrl+Shift+V and a right-click, then the window menu (the icon at the top left of the title bar) → Edit → Paste.
- **What ours did:**
  - Ctrl+V, Ctrl+Shift+V and right-click put nothing in the composer, and nothing else showed.
  - Edit → Paste put all 30 lines in as one block, "[Pasted text #1 +29 lines]", and sent nothing.
- **What today's did:** the same. Nothing from the keys or the right-click; one block of 30 lines from Edit → Paste.
- **Control:** a plain PowerShell 7 prompt in a new conhost window, at the same size, took Ctrl+V at once.
- **Why it matters:** Ctrl+V is how a Windows user pastes, and in this console it works at the shell prompt in the same window. The owner named the terminals a pain point of the old Mercury, and ours keeps this one.
  - Likely cause: while the program reads raw input, conhost hands Ctrl+V to it as a key and does not paste. The program then has to read the clipboard itself on Ctrl+V.
- **The build:** TIP 39r208's `quicksilver.exe`, main `505baced2`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4. Windows Terminal is inconclusive (D11).
- **Receipts** (all in `terminals/conhost-pwsh7/`):
  - Ctrl+V: `ours-10-paste-ctrl-v.png` and `today-10-paste-ctrl-v.png`;
  - right-click: `today-10a-paste-right-click.png`;
  - the window menu: `ours-10c-window-menu-edit.png`, then `ours-10b-paste-window-menu.png` and `today-10b-paste-window-menu.png`;
  - the plain prompt: `control-10-plain-pwsh-paste-ctrl-v.png`.

### F14 · QS-WIN SUBMIT 14 · 2026-12-20T17:36Z: on a new user's first start, ours exits with code 70 and no word 1.5 s after New Session; it happened both times, and the next start works

- **What I did:** TIP 39r219's exe, main `bf217051d`, in conhost with PowerShell 7, maximised, in the repository. I set ours' home aside (renamed, kept), so the start met a new user's state. Then:
  - launched `quicksilver.exe`;
  - answered "1. Yes, I trust this folder";
  - chose New Session on the enter screen.
- **What ours did, the first time** (17:28Z):
  - The session screen came up at 17:28:02Z: Opus 5.5 and "Anthropic usage · Claude subscription".
  - At 17:28:03.8Z the window was gone. The daemon log says "the last window (pid 5748) is gone (owner-gone) — every session is parked and the daemon leaves".
  - Nothing was printed: no "Session saved" line and no error. The `!git log --oneline -3` I typed next went to PowerShell ("!git: The term '!git' is not recognized…").
  - `$LASTEXITCODE` was 70. The session's transcript is 0 bytes, and Windows Error Reporting logged nothing.
- **The second time** (17:34Z): I set the home aside again and did the same steps. New Session at 17:34:19Z, the daemon's warm claim at 17:34:19.534Z, the window gone at 17:34:20.714Z, back at the PowerShell prompt with exit code 70. Same as before.
- **After that:** starting again in the same home works. The 17:29Z start gave a stable session on Opus 5.5, which I used for the reruns below.
- **Why it matters:** a new user's very first session closes under them with no word. In a window that runs only ours, the window just returns to the shell.
- **What today's does:** its first session on this box opens and stays.
- **The build:** `bf217051d`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4.
- **Receipts** (all in `reruns-bf217051d/`):
  - the first time: `f14-first-start-session-gone-command-to-powershell.png` and `f14-first-start-exit-code-70.png`;
  - the second time: `f14-repro-new-session-back-at-prompt.png` and `f14-repro-exit-code-70.png`.
  - Both homes are kept on the box for the lane.

## Reruns at `bf217051d` (TIP 39r219), 2026-12-20T17:36Z

- **The exe:** TIP 39r219's zip (sha256 `8bfe1b0f…6bb1c`) holds `quicksilver.exe` (127,038,372 bytes, sha256 `e208eabc…0aebb`, not signed). Both sums match the TIP. I unpacked it with Expand-Archive into a folder of its own, outside any project.
- **Where:** conhost with PowerShell 7, maximised, in the repository.

| SUBMIT | what I did | result |
|---|---|---|
| 5 | renamed ours' home to `Quicksilver-before-39r219`, then ran `quicksilver.exe --version` three times (1,752, 172 and 171 ms; "Mercury 2.0.0") and `--help` (272 ms, 172 lines) | **pass**: `%LOCALAPPDATA%\Quicksilver` does not exist after them; Defender logged nothing |
| 6 | the first real start after that | **pass**: the trust dialog shows no boot notes, and the enter screen has no Boot Menu row |
| 7 | the same start: the session screen and `/logins` (looked, chose nothing) | **pass**: "Anthropic usage · Claude subscription" and, in `/logins`, the owner's Anthropic account under "Anthropic — Claude subscription or API key". Today's is still signed in after: this session, which runs on today's login, kept working, and today's home changed only in its own trace file |
| 8 | the same sessions, read from ours' own session facts | **pass**: the model stays `claude-opus-5-5` (setting and effective) at max; nothing moved it to glm-5.4 |
| 9 | `!git log --oneline -3` | **pass**: the line shows once, with its output and "exit 0 · 343ms" |
| 10 | the twin of `ours-8-marks-footer-zoom.png`, then the panels and the trust dialog | **fail**: the footer and the panels draw plain forms, with no box. But boxes remain in the session header (the branch mark before `master`) and in the trust dialog (five red ones before "Mercury", one before "Workspace trust", one before "1. Yes", and the select key mark) |
| 11 | — | closed by the lead (ours better) |

- **Also seen:** the new user's first session exits with code 70 (F14).
- **Receipts** (all in `reruns-bf217051d/`):
  - 5: `s5-unpack-and-version.txt`;
  - 6: `s6-first-start-trust-no-boot-notes.png` and `s6-enter-screen-no-boot-menu.png`;
  - 7 and 8: `s7-s8-first-session-opus-claude-subscription.png` and `s7-logins-anthropic.png` (addresses blacked out);
  - 9: `s9-shell-line-once.png`;
  - 10: `s10-footer-zoom.png`, `s10-panels-zoom.png` and `s10-trust-dialog-zoom-boxes.png`.

## Row 1 · the slash commands (floor 1)

- **How:** ours at `bf217051d` and today's 1.1.10, each in a maximised conhost window with PowerShell 7 in the repository. Today's runs on a scratch home that is not signed in (today's own home stays untouched).
- **The walk:** `slashwalk.ps1` types each command and Enter as a user does, checks that the composer showed it, saves the screen 2.5 s later, then presses Esc once. It ran 69 commands in each product: today's menu, plus ours' `/rules` and `/samples`. I did today's four commands that ours removed, and `/vim`, by hand.
- **Held back for their own rows:** `/exit`, `/restart`, `/keybindings`, `/export`, `/handoff`, `/copyedit`, `/feedback`, `/voice`, `/computerpilot` and the 21 skills. `/logout` is never run.
- **The table** of every command follows once all the captures are read. The faults so far are below.

### F15 · QS-WIN SUBMIT 16 · 2026-12-20T19:08Z: ours takes 27–31 s of “compacting context” to say there is nothing to compact; today's says it at once

- **What I did:** in ours, I ran `/compact` in a session that held only the output of a few slash commands (`/advise`, `/browser`) and no model turn. I did it once in the walk (18:25Z) and once more by hand (18:53Z).
- **What ours did:**
  - The title went busy and the chat showed "◆ compacting context".
  - It then answered "Nothing to compact yet: a summary would not shrink the 708 tokens" after 31.5 s, and the second time ("… the 509 tokens") after 27.3 s. Both times come from ours' transcript, from the queue record to the notice.
  - During the wait the processor was at 6 %, and ours' window process held a connection to api.anthropic.com. No model output was written.
  - With only unknown-command notices in the conversation, ours answers "No messages to compact." at once.
- **What today's does:** "Nothing to compact yet: too few messages to fold (607 tokens)." in 0.1 s. Today's here is not signed in.
- **Why it matters:** a user who tries `/compact` early waits half a minute behind a busy title, only to be told no.
- **Where the time goes:** `compactCommand.qk` refuses at line 78. Before that it runs `awaitContextWindowSource` (53), `fixedRequestTokens` (55), `createFoldMeter` (56), `previewFoldMemoryText` (66) and `projectManualFold` (67).
- **The build:** `bf217051d`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4.
- **Receipts** (in `submit-16/`):
  - `compact-timing.txt`;
  - ours: `ours-1-compact-walk-still-compacting-at-15s.png`, `ours-2-compact-repeat-compacting-context.png` and `ours-3-compact-repeat-refused-after-27s.png`;
  - today's: `today-compact-refused-at-once.png`.

### F16 · QS-WIN SUBMIT 17 · 2026-12-20T19:08Z: ours takes 11–13 s to show /context; today's shows it in 0.7 s

- **What I did:** I started each run with `/clear`, then ran `/context`. `cmdtime.ps1` types the command as a user does and reads the screen about once a second until "Breakdown" (the chart's legend in both products) shows.
- **What ours did:**
  - The chart came after 11.1, 13.0 and 11.9 s. Until then nothing on the screen changes, and the processor is at 3–6 %.
  - In one run, ours' window process opened a connection to api.anthropic.com at +0.5 s and one to chatgpt.com's address at +9.3 s. The chart showed at about 12 s.
  - In the walk, ours' capture 2.5 s after Enter shows nothing yet.
- **What today's does:** 0.7 s, three times out of three; its walk capture at 2.5 s already shows the chart.
  - Today's here is not signed in, so it counts with no provider. Ours is signed in to the owner's Claude subscription (Opus 5.5, 1M).
- **Why it matters:** `/context` is how a user checks a long session. Twelve seconds with no sign of work reads as a hang.
- **Where:** in `ContextSuggestions.qk`, `renderContextChart` (184) and `call` (254) use the network.
- **The build:** `bf217051d`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4.
- **Receipts** (in `submit-17/`): `context-timing.txt`, `ours-context-chart-after-11.9s.png`, `ours-context-walk-nothing-at-2.5s.png` and `today-context-chart-after-0.7s.png`.

### F17 · QS-WIN SUBMIT 18 · 2026-12-20T19:09Z: ours' /config takes about 8 s to open, with no sign that it heard; today's opens in 0.7 s

- **What I did:** I ran `/config` in the walk, by hand, and with `cmdtime.ps1` (read until "Search settings" shows), closing it with Esc between runs.
- **What ours did:**
  - It opened after 7.9 s, and again after 8.4 s six minutes later. Opened again within 12 s, it took 0.8 s.
  - In the walk (2.5 s) and by hand (at 1.5 s and at 5 s), nothing showed yet.
  - During the wait there is no popup, no busy title and no line. The composer is empty, as if the command had not been taken.
- **What today's does:** 0.7 s twice, and open in its walk capture at 2.5 s.
- **Why it matters:** a user who sees nothing for 8 s types again or presses Enter again.
- **Where:** in `configCommand.qk`, `call()` gathers `facts()` before `chat.popup` at line 72: providers, memory limit, seat ceiling, the daemon's checkpoint facts, Windows bash, helper model and media.
- **The build:** `bf217051d`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4.
- **Receipts** (in `submit-18/`): `config-timing.txt`, `ours-config-walk-nothing-at-2.5s.png`, `ours-config-nothing-at-1.5s.png`, `ours-config-popup-after-8.4s.png` and `today-config-popup-after-0.7s.png`.

### F18 · QS-WIN SUBMIT 19 · 2026-12-20T19:09Z: ours does not see this box's NVIDIA card, so /imagesetup offers the Vulkan runtime and /localsetup sizes models by system memory; today's offers CUDA 12 and sizes by the card

- **What I did:** I opened `/imagesetup` and `/localsetup` in both products, looked, and chose nothing.
- **What ours shows:**
  - `/imagesetup`: "stable-diffusion.cpp (Vulkan) · pull 29.7 MB".
  - `/localsetup`: "THIS PC 15.9 GiB · 15.9 GiB for models · 8.8 GiB free now". It names no card.
- **What today's shows:**
  - `/imagesetup`: "stable-diffusion.cpp (CUDA 12) · pull 907.0 MB".
  - `/localsetup`: "THIS PC 15.9 GiB · 1.4 GiB for models".
- **The box:** `nvidia-smi --query-gpu=name,memory.total,memory.free --format=csv,noheader,nounits` answers "NVIDIA GeForce GTX 965M, 2048, 1998" in 0.64 s, from every shell. It answers the same with each word in quotes, the way ours writes the line.
- **Ours' own notes say otherwise:** the release notes ours prints in `/update-notes` say `/imagesetup` pulls "the CUDA 12 build on Windows with an NVIDIA card".
- **Where:**
  - `mediaSetup.qk:46` picks `cuda12` only when the machine's gpu is "nvidia";
  - `readMachineTruth` gives "nvidia" only for a card with the "cuda" backend;
  - `localFitMachine.qk:196` gives "cuda" only when the nvidia-smi probe parses.
  - Ours names no card at all, so on this box neither the nvidia-smi probe nor the Windows adapter probe reached it.
- **Why it matters:** on an NVIDIA laptop, ours would install the slower image runtime and offer local models sized for system memory, which do not fit the 2 GB card.
- **The build:** `bf217051d`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4.
- **Receipts** (in `submit-19/`): `gpu.txt`, `ours-imagesetup-vulkan.png`, `today-imagesetup-cuda12.png`, `ours-localsetup-15.9gib-for-models.png` and `today-localsetup-1.4gib-for-models.png`.

### F19 · QS-WIN SUBMIT 20 · 2026-12-20T19:14Z: after /clear, ours' /rename and /title name the session the user cleared, from its old conversation, and the window wears that name over the new session

- **What I did:** in ours I ran `/clear` (18:23:28Z), then only slash commands, then `/rename` with no words (18:30:17Z). Later, after `/update-notes`, I ran `/title` with no words (18:34:04Z), then `/clear` again.
- **What ours did:**
  - Each one made a model call. `/rename` set the name "mercury-release-notes-features" and `/title` set "Add voice input and appearance switches", and the window's title followed each time.
  - Both records were written into the transcript of the session that `/clear` had dropped (0abfd632, with its sessionId), not into the session in use (a01ca37e, whose transcript began at 18:23:39Z).
  - The first name comes from the dropped session's content: its `/update-notes` output, the release notes of 1.1.10. At 18:30Z the session in use held no line about release notes.
  - After the second `/clear`, the window still reads "Add voice input and appearance switches" over an empty session.
- **What today's does:** after its `/clear`, it says "No conversation context to generate a name from yet. Use /rename <name> to name the session directly." and "No conversation to title yet: say something first, or use /title <words>." Today's here is not signed in.
- **Why it matters:** `/clear` promises to drop the conversation. Instead the old conversation goes to the model again, and the user's new session is labelled with the old one's subject.
- **Also seen:** the prompt history keeps one sessionId across `/clear` in both products, so that part is the same.
- **The build:** `bf217051d`. **Windows:** 10 Pro 22H2, build 19045.6466. **Terminal:** conhost, maximised, PowerShell 7.6.4.
- **Receipts** (in `submit-20/`): `rename-title-records.txt` (the records and their times), `ours-1-rename-after-clear-title-from-cleared-session.png`, `ours-2-title-after-clear.png`, `ours-3-empty-session-under-old-title.png`, `today-rename-no-conversation.png` and `today-title-no-conversation.png`.

## Load (TIP 39r218)

Read from the real counters (`load.ps1`: processor over 3 s, free physical memory, ours' and today's processes) before every heavy step. All readings are in `load.log`.

- 17:25:22Z, before the reruns: processor 4 %, 8.9 of 15.9 GB free.
- 17:26:42Z, before ours' first real start: 4 %, 8.9 GB free.
- 17:33:09Z, before the F14 repro: 3 %, 9.0 GB free.
- The CPU guard's hourly line at 17:32:03Z: 12.4 %.
- No step has needed slowing, stopping or skipping for load so far.

## Decision log

- I armed the task's own monitor before anything else, at 15:24:37Z. It pulls the field channel every 5 minutes for new `## TIP`, `TIP:` and `STOP` lines in this task's inbox file. It runs beside the LOOP-RC2 channel watch, which carries on as before.
- D1 · I took the tree's main as I found it (`68968a990`) and removed the harness's own `NoDefaultCurrentDirectoryInExePath` from every build and run, so cmd searches the current folder as it does for a real user.
- D2 · F1 leaves no compiler in the tree. I go on with the channel's newest `quick.exe` (`field/artifacts/quicksilver-net`) on PATH, rather than wait.
- D3 · All climbing happens in a separate scratch clone. The clone for the cold build stays as cloned, with nothing added under `.mercury` but its empty `bin`.
- D4 · I stopped the climb at the first commit it cannot pass. Bridging 23 runtime units by hand would mean changing product sources on this box, which the task forbids.
- D5 · The stand-in fails at main and at its own commit (F3). I go on with the carried-compiler road build.cmd offers, in a second clone of main, and log it as a workaround, never as a pass. The cold-build clone goes back to main as cloned.
- D6 · To read the climb's images I held read handles that allow deletion. The builder's own deletes went through, and no product file was changed. Then TIP 39r207 said to spend no more time on the stand-in, so I sent what I had (F4) and stopped there.
- D7 · TIP 39r208: I copied the zip out of the field channel and unpacked it with Expand-Archive into a folder of its own, outside any project. Its first launch was `--version` from cmd, timed, for the floor's first-launch row.
- D8 · F5's copy used up ours' first start. For the walk's first-run row I move ours' home aside, keeping it as F5's evidence, so the first interactive start meets the same empty state a new user has.
- D9 · Model turns in ours: Z.AI is out of credit, the ChatGPT Free plan has used its weekly window, and OpenRouter answers 401 (key expired). Anthropic is not found (F7). So no model turn in ours can run on the owner's logins now. Each "chat with a tool turn" capture uses a `!` shell command in both products, and the rows that need a model wait for the Anthropic login.
- D10 · Every capture in the receipts passes through `redact.ps1`. It blacks out the box's user name and the owner's address wherever the Windows OCR engine reads them, at three sizes, and a second OCR pass checks that none is left.
- D11 · Windows Terminal: the Computer tool refuses every Windows Terminal window, and keys sent there by other means could reach the operator's own window. So in Windows Terminal I only capture the screen; its key and popup rows are inconclusive for that reason.
- D12 · To see whether F14 repeats, I set ours' home aside a second time (renamed, never deleted) and repeated the first start. The take-over ran again by design (TIP 39r212). Today's home changed only in its own trace file, and this session kept working on today's login throughout.
- D13 · Ours now reaches the owner's Claude subscription, the same one this field session runs on. Its usage panel shows the weekly window 80 % used (resets in 2 d 22 h). So model turns in ours stay few and small: one short tool turn per terminal, at the session's own effort.
- D14 · The slash walk is scripted: SendKeys into the one console window, guarded so it stops as soon as the foreground window is another one or the title changes. My first run left a "/" in the composer and sent "//accounts" as a prompt, which started one model turn. I stopped it with Esc after 20 s (ctx +24.9k), and the script now clears the composer first.
- D15 · At 19:00:54Z a helper of mine passed "/clear" through Git Bash, which rewrote it as a path, so ours received "C:/Program Files/Git/clear" as a prompt and started one model turn. I stopped it with Esc after 17 s; it made no tool call. My helpers now turn that rewriting off.
- D16 · At 19:12Z three files of mine landed in ours' project folder by a wrong working directory (an empty receipts folder and two helper scripts, made and gone within a minute); I moved the script to my own folder and removed the rest. Ours did not read them.

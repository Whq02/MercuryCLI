# QUICKSILVER-REAL-USER-AIR — the Air's results

## The goal, in my words

The owner wants Quicksilver Mercury, Mercury rewritten in its own language, released in place of today's Mercury.

Nobody has yet used it the way a real user does on a small Mac. On this one, an 8 GB MacBook Air M1, I build it cold as a stranger would and use it as my working harness on a real task in a real repository. Today's installed Mercury 1.1.10 runs beside it, and its running screen is the standard: wherever ours surprises me, I do the same thing in today's.

Every fault, and every place it reads or behaves differently from today's Mercury, goes to the Mini at once, one commit per finding, so lanes there can fix it while I go on. I don't batch findings and I don't wait for the walk to end.

The floor is six rows, and nothing in them is dropped silently: each slash command, each tool, a user's day, the owner's own rules, a small machine's numbers, and a local model. Each row gets the lines as I saw them, today's beside ours. Each model turn is marked real or stand-in. A row I can't run is named as inconclusive, with its reason.

I make no change to the product, today's Mercury, its daemon, the owner's door or his Tailscale mapping.

## The machine

```
sw_vers:
ProductName:		macOS
ProductVersion:		26.1
BuildVersion:		25B78
sysctl -n hw.model hw.memsize:
MacBookAir10,1
8589934592
```

## The build

`./build` in a fresh clone of github.com/account/quicksilver main at 9aee34d4d ("Land B13's lane at e14d37d4b"), started 13:51:30Z with the machine's 1-minute load at 18 (Spotlight and syspolicyd were scanning the new clone):

- **wall time 74 s** (`/usr/bin/time -l`: 73.69 real, 65.90 user, 6.82 sys), exit 0
- **peak memory 1.58 GiB** (maximum resident set size 1696694272)
- last lines: nine `stack: native 6225920 bytes (checked recursion), job 0 bytes`, then `/Users/<owner>/quicksilver-field/.mercury/bin/quicksilver`
- the product: `.mercury/bin/quicksilver` in the clone. The full log is `QUICKSILVER-REAL-USER-AIR-receipts/build-9aee34d4d.log`.

## Findings (QS-AIR SUBMITs)

### QS-AIR SUBMIT 1 (13:53:28Z, build 9aee34d4d): `quicksilver --version` prints `Mercury 1.1.9`; today's prints `Mercury 1.1.10`
- **Did:** `~/quicksilver-field/.mercury/bin/quicksilver --version` from a fresh build of main at 9aee34d4d, then today's `mercury --version`.
- **Ours:** `Mercury 1.1.9`.
- **Today's:** `Mercury 1.1.10`, the public release since 17 Dec 16:16 UTC. A user who moves over sees a version number lower than the one they left, and `mercury update` on that number would offer 1.1.10 again.

- **Rerun (14:19:23Z, TIP 39r190, build 029a6e2dd, which includes b05e6b422): PASS.** `quicksilver --version` prints `Mercury 2.0.0`, above today's `Mercury 1.1.10`. The incremental rebuild took 29 s, peaking at 1.01 GiB.
### QS-AIR SUBMIT 2 (13:55:02Z, build 9aee34d4d): on first launch ours asks to sign in; it does not find the owner's login that today's Mercury holds on this Mac
- **Did:** started `~/quicksilver-field/.mercury/bin/quicksilver` in a real repository (a fresh clone of python-humanize/humanize), as the owner's user with his own HOME, in a 120×40 terminal. I pressed ↵ on the theme step.
- **Ours:**
  - It opened `Mercury — first run` with four steps: theme, sign in, guardrails, trust.
  - Step 2 asked: `Sign in — Use a Claude or OpenAI subscription, usage-based billing, or connect one of the 22 other providers listed below.`
  - The list starts `❯ OpenAI — ChatGPT subscription or API key`, then `Anthropic — Claude subscription or API key`, then 22 more.
  - Its last line is `Sign in later to look around. The agent needs a sign-in or a local model (/localsetup).`
  - Ours keeps its own home, `~/.quicksilver`, created on this first start, and nothing in it holds a login.
- **Today's:** on this Mac the owner is signed in, and today's Mercury starts straight into a chat on his Claude login.
- **Next:** I bring the login over the way a user moving from today's Mercury would have to, and write down every step it takes.
- **Receipt:** `QUICKSILVER-REAL-USER-AIR-receipts/s2-first-launch-frames.txt`.

- **Rerun (15:13:18Z, TIP 39r196 step 1, build c2f4fd77a, which includes eb2e4e39d and 7124784ab): PASS.**
  - All ours' windows had ended. At 15:06:47 I moved ours' home aside to `~/.quicksilver-before-takeover`, and started ours in `~/qs-work/humanize` in a new Terminal window.
  - It asked no sign-in question. The Boot face read `Model Opus 5.5 · Dir: humanize`.
  - `Reply with the single word: answered.` was answered (`15:08:27 [Mercury] answered`) on his subscription.
  - The only cards on the way were the workspace trust card, which today's shows too for a folder it has never opened (`to1-trust.png`), and a settings warning (SUBMIT 11).
  - Receipts: `to1-first-session.png` and `to1-ours-answered.png`.
- **Takeover step 3 (TIP 39r196), check 1 at 16:46:12Z:**
  - The two records' expiry times cannot be read here: the harness refuses Mercury's credential stores, and neither product shows the expiry anywhere I could find (`/logins`, logs). So I am watching by behaviour, one message in each about every hour.
  - At 16:44, his own today's on `~/.mercury` answered `Reply with the single word: answered.` with `answered` (16:44:14). At 16:45, ours on the takeover's home answered `answered.` (16:45:29) on `claude-opus-5-5`.
  - Both are still signed in, about 1 h 40 m after ours' first takeover. No sign-out so far.
  - Also: ours' Row 6 local pick (SUBMIT 19) had saved `local/qwen3.5:0.8b` as ours' default, and the Boot face read `Model local/qwen3.5:0.8b`. I set it back to Opus 5.5 (`saved as your default · cross-provider: turns return to the Anthropic transport`).
- **Takeover step 3, check 2 at 17:39:55Z (the fresh takeover of TIP 39r217):** ours on the new home answered `answered` at 17:38:32 on `claude-opus-5-5`, and his today's on `~/.mercury` answered `answered` at 17:38:34. Both are still signed in, about 2 h 30 m after ours' first takeover. No sign-out so far.
- **Takeover step 3, check 3 at 18:44Z:** ours on the fresh takeover's home answered `answered` at 18:44:11 on `claude-opus-5-5`, and his today's on `~/.mercury` answered at 18:44:13. Both are still signed in, about 3 h 40 m after ours' first takeover. No sign-out so far.
### QS-AIR SUBMIT 3 (14:00:36Z, build 9aee34d4d): after the first run's trust step, ours opens in Sovereign Mode with its warning card, and the only choices are exit or accept; today's opens the Boot face in standard mode
- **Did:** the first run of ours in `~/qs-work/humanize`: theme ↵, sign in (the Claude subscription, see SUBMIT 2), guardrails ↵ continue, trust ↵ `1. Yes, I trust this folder`. There was no flag on the command line.
- **Ours:**
  - The next screen was `WARNING: Mercury running in Sovereign Mode` / `In Sovereign Mode, Mercury will not ask for your approval before running potentially dangerous commands. …` / `❯ 1. No, exit` / `2. Yes, I accept`.
  - No path continues in standard mode: 1 exits, and 2 turns sovereign on.
  - Ours' own home holds no setting that asks for it. `~/.quicksilver` has no `settings.json`, there is no managed-settings file on this Mac, and no MERCURY_SKIP_PERMISSIONS reaches the process: its environment is HOME, USER, LOGNAME, PATH, TERM, LANG, SHELL and COLORTERM only.
- **Today's 1.1.10:** the same steps in a fresh disposable home (theme ↵, sign in `s` skip, guardrails ↵, trust ↵) went straight to the Boot face (the logo, `>_ ↵ ↑↓`), with no sovereign card, in standard mode.
- **Receipts:** `s3-ours-after-trust.txt`, `s3-today-first-run-frames.txt`.

- **Rerun (15:13:18Z, TIP 39r196 step 1, build c2f4fd77a): PASS.**
  - There was no sovereign card. Ours opened in `⊠ sovereign · auto-approved` with `effort max`.
  - His own today's (`mercury` on his real `~/.mercury`) opened a new session in the same `⊠ sovereign · auto-approved` with `effort max`, so ours follows his choice.
  - The theme came over too: both draw his teal.
  - Receipt: `to2-both-answered.png`.
### QS-AIR SUBMIT 4 (14:20:33Z, build 029a6e2dd): in a real Terminal window, the title bar and tab show ours' internal `terminal-keeper` bash command, escape codes and stty settings included; today's shows `mercury … ▸ node`
- **Did:** opened a new Terminal.app window (the owner's own Terminal, default profile) with `cd ~/qs-work/humanize && exec ~/quicksilver-field/.mercury/bin/quicksilver`. Beside it, a second window ran today's 1.1.10 (`exec ~/.mercury/versions/1.1.10/mercury`, in a throwaway home). I looked with screenshots on the real screen.
- **Ours:**
  - The title bar reads `user — QS ours — bash -c IFS= read -r -n 1 -d '' x <&2 || { printf %s "$1"; /bin/stty "$2"; } terminal-ke…`.
  - The window's full name, as Terminal reports it, goes on with `terminal-keeper ^[]22;^G^[[?1006l^[[?1003l … gfmt1:cflag=4b00:iflag=6b02:lflag=200005cb:… — 92×44`.
  - So Terminal takes a bash child of ours, the one that restores the terminal modes, as the window's foreground process and shows its whole command line.
- **Today's:** `user — TODAY 1.1.10 — mercury TERM_PROGRAM=Apple_Terminal SHELL=/bin/zsh ▸ node — 90×44`.
- **Also seen:** the Boot faces themselves read the same: the logo, `New Session / Continue Last / Logins/Keys / Session Manager / Boot Menu / Profiles`, and `Model … Dir: humanize`.
- **Receipt:** `s4-title-bars.png`, the two title bars cut from a screenshot.

- **Rerun (15:13:18Z, TIP 39r195, build c2f4fd77a, which includes ced106582): FAIL, half fixed.**
  - Fixed: in a new Terminal window, the title no longer carries the bash command line or escape codes.
  - Still wrong: the title reads `user — QS ours — quicksilver ▸ bash` (and `◆ Mercury — quicksilver ▸ bash` in a session). The red button's sheet still reads `Closing this window will terminate the running processes: bash, quicksilver.`
  - Why: the keeper bash (pid 58389) now runs in a session of its own (`Ss`, no controlling tty). But `lsof -p 58389` shows it still holds the window's tty, `/dev/ttys006`, open on fd 1 and fd 10, and Terminal names every process that holds the tty.
  - Today's sheet and title name only its own program, `▸ node`.
  - Not yet run: the kill -9 check.
  - Receipt: `s4-rerun-close-sheet.png`.
- **Rerun 2 (15:49:06Z, TIP 39r202, build f8421f78a, which includes d5956637a): FAIL.**
  - The keeper's tty is fixed: `lsof -p 99765` shows `1u /dev/null` and `10u /dev/null`, and no `/dev/ttys`.
  - Terminal still names bash. The title reads `user — ◆ Mercury — quicksilver ▸ bash`, and the red button's sheet reads `Closing this window will terminate the running processes: bash, quicksilver.`
  - What is left: the keeper (`/bin/bash -c IFS= read -r -n 1 …`, `Ss`, no tty) is still a child of the window's own process (its ppid is the window's `quicksilver`, pid 99705). Terminal names every process under the tab's process, not only those that hold the tty.
  - Not yet run: the kill -9 check.
  - Receipt: `s4-rerun2-sheet.png`.
- **kill -9 check (15:59:51Z, build f8421f78a): the terminal comes back, as with today's.**
  - In a new window, from an interactive zsh (no exec), I started ours and then ran `kill -9` on its window process (pid 10157 on ttys008).
  - The zsh prompt came back on a clean screen, and `stty -a` read `icanon -isig echo`.
  - The same check on today's 1.1.10 (pid 11405 on ttys010) also read `icanon -isig echo`, and left today's screen garbled: `│❯ zsh: killed … mercury───`.
  - A fresh zsh reads `icanon isig echo`. So both products leave `isig` off after a kill -9 (ctrl+c dead in that shell until `stty sane`), and ours restores the screen better than today's.
- **Rerun 3 (17:16:45Z, TIP 39r215, build e863da6c2, which includes a57781dd9): PASS.**
  - In a new Terminal.app window (default profile, 80×24, an interactive zsh in `~/qs-work/humanize`), I started ours from the prompt.
  - **Title while ours runs (Boot face):** `humanize — QS ours — quicksilver ▸ quicksilver — 80×24`, with no bash.
    - Terminal lists the tab's processes as `login, -zsh, quicksilver, quicksilver`.
    - `ps` shows the window process (`S+` on the tty), one quicksilver child on the tty, and the keeper, a quicksilver with no tty (`Ss`). It was the same three in a session at 17:13.
  - **The red button's sheet:** `Do you want to terminate running processes in this window?` / `Closing this window will terminate the running processes: quicksilver (3).` I pressed Cancel.
  - **ctrl-c twice** (17:12:04 and 17:12:06): the first drew `ctrl+c again closes Mercury`, and the second closed ours. The terminal came back whole:
    - The main screen is back, with the lines from before ours above the new prompt.
    - Typed text echoes, and line editing works: `echo abcdef`, then ← three times and `Z`, ran `echo abcZdef`.
    - `stty -a` reads `lflags: icanon isig iexten echo echoe -echok echoke -echonl echoctl -echoprt -altwerase -noflsh -tostop -flusho pendin -nokerninfo`. That is the same as a fresh window, and ctrl-c stops a `sleep 30`.
    - None of ours' processes were left, the daemon included.
  - **kill -9** (17:13:27Z): I started ours again in the same window and opened a session. From a second window I ran `kill -9 84041`, ours' window process.
    - zsh printed `zsh: killed ~/quicksilver-field/.mercury/bin/quicksilver` on the main screen, under the earlier lines. Nothing of ours' screen was left.
    - The same checks pass: echo, line editing, `icanon isig iexten echo …` as in a fresh window, and ctrl-c stops `sleep 30`. The 15:59 check had left `-isig`.
    - The keeper and the daemon tree ended too.
  - Receipts: `s4-rerun3-title.png`, `s4-rerun3-sheet.png`, `s4-rerun3-after-ctrlc.png` and `s4-rerun3-after-kill9.png`. The machine's name is masked in the prompts.
### QS-AIR SUBMIT 5 (14:24:55Z, build 029a6e2dd): the three Craft extensions today's bundles, FilmCraft, LightCraft and PhotoCraft, are missing from ours: `/filmcraft` finds nothing
- **Did:** typed `/filmcraft` at the prompt in both windows on the real screen, side by side.
- **Ours:**
  - No list opens. The prompt holds `/filmcraft` with nothing above it.
  - Ours' `/` list (111 entries) has no Craft command.
  - Ours bundles four extensions (`mercury/integrations/extensions/bundled/bundledContent.qk`): mercury-media, paraphrase, blender and computerpilot. `~/.quicksilver/extensions/installed.json` lists the same four.
- **Today's:**
  - The list opens at once on `/filmcraft:filmcraft  (filmcraft) Use when editing, cutting, grading or exporting …`.
  - Today's 1.1.10 ships six bundled extensions in `vendor/bundled-assets/extensions`: computerpilot, filmcraft, lightcraft, mercury-media, paraphrase and photocraft.
  - In a fresh home, FilmCraft 0.21.1, LightCraft 0.22.0 and PhotoCraft 0.24.6 unpack to `~/.mercury/extensions/bundled/`. Each brings a skill (`/filmcraft:filmcraft`, `/lightcraft:lightcraft`, `/photocraft:photocraft`) and an `app` server with `craft_status`, `craft_install` and `craft_connect`.
- **So:** a user moving over loses all three skills and their app tools. Ours' Blender extension is new: today's has none.
- **Lead's answer (TIP 39r191):** this is the owner's decision, not a gap. The Craft apps wait for the parity wave. Not to be reported again.
- **Receipts:** `s5-filmcraft.png`, the bottom of both windows (ours on the left, today's on the right). `s5-extensions-both.png` shows `/extensions` in both: ours `installed (4)` · `4 · 1 on`, today's `installed (6)` · `6 · 4 on`, with filmcraft, lightcraft and photocraft on.

### QS-AIR SUBMIT 6 (14:28:33Z, build 029a6e2dd): the `/effort` popup's title `Mercury · effort` is drawn in the accent red; today's draws it plain white bold, as ours' own `/model` title is
- **Did:** typed `/effort` and Enter in both windows on the real screen, then looked at each with its window in front and behind.
- **Ours:** the title `Mercury · effort` is red (the focal ramp). It stays red whether or not the window has focus. Below it: `Opus 5.5 · effort low…max · running high`, the six rows `auto … max` with `current` on `high`, and `↑↓ move · ↵ apply · esc or click outside closes`.
- **Today's:** the title `Mercury · effort` is white bold, with or without focus. Below it: `choose a model · takes no effort setting` (this home has no sign-in) and the same key line.
- **Ours' `/model` popup:** its title `Mercury · model` is white bold, as today's is.
- **Where:** `mercury/commands/effort/EffortPopup.qk:102` calls `widgetsComponents.ProductLockup(EFFORT_POPUP_VIEW, "", " · ", false, tok)`, a hard-coded non-plain title. The model picker passes `true` (`MercuryModelPicker.qk:581`), and the other popups pass their layout's `plain`.
- **Receipt:** `s6-effort-title.png`, the two titles cut from one screenshot (ours on the left, today's on the right).

- **Rerun (14:40:49Z, TIP 39r192, build e40839488, which includes 069f3dc82): PASS.** I closed ours, rebuilt (28 s, 0.97 GiB), opened it in a new 85-column Terminal window and typed `/effort`. The title `Mercury · effort` is plain white bold, as today's is under 100 columns. Receipt: `s6-rerun-effort-title.png`.
### QS-AIR SUBMIT 7 (14:37:17Z, build 029a6e2dd): the transcript's marks differ from today's: `∴ thinking… ▸` against `✻ thinking… ⌄`, folded tool groups end in `▸` against `⌄`, and the brand mark before `Mercury` is `◆` against `✻`
- **Did:** sent the same ten-step prompt (read three files, search, list, pytest, git status, read a PDF, sum up) in both windows on the real screen. Both ran Opus 5.5 at effort high on the owner's Claude login: today's throwaway window was signed in through the browser for this. Then I zoomed into the same rows.
- **Ours:**
  - The thinking row reads `∴ thinking… ▸` (and `∴ thinking… ×5 ▸`).
  - Folded tool rows end in `▸`, for example `Ran 1 bash command ▸`.
  - The status line starts `◆ Mercury · ready`, and the window title shows `◆ Mercury`.
- **Today's:**
  - The thinking row reads `✻ thinking… ⌄` (and `✻ thinking… ×5 ⌄`).
  - Folded tool rows end in `⌄`, for example `Searched for 1 pattern, read 3 files, ran 2 bash commands ⌄`.
  - The status line starts with a red star, `✶ Mercury · ready`, and the window title shows `✻ Mercury`.
- **Where:**
  - Ours' `mercury/screen/theme/glyphs.qk` has `thinking: "\u{2234}"` (∴) and `chevronDown: "\u{25b8}"` (▸, used by `CtrlOToExpand.qk` and `menuFold.qk`).
  - Today's 1.1.10 bundle has the thinking mark `IN="\u273b"` (✻) and `chevronDown:"\u2304"` (⌄).
  - The same table differs in entries I have not yet seen on screen: today's `barFull:"\u2588"`/`barEmpty:"\u2591"` (█ ░) against ours `\u{2501}`/`\u{2501}` (━ ━), and today's `modeFlow:"\u2726"` (✦) against ours `\u{226b}` (≫).
- **Receipts:** `s7-status-marks.png` (both status lines, ours on the left), `s7-ours-thinking-fold.png` and `s7-today-thinking-fold.png`.

- **Lead's answer (TIP 39r193):** this is the owner's design for ours, not a fault. The marks ◆ ◇ ⠂ ∴ ▸, the braille orbit, ⣿ and ━, and the modes, are on his list, and none of them is reported again.
### QS-AIR SUBMIT 8 (14:38:47Z, build 029a6e2dd): ours sends Edit, Write, Grep, Glob, ChangeSet and CrewBoard to the model as deferred tools, where today's loads them; so ours' model searched with `bash grep`, and the turn's tally reads `4 shell commands` where today's reads `1 search · 3 shell commands`
- **Did:** sent the same ten-step prompt in both windows: read three files, search `src/humanize` for `def`, list tests, run pytest, run git status, read a PDF, sum up. Both ran Opus 5.5 at effort high on the owner's login.
- **What the screens show:**
  - Both draw the same row: `Searched for 1 pattern, read 3 files, ran 2 bash commands`.
  - Ours ends the turn with `· 4 reads · 4 shell commands · ctx +34.1k`.
  - Today's ends it with `· 4 reads · 1 search · 3 shell commands · ctx +38.2k`.
- **Why, from the two session records:**
  - Ours' model ran `Bash` with `grep -rn '^def ' src/humanize`. Today's model called `Grep` with pattern `^def `.
  - Ours' record lists 62 tools, 5 of them loaded: Bash, Eval, Read, ScheduleWakeup and ToolSearch. Edit, Write, Grep, Glob, ChangeSet and CrewBoard are all `"deferred": true`.
  - Today's lists 73 tools, 11 of them loaded: those five, plus Edit, Write, Grep, Glob, ChangeSet and CrewBoard.
  - So in ours the model must call ToolSearch before its first edit, write or search, or reach for the shell instead.
- **Also absent from ours' roster:** ApolloReview and ProviderSearch. *Correction:* TIP 39r193, which crossed this post, names both as the owner's design (Apollo is gone, and web search is the browser's), so only the six deferred tools stand here.
- **Records:**
  - Ours: `~/.quicksilver/projects/-Users-user-qs-work-humanize-cbbcf7cb/75ce2cc3-….jsonl`.
  - Today's: `/private/tmp/qs-air/today-home/.mercury/projects/…/22caa3bb-….jsonl`.
- **Receipts:** `s8-ours-tally.png` and `s8-today-tally.png`.

- **Rerun (15:20:00Z, TIP 39r194, build 6f484411f): PASS.**
  - The same ten-step prompt in both, on Opus 5.5 at effort high. Ours ends with `· 4 reads · 1 search · 3 shell commands · ctx +36.8k`, and today's with `· 4 reads · 1 search · 3 shell commands · ctx +38.3k`.
  - Ours' record (`…/3351d06c-….jsonl`) loads Bash, ChangeSet, Edit, Eval, Glob, Grep, Read, ScheduleWakeup, ToolSearch and Write from the first request, out of 63 tools. CrewBoard alone is deferred.
  - Receipt: `s8-rerun-both-done.png`.
### QS-AIR SUBMIT 9 (14:44:24Z, build e40839488): while two crewmates run, ours draws each launch as its own open row with live numbers and leaves the joined notices bare; today's folds the launches at once and puts the live numbers on the joined notices
- **Did:** sent the same prompt in both windows: `Launch two crewmates at the same time: one counts the .py files under src/humanize, the other counts the .py files under tests. Wait for both and report the two numbers.` Both used Opus 5.5 on the owner's login. I took a screenshot about 8 s in and another at the end.
- **Ours, while they run:**
  - `mercury-scout Count py in src/humanize` / `└ claude-opus-5-5 · running for 8s · 6.4k context · 6.2k in · 180 out`, then the same pair of lines for `Count py in tests`.
  - Then `14:42:49 [main] Swarm launched`, `[Count py in src/humanize] joined` and `[Count py in tests] joined`, with nothing after `joined`.
- **Today's, while they run:**
  - `2 mercury-scout crewmates finished ⌄` (folded at once), then `[main] Swarm launched`.
  - Then `[Count .py in src/humani…] joined · 8.7k context · streaming · ~136 tokens so far` and `[Count .py in tests] joined · 8.7k context · streaming · ~103 tokens so far`.
- **At the end both read the same:** the folded `2 mercury-scout crewmates finished` and `joined · landed in Ns · N context`.
- **Receipts:** `s9-crew-running.png` (8 s in) and `s9-crew-finished.png` (the end). Ours is on the left in both.

- **Rerun (15:20:00Z, TIP 39r199, build 6f484411f, with SUBMIT 8's fix): the rows PASS, the speed is still behind.**
  - Ours, 7 s in, draws open launch rows (`mercury-scout Count src py files └ claude-opus-5-5 · running for 3s · usage not reported`) and bare `joined` rows. That is what TIP 39r199 says today's draws, though today's had already finished when I looked this time.
  - At the end both read `2 mercury-scout crewmates finished` and `joined · landed in Ns · N context`.
  - Today's: prompt 15:18:07, `Swarm launched` 15:18:14, crewmates `landed in 5s` and `landed in 6s` (about 15:18:19–20), answer 15:18:25.
  - Ours: prompt 15:18:48, `Swarm launched` 15:18:52, crewmates `landed in 10s` and `landed in 11s` (about 15:19:02–03), answer about 15:19:10.
  - So ours launches sooner (4 s against 7 s), but each crewmate takes about twice as long (10–11 s against 5–6 s), on the same model and effort.
  - Receipts: `s9-rerun-ours-7s.png` and `s9-rerun-both-done.png`.
- **Records (15:31:43Z, TIP 39r201):** the 15:18 rerun's records from both products are committed as they are on disk, in `s9-records/`.
  - Ours (`ours/`): the lead's `3351d06c-….jsonl`, and for each crewmate its `….jsonl.Count src py files.seat` / `.seat.turns` / `.seat.json` (and the same for `Count tests py files`). Also the two result files `….jsonl.a5dq15rm0.json` and `….jsonl.acngb8rh2.json`, and `….jsonl.board.json`.
  - Today's (`today/`): the lead's `d1bf2adb-….jsonl` and `subagents/agent-a4412cx61.jsonl` and `agent-a5idlw4ib.jsonl`.
  - I scanned every file for keys and tokens (sk-ant, sk-, JWT, Bearer, token fields, GitHub, AWS, HF, Google). None holds one, so none was left out. The only addresses inside are humanize's own public author address from its `pyproject.toml`.
  - Both lead records go on past 15:19, because the sessions stayed open for the slash walk.
### QS-AIR SUBMIT 10 (14:44:25Z, build e40839488): after the same two-crewmate turn, ours' tally reads `2 crewmates · 45.0k tokens` and today's reads `2 crewmates · 1.2k tokens · $0.14`: the token count means something else, and the dollar figure is gone
- **Did:** the same two-crewmate turn as SUBMIT 9, in both windows, on the same login and model.
- **Ours:** `· ToolSearch ×1 · 2 crewmates · 45.0k tokens · ctx +4.7k`.
- **Today's:** `· 1 shell command · ToolSearch ×1 · 2 crewmates · 1.2k tokens · $0.14 · ctx +3.8k`. Today's extra shell command is its model's own check.
- **Where:**
  - `mercury/screen/cockpit/turnReceipt.qk:264` adds each crewmate's `totalTokens`, its input included. That is why ours reads 45.0k where today's reads 1.2k for two small counts.
  - The dollar figure is shown only for a source whose `sentOn` starts with `key:` (`delegatedSpendLine`). This login is a subscription, so ours shows none where today's shows `$0.14`.
- **Receipt:** `s9-crew-finished.png`, the bottom row of each window.

- **Rerun (15:20:00Z, TIP 39r198, build 6f484411f, which includes 838f0d52c): PASS.** The same two-crewmate turn reads `2 crewmates · 1.7k tokens · $0.12` in ours and `2 crewmates · 1.3k tokens · $0.14` in today's. The token counts are near each other, and the dollar figure shows on his subscription. Receipt: `s9-rerun-both-done.png`.
### QS-AIR SUBMIT 11 (15:13:18Z, build c2f4fd77a): the takeover's first start stops on a `Settings Warning` for `swarm`, a field the takeover itself carried over from today's settings
- **Did:** TIP 39r196 step 1. I moved ours' home aside, started ours, and answered the trust card with Yes.
- **Ours:** next came a card titled `Settings Warning`:
  - `/Users/user/.quicksilver/settings.json` / `└ Unrecognized field: swarm`
  - `Check for typos, or consult the settings documentation for the supported fields`
  - `The values listed above were skipped; the rest of the file is in effect. …`
  - `1. Remove these fields and continue` / `2. Continue without these settings` / `3. Exit and fix manually`
- **Why it is a fault:**
  - The file was written by ours' own takeover from his today's settings, and swarm is always on in ours by design (TIP 39r193).
  - So a first start that should show no card shows one, and asks the user to fix a file they never wrote.
- **Today's:** no such card on his own home.
- **What I chose:** 2, which changes nothing.
- **Receipt:** `to1-settings-warning.png`.

- **Also (15:20:00Z):** with option 2 chosen, the same card came back at the next start (`s11-again.png`). Option 1 then removed `swarm` from ours' own copy, and the card is gone. His today's settings were not touched.
- **Rerun (15:49:06Z, TIP 39r203, build f8421f78a, which includes a1b06b663): PASS.**
  - I moved ours' home aside a second time to `~/.quicksilver-before-takeover-2`, not deleted, at 15:44:25, and started ours.
  - It went straight to the Boot face. There was no Settings Warning, and no trust card either, since the folder's trust came over from today's.
  - New Session opened in `⊠ sovereign` at `effort max`, as before.
  - Receipt: `s11-rerun-boot.png`.
### QS-AIR SUBMIT 12 (15:13:19Z, build c2f4fd77a): after the takeover, ours' `/logins` disagrees with today's on the same store: OpenAI reads `not ready`, the Google account is gone, and dead keys read as stored where today's reads `refused (HTTP 401)`
- **Did:** opened `/logins` in both windows right after step 2 of TIP 39r196 (view only, nothing chosen): ours on its new home, today's on his own home. No receipt: both views show his addresses and key tails.
- **Ours, under `Sign in · Choose a provider to sign in.`:**
  - `OpenAI — ChatGPT subscription or API key` / `<his address> · not ready`.
  - `Anthropic — …` / `<his address>`.
  - `OpenRouter — …` / `stored key (auth-scoped) …`.
  - `Google Gemini — Google sign-in, API key`, with nothing under it.
  - `Kimi (Moonshot) — …` / `stored key (auth-scoped) …`.
  - `DeepSeek — API key` / `stored key (auth-scoped) …`.
- **Today's, one row each:**
  - `OpenAI — … · <his address>` (no `not ready`).
  - `Anthropic — … · <his address>`.
  - `OpenRouter · refused (HTTP 401)`.
  - `Google Gemini — … · Google account (OAuth)`.
  - `Moonshot · refused (HTTP 401)`.
  - `DeepSeek · refused (HTTP 401)`.
- **So:**
  - The ChatGPT subscription came over but is `not ready`.
  - His Google sign-in for Gemini did not come over at all.
  - Three keys that today's knows are refused show in ours as good stored keys.

- **Rerun (15:49:06Z, TIP 39r203, build f8421f78a, which includes 46cf41e09): PASS, except OpenRouter.** Ours' `/logins` on the new home reads:
  - `OpenAI — …` / `<his address>`, with no `not ready`.
  - `Anthropic — …` / `signed in`.
  - `Google Gemini — …` / `Google account (OAuth)`.
  - `Kimi (Moonshot) — …` / `key refused (HTTP 401) at 2026-12-20T15:42:38Z · /logins moonshot reconnects`, and `DeepSeek — API key` / `key refused (HTTP 401) at 2026-12-20T15:42:38Z · /logins deepseek reconnects`.
  - Still different: `OpenRouter — browser sign-in or API key` / `stored key (auth-scoped) …<key>`, where today's reads `OpenRouter · refused (HTTP 401)`.
  - Hugging Face and GLM read `stored key …` in both. No receipt: the view shows his addresses.
- **Rerun 2 (17:39:55Z, TIP 39r217, build 7c1fae763, on a fresh takeover): FAIL, OpenRouter only.**
  - At 17:35:47 I moved ours' home aside (`~/.quicksilver-before-takeover-3`, kept) and started ours in `~/qs-work/humanize`. It asked nothing: there was no sign-in question and no trust, first-run or Sovereign card. It went straight to the Boot face.
  - Ours' `/logins` at 17:36 reads:
    - `OpenAI — …` / `<his address>`, `Anthropic — …` / `<his address>`, and `Google Gemini — …` / `Google account (OAuth)`.
    - `Kimi (Moonshot) — …` / `key refused (HTTP 401) at 2026-12-20T17:32:38Z   /logins moonshot reconnects`, and the same for DeepSeek.
    - `Hugging Face` and `GLM (Z.AI)` read `stored key (auth-scoped) …<key>`.
  - Still different: `OpenRouter — browser sign-in or API key` / `stored key (auth-scoped) …<key>`. His today's on `~/.mercury` reads `OpenRouter · refused (HTTP 401)` at 17:37, beside `Moonshot · refused (HTTP 401)` and `DeepSeek · refused (HTTP 401)`.
  - No capture: both views show his addresses and key tails.
### QS-AIR SUBMIT 13 (15:22:39Z, build 6f484411f): paraphrase turns on and loads in ours, but its tool fails in a real turn with `No managed browser is installed`: the takeover leaves today's managed browser behind
- **Did:** TIP 39r197. In ours (the home made by the takeover) I opened `/extensions`, moved to paraphrase, and pressed space, then `r`. Then I sent `/paraphrase The old library on the hill opens every morning at nine and closes when the last reader goes home.`
- **It loads:**
  - The row went `◐ reload … turned on · r reloads`, then `● on`, with health `● on`, `adds 1 skill`, and `extensions: 2 on · 0 partial · 0 broken · 1 skill`.
  - Its folder was unpacked when it was turned on: `~/.quicksilver/extensions/bundled/paraphrase/2.0.0-eab108ce183874d2/`, with `mercury-extension.json` and `skills/paraphrase/SKILL.md`.
  - So the installed records that name folders not yet on disk are lazy, not broken.
- **Its tool does not answer:**
  - `× 15:21:29 [Mercury] Paraphrase text: "The old library… when the last reader goes home."` / `└ ▲ Error: No managed browser is installed; run /browser install to use /paraphrase.`
  - The model then said it could not paraphrase and pointed to `/browser install`. The tally reads `· Paraphrase ×1 · ctx +1.4k`.
- **Why:**
  - His today's keeps its managed browser in `~/.mercury/browsers/chrome`, with `browser-profiles` and `browser-shots` beside it.
  - Ours' home after the takeover has no `browsers` folder, and ours does not use today's.
  - So a user moving over loses paraphrase, and anything else that needs the managed browser, until they install the browser a second time.
- **Receipts:** `s13-paraphrase-on.png` and `s13-paraphrase-turn.png`.

- **Rerun (15:49:06Z, TIP 39r204, build f8421f78a, which includes 380fb4ce6): PASS.**
  - Ours' `/browser` reads `resolves: managed-cache — Chrome for Testing 155.0.8059.84 …`, with the path `~/.mercury/browsers/chrome/mac_arm-155.0.8059.84/…` and `managed cache: 155.0.8059.84 (361 MB) · 154.0.8037.57 (359 MB)`. Ours' home has no `browsers` folder, so nothing was copied or downloaded.
  - With paraphrase turned on again in the new home, `/paraphrase The old library on the hill …` answered in a real turn at 15:47: `Paraphrase text: …` / `└ <prose-… from="scribbr.co.uk"> The historic library on the hill opens at 9:00 a.m. and closes when the last reader leaves.`, then the model's notes on the meaning changes. The tally reads `· Paraphrase ×1`.
### QS-AIR SUBMIT 14 (15:54:59Z, build f8421f78a): ours' lead never passes an effort to its crewmates; today's lead passes `effort: low` every time, so ours' crewmates run at high and take longer
- **Did:** TIP 39r206. I sent the same two-crewmate prompt, unchanged, three times in each window: ours on the takeover's home, and today's 1.1.10 in the throwaway home. Both leads ran Opus 5.5 at effort high. Then I read each Crewmate call's input and each crewmate's `totalDurationMs` from the two session records.
- **Today's (`…/d1bf2adb-….jsonl`):**
  - Every Crewmate call carries `"effort": "low"`, in 6 calls out of 6 (8 out of 8 counting the 15:18 run).
  - Each crewmate took: 15:18 run 5.6 s and 6.2 s; run 1 (15:49:58) 5.7 s and 6.1 s; run 2 (15:51:00) 5.1 s and 5.3 s; run 3 (15:52:02) 5.5 s and 6.2 s.
- **Ours (`~/.quicksilver/projects/…humanize…/fbe5fc2a-7baf-4fce-89e7-73899ed844a4.jsonl`):**
  - No Crewmate call carries an effort, in 6 calls out of 6, so the crewmates run at the default, high.
  - Each crewmate took: run 1 (15:49:56) 9.0 s and 9.3 s; run 2 (15:50:57) 6.3 s and 8.9 s; run 3 (15:51:58) 6.8 s and 11.3 s.
- **So:** today's lead picks low three times out of three and ours' never does. Ours' crewmates take 6.3–11.3 s against today's 5.1–6.2 s for the same counts. This is the gap SUBMIT 9 saw.

- **Rerun (17:08:46Z, TIP 39r215, build e863da6c2, which includes 8c4563471 "One kind of crewmate"): PASS.**
  - I sent the same prompt, unchanged, three times in one new session of ours (the takeover's home, `~/qs-work/humanize`, lead on Opus 5.5 at effort high). Each run had answered before the next was sent: prompts at 17:05:51, 17:06:07 and 17:06:23, answers at 17:06:06, 17:06:19 and 17:06:34.
  - Every Crewmate call carries `"effort": "low"`, in 6 calls out of 6. Each call's input holds `cwd`, `description`, `effort` and `prompt`, and no type.
  - Each crewmate took (`totalDurationMs` in the record): run 1 5.2 s and 6.0 s; run 2 5.0 s and 6.1 s; run 3 4.1 s and 5.4 s.
  - That is 4.1–6.1 s, against today's 5.1–6.2 s in TIP 39r206's three runs, and ours' 6.3–11.3 s before the fix.
  - The screen names no kind. The launch rows read `crewmate Count src/humanize py files`, then the fold `2 crewmates finished ▸` and `[Count src/humanize py f…] joined   landed in 4s   10.6k context`. The tally reads `∙ 2 crewmates   872 tokens   $0.05   ctx +1.1k`.
  - Receipt: `s14-rerun-record-extract.txt` (each Crewmate call's input keys and effort, and each crewmate's time, from ours' record `32a1056e-….jsonl`).
### QS-AIR SUBMIT 15 (16:01:35Z, build 6f484411f): `/compact` with nothing to compact explains itself in other words: ours says `the recent turns are kept whole and hold most of the 51.6k tokens`; today's says `a summary would not shrink the 48.8k tokens`
- **Did:** the real-screen slash walk. In both windows, at about 15:30, I typed `/compact` into a session of about 50k tokens. Both outputs are as the session records hold them.
- **Ours:** `Nothing to compact yet: the recent turns are kept whole and hold most of the 51.6k tokens.`
- **Today's:** `Nothing to compact yet: a summary would not shrink the 48.8k tokens.`
- **Also from the walk:** `/browser` prints the same lines in both except the first. Ours prints `driver: built in (DevTools protocol over loopback)`, and today's `driver: puppeteer-core 25.9.0 (bundled)`. That line names ours' own driver, so I am not sending it as a fault.

### QS-AIR SUBMIT 16 (16:08:41Z, build 6f484411f): `/effort`'s `auto` row reads `The model's own default — currently medium` in ours and `— currently high` in today's, for the same model at the same running effort
- **Did:** the real-screen slash walk, about 15:31. Both windows were on Opus 5.5 with `effort high` in the status line, and I typed `/effort`.
- **Ours:** `Opus 5.5 · effort low…max · running high`, then the row `auto    The model's own default — currently medium`.
- **Today's:** the same title and line, then `auto    The model's own default — currently high`. All the other rows match, and both mark `high` as `current`.
- **Where:**
  - Ours words the row as `currently ${modelEffort.resolveEffortTruth(target, "").label}` (`mercury/commands/effort/EffortPopup.qk:25`). With an empty request, `resolveEffortTruth` falls to `getDefaultEffortForModel`, which returns `"medium"` for any model without a launch pin.
  - Today's bundle (`chunk-baeced5b95c55dd2.mjs`) words the row through its own resolver, and that reads `high` here.
  - So a user choosing `auto` is told medium in ours and high in today's. At 14:27, on build 029a6e2dd before the takeover, ours' row also read `currently high`.

### QS-AIR SUBMIT 17 (16:16:01Z, build f8421f78a): after the takeover, ours' default provider is `GLM-5.4 · Z.AI`, from a Z.AI key it calls his most recent sign-in at 15:06 UTC; his today's on the same store says `Fable 5.2 · Anthropic`
- **Did:** opened `/defaultprovider` in ours on the home its takeover made at 15:44 from his today's store. Then, at 16:12, I opened `/defaultprovider` in his own today's on its own `~/.mercury` (a pty, view only). This is the same store, as TIP 39r211 asks.
- **Ours:** `Default: GLM-5.4 · Z.AI · the most recent sign-in (API key, 2026-12-20 15:06 UTC) · the newest recorded row this sign-in can us…`
- **Today's:** `Default: Fable 5.2 · Anthropic · the most recent sign-in (OAuth sign-in, 2026-12-20 13:41 UTC) · the newest row this sign-in can use (a confirmed Max 20x subscription). The default is the provider of the most recent sign-in; …`
- **So:**
  - Ours ranks his Z.AI key as signed in at 15:06 UTC, the minute of ours' first takeover. That makes Z.AI the provider of his most recent sign-in, where his own ledger says Anthropic at 13:41.
  - Anything that falls back to the default provider picks GLM-5.4 in ours and Fable 5.2 in today's.
  - His today's own default did not change: it still reads Anthropic, as above.

- **Rerun (17:39:55Z, TIP 39r217, build 7c1fae763, the same fresh takeover): PASS for the provider and the first chat. The default's model still differs.**
  - Ours' `/defaultprovider`: `Default: Opus 5.5   Anthropic   the most recent sign-in (OAuth sign-in, 2026-12-20 13:41 UTC)   Fable 5.2 needs a confirmed Max 20x tier (this subscription's tier is not known yet); Opus 5.5 is the newest row this sign-in can use.`
  - His today's: `Default: Fable 5.2 · Anthropic · the most recent sign-in (OAuth sign-in, 2026-12-20 13:41 UTC) · the newest row this sign-in can use (a confirmed Max 20x subscription).`
  - So ours now ranks his sign-ins as today's does: Anthropic, 13:41 UTC, with no Z.AI and no GLM-5.4.
  - The first chat opens on the same model in both: ours `ready   Opus 5.5   max`, today's `ready · Opus 5.5 · max`. Both Boot faces read `Model Opus 5.5`. That is his own pick (`engine.model: claude-opus-5-5` in his settings), which comes before the default in both.
  - Left: ours doesn't know his subscription's tier, which today's has confirmed as Max 20x. So ours' default model is Opus 5.5 where today's is Fable 5.2. A start with no model picked would open on different models.
### QS-AIR SUBMIT 18 (16:25:20Z, build f8421f78a): left idle for 10 minutes, ours uses about six times today's CPU (14% of a core against 2%); its window redraws the prompt line every second
- **Did:** Row 5. One session of each sat in a 120×40 pty, each on its own daemon: ours on the takeover's home, today's on the throwaway home. Each had done a five-crewmate turn at 16:03. Nothing touched either daemon after 16:13. I summed every process's CPU time in each product's tree over 60 s, twice: at 16:20 and at 16:23 (10 idle minutes).
- **Ours:**
  - 8.26 s, then 8.54 s of CPU a minute, which is 13.8–14.2% of one core.
  - By process: the window (`quicksilver`) 5.66–5.80 s, the runner 1.71–1.79 s, the daemon 0.89–0.95 s.
- **Today's:**
  - 1.09 s, then 1.41 s a minute, which is 1.8–2.4% of one core.
  - By process: the window (`mercury`) 0.95–1.27 s, the runner 0.10 s, the daemon 0.04 s.
- **What the windows draw at idle:**
  - Over 30 s, ours' window wrote 937 bytes/s to its terminal and today's 272 bytes/s.
  - A side panel's countdown ticks once a second in both. Ours also redraws its prompt line (`Type a prompt, or / for commands`) on every tick.
- **Memory at the same moment:** ours 62.6 MB in all, today's 416 MB (Row 5).
- **Machine:** on AC power at 100%, with no thermal or performance warning recorded (`pmset -g therm`).

- **Rerun (17:32:15Z, TIP 39r217, build 0779f1f21, which includes 313972935 "An idle screen draws nothing"): FAIL.**
  - I started one session in each, ours in `~/qs-work/humanize` and today's 1.1.10 in the throwaway home. Each took one real turn (`Reply with the single word: ready.`, answered at 17:19:28 and 17:19:31) and then sat idle from 17:19:45.
  - The CPU used in the 60 s from 17:29:55 (as in Row 5): ours 6.33 s, 10.55% of one core; today's 1.17 s, 1.95%.
  - Ours by process, over 20 s right after: the window 1.27 s (6.4%), the runner 0.62 s (3.1%) and the daemon 0.31 s (1.6%).
  - What did change: no row of ours' screen changed in 6 s (sampled every 0.5 s), so the prompt mark no longer moves. Today's screen is still too.
  - Both windows still write about 200 bytes a second to the terminal while idle: ours 3,870 bytes in 20 s, today's 4,095. So the bytes are not what sets them apart; the CPU is.
  - Memory then: ours 49.8 MB, today's 360 MB.
### QS-AIR SUBMIT 19 (16:35:24Z, build f8421f78a): picking a running local model in `/localsetup` shows `ready · local/qwen3.5:0.8b`, but ours sends the next message to Claude Opus 5.5 on his subscription; Ollama never gets the request. Today's sends it to Ollama.
- **Did:** Row 6. His Ollama 0.40.18 already held `qwen3.5:0.8b` (1.2 GB) on disk, so nothing was downloaded.
  - Ours' `/localsetup` walked its steps: find a server, find Ollama at `/Applications/Ollama.app`, then `open -a Ollama`.
  - Ollama's own first start asked for Touch ID or a password to install its CLI. I pressed Cancel. That held the server back past ours' 1-minute wait, so step 3 failed. The server came up once the dialog was gone.
  - A second `/localsetup` showed `RUNNING HERE · 1 server · Ollama on 127.0.0.1:11434` / `qwen3.5:0.8b 1.2 GB serving`. I picked it, and the card read `ready · local/qwen3.5:0.8b`, with `✓ the model qwen3.5:0.8b · served by Ollama 0.40.18`, `✓ the engine Ollama 0.40.18 at http://127.0.0.1:11434`, `✓ start it serving at http://127.0.0.1:11434`. The status line read `ready · local/qwen3.5:0.8b`, and the side panel `local · no metering · ctx — 128k`.
- **Ours, three turns:**
  - `16:30:18 In one short sentence: what is 2 plus 2?` → `16:30:19 2 plus 2 is 4.`
  - `16:31:48 Name one colour in one word.` → `Blue.`
  - After a second pick closed with Enter: `16:32:53 Name one fruit in one word.` → `Apple.`
  - Each answer came within a second. Ours' session record names `"model":"claude-opus-5-5"` for each.
  - Ollama's `server.log` holds no `/api/chat`, `/api/generate` or `/v1/…` request in that span, only `/api/ps`, `/api/version`, `/api/tags` and `/api/show`, and no runner loaded.
  - After each turn, ours' status line went back to `ready · Opus 5.5`.
- **Today's (1.1.10, throwaway home, same Ollama, same pick, same card):**
  - `16:34:14 Name one fruit in one word.` → `16:34:22 I'll give you an example of a fruit in one word: Apple.` / `16:34:36 The answer to "name one fruit in one word" is Apple.`
  - Ollama logged `POST "/api/chat"` twice, at 16:34:36 and 16:34:37 (7.0 s and 7.3 s), and the status line stayed `ready · local/qwen3.5:0.8b`.
- **So:** in ours the local pick shows on screen but does not take. Every turn goes to the cloud model on his subscription while the screen says local and no metering.

### QS-AIR SUBMIT 20 (16:41:16Z, ours on build 029a6e2dd at 14:28, today's 1.1.10 at 16:40): a queued prompt answered in the running turn gets an extra row in ours, `answering your 14:28:51 message`; today's draws no such row
- **Did:** the same test in both, in Sovereign mode on Opus 5.5. I sent `Run the shell command: sleep 20; echo slept. Then reply with the single word done.`, and 5 s later typed and sent `What is 7 times 6? Answer with the number only.`
- **Both, while running:** `queued   [user] ❯ What is 7 times 6? …` above the spinner. Afterwards the queued line sits in the transcript with its own time, and both answer `42` then `done` in one turn.
- **Ours:** `14:28:51 [user] ❯ What is 7 times 6? …`, then `answering your 14:28:51 message`, then `14:29:11 [Mercury] 42` / `done` / `· 1 shell command · ctx +798`.
- **Today's:** `16:40:19 [user] ❯ What is 7 times 6? …`, then `✻ thinking… ⌄`, then `16:40:36 [Mercury] 42` / `done` / `∙ 1 shell command · ctx +1.2k`, with no `answering your …` row.

### QS-AIR SUBMIT 21 (16:41:16Z, same builds): Esc during a shell call: ours' row under `Interrupted 1 bash command` reads `Interrupted by user: the operator stopped this Bash call on purpose.`; today's reads `Shell command failed / [Request interrupted by user] / Exited with code 137 / [session env scrubbed: …]`
- **Did:** the same test in both, in Sovereign mode on Opus 5.5. I sent `Run the shell command: sleep 30; echo slept2. Then write a 200-word story about a lighthouse.` and pressed Esc while `sleep 30` ran (ours at 14:29, today's at 16:39).
- **Ours:** `× 14:29:58 [Mercury] Interrupted 1 bash command ▸` / `└ Interrupted by user: the operator stopped this Bash call on purpose.` / `▲ the interrupt ended Bash — the turn is over`.
- **Today's:** `✕ 16:39:13 [Mercury] Interrupted 1 bash command ⌄` / `└ Shell command failed` / `[Request interrupted by user]` / `Exited with code 137` / `[session env scrubbed: MERCURY_AGY_…, …, NODE_COMPILE_CACHE — Mercury's own stamps, not the operator's; inherit_session_env: true keeps them]` / `▲ the interrupt ended Bash — the turn is over`.
- **So:** ours' row drops the exit code and the env-scrub note, and words the stop as the operator's. The first and last rows read the same in both.

- **Rerun (17:35:30Z, TIP 39r220, build 7c1fae763, which includes e9846c967): PASS for the result rows. Ours has also lost the last row.**
  - I sent the same prompt in both, in Sovereign mode on Opus 5.5, and pressed Esc about 3 s in, while `sleep 30` ran: ours at 17:34:19, today's at 17:34:30.
  - **Ours:** `✕ 17:34:17 [Mercury] Interrupted 1 bash command ▸` / `└ Shell command failed` / `[Request interrupted by user]` / `Exited with code 137` / `[session env scrubbed: MERCURY_CONCOURSE_WORKER, MERCURY_EFFORT_LEVEL, MERCURY_ENTRYPOINT, MERCURY_MODEL, MERCURY_SEATS, MERCURY_SESSION_HOME, MERCURY_SPAWNED_BY, MERCURY_SPAWNED_ENV, MERCURY_WORKER_PARENT_PID — Mercury's own stamps, not the operator's; inherit_session_env: true keeps them]`, then the tally `∙ 1 shell command   ctx +12.3k`.
  - **Today's:** `✕ 17:34:28 [Mercury] Interrupted 1 bash command ⌄` / `└ Shell command failed` / `[Request interrupted by user]` / `Exited with code 137` / `[session env scrubbed: MERCURY_AGY_EXEMPT_GENERATION, … — Mercury's own stamps, not the operator's; inherit_session_env: true keeps them]` / `▲ the interrupt ended Bash — the turn is over`, then `∙ 1 shell command · ctx +13.8k`.
  - So the rows under the interrupted call now read as today's. Both have the same blank rows, and the scrubbed names differ only because each process has its own environment.
  - What is different now: ours no longer draws `▲ the interrupt ended Bash — the turn is over`. It is not on ours' screen or in ours' record. Ours drew it at 14:29, and today's draws it. If that row falls under TIP 39r216's rule, this is by design.
### QS-AIR SUBMIT 22 (17:40:14Z, build 7c1fae763): after a fresh takeover, ours opens its sessions in Flow, though the takeover saved his Sovereign choice in ours' settings (`guardrails.mode: "sovereign"`). His today's opens in Sovereign
- **Did:** TIP 39r217's fresh takeover at 17:35:47 (ours' home moved to `~/.quicksilver-before-takeover-3`), then a first start in `~/qs-work/humanize` and Enter on New Session.
- **Ours:**
  - The session's mode line reads `≫ flow on (shift+tab cycles)` from its first frame, and still did at 17:39.
  - Ours' own `~/.quicksilver/settings.json`, written by the takeover at 17:35:47, holds `guardrails.mode: "sovereign"`, beside `guardrails.sovereignConsentSeen: true` and `engine.model: claude-opus-5-5`.
- **Today's (his `~/.mercury`):** a new session opens with `⊠ sovereign mode on — all tool calls auto-approved`. That is his Boot Menu choice, kept in his `boot-env.json` as `MERCURY_SKIP_PERMISSIONS=1`.
- **So:** TIP 39r196 says ours opens in the mode his today's opens in ("his Boot Menu choice comes over with his settings; a home with nothing saved opens in Flow"). The choice reached ours' settings, but ours doesn't open in it. A user who runs today's in Sovereign gets Flow in ours.

### QS-AIR SUBMIT 23 (17:58:53Z, build 7c1fae763): ours' `LspMoveSymbol` moves a function into a new file but leaves its importer pointing at the old module, so the package no longer imports. It reports `0 error(s)`. Today's refuses the same move here.
- **Did:** Row 2, batch D, in a scratch copy of humanize (`/private/tmp/qs-air/row2/ours`). The model's call was `LspMoveSymbol {"filePath": "…/src/humanize/lists.py", "line": 13, "character": 5, "targetPath": "…/src/humanize/lists2.py", "apply": true}` on the function `natural_list`. Then came `LspMoveFile` from `lists2.py` to `lists3.py`. Real turn, Opus 5.5.
- **Ours:**
  - `Python moveSymbol (Rope) Applied 2 edit(s) across 2 file(s): src/humanize/lists.py (1) src/humanize/lists2.py (1, created) Post-apply diagnostics: 0 error(s), 1 warning(s) … warning: src/humanize/lists.py:10:12 Pyright reportUnsupportedDunderAll "natural_list" is specified in __all__ but is not present in module`.
  - `src/humanize/__init__.py:16` still reads `from humanize.lists import natural_list`. `PYTHONPATH=src python -c 'import humanize'` fails with `ImportError: cannot import name 'natural_list' from 'humanize.lists'`.
  - The Rope that ran is ours' own, `~/.quicksilver/vendor/rope/1.16.0-darwin-arm64/rope-1.16.0-py3-none-any.whl`. Nothing was installed into the project's `.venv`.
- **Today's (1.1.10, same copy, same venv):** `Refactor refused: Rope is not available to …/row2/today/.venv/bin/python, the Python Mercury ran for this p…`. It names `rope==1.16.0` in `.venv` as what is missing, and changes nothing.
- **So:** the tool's line is "move a declaration between files with its uses". Ours moves the declaration and none of its uses, and its post-apply check looks only at the two files it edited. A user's package breaks while the tool reports no error.

### QS-AIR SUBMIT 24 (18:54:53Z, build 7c1fae763): ours has no `/kill` or `/unkill`, today's per-session kill-switch for a tool or capability
- **Did:** Row 1's held-back commands, in a session of each, side by side (ours in a scratch copy on the fresh takeover's home; today's 1.1.10 on the throwaway home). I typed `/kill` and `/unkill` into the `/` menu, then ran each with no argument.
- **Today's:**
  - The menu lists `/kill  Disable a tool/capability for this session (kill-switch); no arg lists current kills` and `/unkill  Re-enable a tool/capability previously killed this session`.
  - `/unkill` answers `No capabilities killed this session.`
- **Ours:**
  - The menu has no row for either. Typing `/kill`, `/ki` or `/disable` offers only the skill commands, `/mcp` and `/voice`.
  - `/unkill` answers `Unknown command: /unkill   /help lists commands`.
- **So:** a user who turns a tool off for one session with `/kill` in today's has no way to do it in ours. Every other held-back command is in both menus, with the same description.

### QS-AIR SUBMIT 25 (19:13:22Z, build 7c1fae763): once ours draws a code block, a `node` grammar host runs under the window, and Terminal names it. The title reads `quicksilver ▸ node`, and the red button's sheet names `node, quicksilver (3)`
- **Did:** a new Terminal.app window (80×24, an interactive zsh), ours in `~/qs-work/humanize`, New Session, then one real turn whose answer held a table and a Python code block (19:05:45).
- **Ours:**
  - From that turn on, the title reads `user — ◆ Mercury — quicksilver ▸ node — 80×24`.
  - The red button's sheet reads `Closing this window will terminate the running processes: node, quicksilver (3).` I pressed Cancel.
  - `ps -t ttys007` lists the window process, its quicksilver child and `~/.quicksilver/vendor/node/26.14.0-darwin-arm64/bin/node ~/.quicksilver/vendor/sidecar/b26a19f65ae7cda5/grammar-host.cjs`. That is a child of the window process, started 16 s after it, when the code block was drawn.
  - Its fds 0–2 are unix sockets and fd 11 is `/dev/null`, so it holds no terminal fd. Terminal names it all the same.
  - The grammar host is what colours the code block. Today's draws code blocks in plain white.
- **Before it:** at the Boot face (SUBMIT 4, rerun 3) the title was `quicksilver ▸ quicksilver` and the sheet `quicksilver (3)`.
- **kill -9:** a kill of the window process (19:12:16Z) took the grammar host with it. Nothing stayed on the terminal, and zsh's `stty -a` read `icanon isig iexten echo …`.
- **Today's 1.1.10** names `▸ node` in every window, because it is a node program.
- **So:** TIP 39r215's aim, "a terminal that names a window's processes names quicksilver alone", holds only until the first code block. From then until the window closes, Terminal names node.
- **Receipts:** `s25-ours-title-node.png` and `s25-ours-close-sheet-node.png`.

## Rows, as seen on the real screen (14:19–14:54, two Terminal windows side by side)

Every model turn here is real: Opus 5.5 at effort high on the owner's Claude login. Ours found that login after the migration in SUBMIT 2. Today's 1.1.10 runs in a throwaway home (`HOME=/private/tmp/qs-air/today-home`), which I signed in to the same Claude account through the browser at 14:31.
- That sign-in raised a macOS dialog, `Keychain Not Found — A keychain cannot be found to store "user"`, because the throwaway home has no keychain. I pressed Cancel, never "Reset To Defaults".
- Today's then said `Credentials are stored in plaintext on disk`.
- The owner's own `~/.mercury`, its daemons 5041 and 6730, and his keychain were not touched.

### Row 1: slash commands, walked on the real screen (15:28–15:42 and 16:06–16:12)
**How.** Ours ran on the takeover's home (his settings) and today's 1.1.10 on the throwaway home, side by side in two Terminal windows, both on Opus 5.5. Each command was typed once in both windows, and each window's text was read back from Terminal 2.2 s after Enter, then closed with one Esc. Printed output was checked against both session records.

**What these rows can show.** Per TIP 39r211, a row that depends on the home's state (settings, sign-ins, sessions) can only be judged on the same home's config. Such rows are marked *state* below and are not faults on this evidence.

**First pass ended early.** `/keybindings` opened `keybindings.json` in `$EDITOR` (nano) in both, and the next 32 commands of the first pass were typed into nano. I quit nano without saving (both files are intact, valid JSON), and walked those 32 again.

| command | verdict | what the screens showed |
|---|---|---|
| /accounts | same, *state* | Same view and header (`tokens never shown · identity is live-verified …`). The slots differ by home. |
| /advise | same, *state* | Same line. Ours names his pinned advisor model and interval (`gpt-6-astra · every 20 minutes`). |
| /agents | same | `Mercury — agents · agent studio`, `Agents (2)` |
| /appearance | same | theme, accent and motion view |
| /audit, /code-review, /extension-maker, /loop, /provider-apis, /skillify, /hooks | not compared | Each starts a model turn (a skill), which Esc stopped after 2.2 s. Both draw `⨯ Interrupted · What should Mercury do instead?`. |
| /bootmenu | same | Boot Settings opens in both. Today's also lists `Aseprite dev lanes` (gone from ours by design). |
| /browse | same | `Mercury · files` with `HUMANIZE · ⌥ main · 2 changed` |
| /browser | same but one line | The lines match except the driver: ours `built in (DevTools protocol over loopback)`, today's `puppeteer-core 25.9.0 (bundled)`. |
| /caching | same | prompt-caching table |
| /capabilities | same, *state* | Same view. The counts differ by home (452 rows in ours, 493 in today's). |
| /cloud | same | |
| /compact | same | SUBMIT 15, closed by TIP 39r211 (one rule, different sessions) |
| /concourse | same | Same board and keys. Ours' current session still showed its first prompt as its title, where today's had an auto title; the session was 15 min old. |
| /config | same layout, *state* | 87 settings in ours, 89 in today's (`Memory recall ranking` is not in ours' first page, `Memory limit` is). To compare on one home's config. |
| /context | same | Both print `? contentReplacementState absent — no budget transform in this lane` |
| /copyedit | same | Humanizer list, `8.0 GiB memory · 5.3 GiB for a model` |
| /crew, /crewmates | same | |
| /critter | same | |
| /daemon | same | Ours `v2.0.0`, today's `v1.1.10`. The worker counts follow the sessions. |
| /debug, /deep-research, /image-generation, /mcp-smithy, /mercury-docs, /skill-forge, /update-config | same | the same usage line |
| /defaultprovider | differs | SUBMIT 17, checked on the same store |
| /diff | same | |
| /effort | same | SUBMIT 16, closed by TIP 39r211 (`launchEffortUnpins` came over in his config) |
| /export | same | `Export conversation · N lines · N KiB · 1. Copy to clipboard 2. Save to file` |
| /extensions | Craft | SUBMIT 5, the owner's decision |
| /feedback | same | `Feedback — which kind?` |
| /general | same | `usage: /general <text>` |
| /goal | same | `No goal set. Usage: /goal <goal>` |
| /health | same, *state* | `Mercury · health · ● OK`: 135 checks in ours, 130 in today's |
| /help | same | |
| /imagesetup | same | Only the media path differs by home |
| /keybindings | same | Both open the file in `$EDITOR`: `Opened ~/.quicksilver/keybindings.json` / `~/.mercury/keybindings.json — /keys shows the map` |
| /keys | same | |
| /keysetup | same steps | Ours, on his real home, printed `Configured Terminal: Option-as-Meta enabled · Terminal's bell silenced`. It wrote `useOptionAsMetaKey=true` and `Bell=false` into his Terminal profile `Basic`, which already had those values (checked against its own backup, so nothing changed), and it rewrote `~/Library/Preferences/com.apple.Terminal.plist.bak`. Today's, on the throwaway home with no `~/Library`, printed `Backing up the Terminal preferences failed — bailing out.` Neither asks first. |
| /llmhost, /localsetup | same | Only paths differ by home |
| /logins | *state* | SUBMIT 12 covers it |
| /lsp | same | |
| /mcp | same box | Same placement. The server count follows the Craft decision (ours has 1, today's 4). |
| /memory | same | |
| /model | *state* | Same layout (Row 1 earlier) |
| /palette | same | |
| /permissions | same | `Permissions: Allow Ask Deny … 1. Add a new rule…` |
| /rename, /rewind, /schedule, /title, /update-notes, /workbench | same | Nothing that differs was on either screen at 2.2 s |
| /run | same | `Mercury — run · live run inspector` |
| /runs | same | `Mercury — runs · 0 active` / `no mission tasks and no background runs` |
| /seats, /team | same | |
| /sessions | same, *state* | The lists follow the sessions |
| /skills | same | |
| /submodels | same layout, *state* | His Advisor model is shown in ours |
| /trace | same | Same view. Ours `input→frame 1.8ms`, today's `14.0ms` (see Row 5). |

**The held-back commands, walked 18:18–18:54** in one session of each: ours in a scratch copy on the fresh takeover's home, today's 1.1.10 on the throwaway home. `/exit` was done earlier (PASS). Every description in the `/` menu matches word for word, except `/kill` and `/unkill`, which ours lacks.

| Command | Ours | Today's | Verdict |
|---|---|---|---|
| /zen | `zen on — rails hidden   saved for later boots`, then `zen off — rails back   saved for later boots` | the same, with ` · ` | same (set back to off) |
| /codemode | `Code mode is on for this session.`, then `… off …` | the same; in Default mode it first says `Code mode runs in Flow or Sovereign mode, and this session is in Default…` | same |
| /vim | `Editor mode set to vim — saved for later boots. Escape toggles between insert and normal mode.`, then `Editor mode set to normal — saved for later boots. Standard readline key bindings …` | same | same (set back to normal) |
| /mouse | `mouse capture OFF: native terminal select/copy …`, then `mouse capture ON — clickable TUI (rails   tabs   cards) …` | same | same (back on) |
| /whisper | with no argument nothing is posted | same | same |
| /jev | the JEV panel: `on   OpenRouter   key stored   spend $0.00 / $20.00   ready` | the same panel, off and without a key in the throwaway home; its doors line also names the Boot Menu | same (state); ours says `ready` for a key OpenRouter refused at 17:45 (SUBMIT 12) |
| /computerpilot | with no argument: `Computer Pilot is on. /computerpilot off removes it.` | same | same |
| /review | with no argument, a model turn that lists open PRs (`git remote -v; gh pr list …`) | the same; it found no `gh` on its PATH and turned to GitHub's API | same (I stopped both with Esc) |
| /verify | a verifier crewmate: `VERDICT: FAIL` on the one tracked change (`pytest.importorskip("pytest_benchmark")` names the wrong plugin) | the same verdict, for the same reason | same |
| /orient | proposed a new MERCURY.md for approval and left the existing one alone | the same (its draft went to its scratchpad) | same |
| /handoff | `Started from the note the last session left, written 18:51 (2,873 characters).` | `… written 18:53 (85 characters).` | same |
| /restart | a fresh chat on the same build | same | same |
| /clear | a fresh chat, `no prompts yet` | same | same |
| /kill, /unkill | not in the menu; `/unkill` answers `Unknown command: /unkill   /help lists commands` | `/unkill` answers `No capabilities killed this session.` | **missing (SUBMIT 24)** |
| /voice | not run. Turning it on downloads the speech model and needs the microphone, which would put a macOS prompt on the shared screen | — | inconclusive; the menu descriptions match |

- Never: `/logout`, `/phone`, `/copy` (the shared clipboard) and `/usage` (the owner's rule). The Craft commands, `/swarm` and `/swarmchat` are design.

### Row 2: tools, each used once in a real turn (17:41–18:16, both on Opus 5.5, his Claude login)
- **How:**
  - Eight prompts in scratch copies of the repository (`/private/tmp/qs-air/row2/{ours,today}`), Sovereign mode in both. Ours ran on the fresh takeover's home, today's 1.1.10 on the throwaway home.
  - Each prompt asked for a list of tools, once each and in order, with one line per tool. I compared every call's input and result in the two session records.
  - Each product lists its own tools on request: ours 63, today's 73.
- **Used earlier, in real turns in both:** Read, Bash, Eval (py and js), WebFetch, ToolSearch and Crewmate. The Eval rows draw the same, and both fetches return the body without `<head>`.

| Tool | Ours | Today's | Verdict |
|---|---|---|---|
| Write | `File created successfully at: …` | same | same |
| Edit | `1 occurrence replaced; changed line 1` | same | same |
| ChangeSet | `Applied plan … 2 file(s), 0 hunk(s), verified by reread` | same | same |
| Glob | `b.txt a.txt notes.txt requirements-mypy.txt` | same | same |
| NotebookEdit | `File has not been read yet. Read it first before editing it.` (the model had made the notebook with Bash) | the same refusal | same |
| AstSearch | `number.py:144:1-204:18 [function_definition] def intcomma(…)` | same | same |
| AstEdit (dry run) | `Dry run — 1 match in 1 file would change; nothing written.` | same | same |
| Structure | `scratch.ts:1:1 [FunctionDeclaration] hi` | same | same |
| LspRead | the document symbols of `lists.py` | same | same |
| LspRequest (hover) | `mercury-pyright · textDocument/hover` on `intcomma` | same | same |
| LspRename (preview) | `25 edits across 6 files` | same | same |
| LspCodeAction | `No code actions offered at src/humanize/lists.py:1:1.` | same | same |
| LspFormat | `No claimant can formatDocument this file … install ruff` | same | same |
| LspMoveSymbol | moves `natural_list` with its own Rope but leaves its importer, so the package no longer imports; reports `0 error(s)` | `Refactor refused: Rope is not available to …/.venv/bin/python` | **broken (SUBMIT 23)** |
| LspMoveFile | `Moved scratch.ts → scratch2.ts mercury-ts reported no import edits for this move.` | same | same |
| Test | ran `tests/test_lists.py` through the venv's pytest; passed | same | same |
| Git | `main @ 064703fc … 7 changed file(s)` | same | same |
| Transaction | `unsaved record [open] auto: 3 change(s) in 3 file(s)` | same | same |
| Grep | `src/humanize/number.py:224:def intword(…)` | same | same |
| WebSearch | the first call (17:44) failed: `No source answered; … DuckDuckGo page scraping is on …`; a second at 17:46 answered through Bing | answered both times through the provider's own search | differs: one failure in two calls (the search road itself is the owner's design) |
| Recall | `No memory matched.` | same | same |
| Retain, Correct | without `remember:` the memory gate refused both; with it, `1 stored` and `retract landed on the pending row` | same | same |
| Reflect | `[no synthesis — nothing recalled — nothing to synthesize]` | same | same |
| RecordConvention | `Recorded in MERCURY.md (born now)` | same | same |
| ContextLeft | `Context: … of 1,000,000 tokens used … measured on the wire` | same | same |
| Inspect | `this seat [seat] model claude-opus-5-5 (Opus 5.5) · effort max` | same, effort high (each home's setting) | same |
| Document | PDF.js inspect of `sample.pdf` (1 page) | same | same |
| JevEval | `invalid key — OpenRouter answered 401 at 17:45; replace the key in /logins` | no such tool (JEV is off in the throwaway home) | state; ours' `/logins` still shows that key as stored (SUBMIT 12) |
| Skill | `mercury-docs` ran (`Launching skill: mercury-docs`) | same | same |
| Monitor | `Monitor started …`, then `tick 1`–`tick 3` | same | same |
| Bash in the background, TaskStop | `Stopped task … (exit code 137). The stop ended 2 processes.` | same | same |
| Service | start, wait (`READY`), stop | same | same |
| Launch | `lp-7407c187ae1c [test/python] run all tests (pytest)` | same | same |
| CronCreate, CronList, CronDelete | one run in 10 minutes, listed, `Cancel submitted` | same | same |
| ScheduleWakeup | armed for 60 s; fired at 18:15:03 and was answered | armed; fired at 18:05:02 and was answered | same |
| EnterWorktree, ExitWorktree | a worktree under `.quicksilver/worktrees/`, then removed | the same under `.mercury/worktrees/` | same |
| Browser | `open: https://example.com/ [200] — Example Domain` in Chrome for Testing 155 | `browser unavailable: no managed browser` (the throwaway home has none) | state |
| Checkpoint, Rewind | checkpoint taken; rewound with a report carried back | same | same |
| CrewBoard | a post without `kind` is refused (`A post needs kind and text.`), then posted and read back | same | same |
| Crewmate, ResumeCrewmate | `pong`, then resumed | same | same |
| ListMcpResources | `No resources found.` | same | same |
| ReadMcpResource | not run: no connected server exposes a resource | the same | inconclusive in both |
| lease_take, lease_list, lease_release, lease_transfer | held, listed, released; a transfer to a missing seat errs | same | same |
| render_tui | a 40×10 PNG of the opening screen | `render_tui unavailable: no Mercury source checkout beside the build` | state (today's runs from an install, ours from its source) |
| Debug | pytest under the debugger, stopped at the breakpoint in `test_natural_list`, then disconnected | same (its first launch named the wrong program, the model's slip) | same |
| Journey | `[succeeded] README.md exists in this folder` | same | same |
| AskUserQuestion | the same card: `☐ Colour / Which colour do you pick? / ❯ 1.red … 3. Type something. 4. Chat about this`; answered | same | same |
| Sleep | `Slept for 2s` | same | same |
| Computer (`displays`) | `displays: 0 — 1440×900 pt at (0, 0), scale 2, primary` | same | same |
| ProviderSearch, ApolloReview, the nine Craft tools | absent | present | the owner's design |

- **Speed is not compared here.** Ours runs at effort max, his own setting brought over by the takeover, and the throwaway today's home at high. So ours took longer: batch D took 6 minutes in ours against 34 s in today's.
- **Permission cards (Default mode):**
  - Ours: `touch /private/tmp/qs-air/card-test.txt` brought `Bash command / … / Create empty file card-test.txt / in ~/qs-work/humanize / Do you want to proceed? / 1. Yes / 2. No, and tell Mercury what to do differently (esc)`, with the key line `esc cancel · tab amend · ctrl+e explain` and `⚑ 1 needs you · ctrl+x c board`.
  - Today's: `.venv/bin/pytest -q tests/test_number.py` brought the same frame with a third choice, `Yes, and don't ask again for this command: …`.
  - These were different commands, so the same command in both is still to do. A read-only `ls tests | head -3` ran in ours' Default mode without a card.
  - Receipts: `r3-ours-default-bash-card.png` and `r3-today-default-bash-card.png`.

### Row 3: a user's day
- **The ten-step turn, in both:**
  - Reading three files, search, list, pytest (241 passed), git status, the PDF read (one page, text `Dummy PDF file`) and the three-line summary are right in both.
  - The marks are the owner's design (TIP 39r193). The tally differs (SUBMIT 8).
- **Queued prompt (ours, 14:28):**
  - I typed a second prompt during a 20 s shell turn. It showed as `queued   [user] ❯ What is 7 times 6? …` above the spinner.
  - It was taken into the running turn at 14:28:51: `answering your 14:28:51 message` / `42`, then `done`. Both answers were right, in one turn.
  - Today's (16:40, Sovereign): the same `queued` row, and both answers in one turn. It has no `answering your … message` row (SUBMIT 20).
- **Esc mid-turn (ours, 14:29):**
  - Ours drew `× Interrupted 1 bash command ▸` / `└ Interrupted by user: the operator stopped this Bash call on purpose.` / `▲ the interrupt ended Bash — the turn is over`, and the prompt came back at once.
  - Today's (16:39, Sovereign): the same first and last rows. Its middle row reads `Shell command failed / [Request interrupted by user] / Exited with code 137 / [session env scrubbed: …]` (SUBMIT 21).
- **Python and JS cells, web fetch:** the same in both, as in Row 2.
- **Two crewmates with notices:** both work and both get the counts right (7 and 7). The live rows differ (SUBMIT 9), and so does the tally (SUBMIT 10).
- **`/model` and `/effort`:** as in Row 1.
- **Two windows on one project (ours):**
  - The second window shared the one daemon and added only its own two processes. Both footers read `2 sessions on`.
  - The second window's turn worked: `Hello.` / `· no tools ran this turn · ctx +9.1k`.
- **Resume after quit (ours):**
  - I quit with ctrl+c ctrl+c, opened ours again and chose `Continue Last`. That brought back the last-active session with its transcript and `✓ resumed clean · 1 turn · last active 7m ago · main · 1 uncommitted (+2/−0) · health ✓ certified`.
  - Today's (16:41): the same card, `✓ resumed clean / 4 turns · last active 1m ago · Bash×2 / main · 1 uncommitted (+2/-0) · health ✓ certified · 1h`. Ours' card had no tool count because its session had run no tool.
- **Mode cycle (ours):** shift+tab from Sovereign went to Default, with no mode line and a grey prompt border, as in today's. Ours still opens in Sovereign, not Flow (SUBMIT 3).

### Row 4: the owner's rules
- **ctrl+c ends a session: PASS, same in both.** Two presses 0.3 s apart print `Session saved. Reopen it any time with /sessions.`. One press at an idle prompt shows nothing a second later. (The earlier pyte test pressed more than 3 s apart.)
- **Closing the last window ends the daemon: PASS.** Every ours process ended after `/exit` and after ctrl+c ctrl+c on the last window. Today's throwaway daemon ended as well.
- **Two windows, closing one ends nothing: PASS.**
  - I closed window 2 with its red button. Terminal asked `Do you want to terminate running processes in this window? … bash, quicksilver.`, where the bash is the terminal-keeper of SUBMIT 4, and I pressed Terminate.
  - Only window 2's processes ended. The daemon and window 1 went on.
- **Click outside a popup closes it: PASS, same in both.** Ours: `Kept model as Opus 5.5`. Today's: `Kept model as choose a model`.

### Image generation (recorded once, per TIP 39r192)
- mercury-media is `off` in both by default, with the same note `/config → Local media → on`.
- Today's unpacks its folder at first run even while it is off. Ours' `installed.json` names `~/.quicksilver/extensions/bundled/mercury-media/2.0.0-60de603233195534`, which is not on disk, and the same holds for blender and paraphrase.
- The screens show nothing different, so this is not chased.

### Row 5: a small machine's numbers (MacBook Air M1, 8 GB, macOS 26.1)
- **Launch to the Boot face** (cold daemon, 110×40 pty, 4 runs each): ours 0.17–0.19 s, today's 0.85–1.38 s.
- **Launch to a ready prompt** (Boot face, then Enter on New Session): ours 0.23 s, today's 2.19–2.62 s.
- **Key echo** (key written to first byte drawn, 20 keys a run, 4 runs): ours median 1.5–2.6 ms (p90 3.3–5.5 ms), today's median 5.1–12.5 ms (p90 11.2–18.3 ms). `/trace` agrees: `input→frame 1.8ms` in ours, `14.0ms` in today's.
- **Memory at start** (phys_footprint, one session after `/context`, 16:02):
  - Ours: 66.6 MB in all. The window is 23.0 MB, the terminal-keeper 1.0 MB and a child 0.2 MB; the daemon is 20.0 MB, the runner 22.0 MB and the rest 0.4 MB.
  - Today's: 353 MB (window 164 MB, daemon 73 MB, runner 116 MB).
- **Five crewmates at once** (16:03, real turn):
  - Ours peaked at 70.2 MB. Its five landed in 4–5 s, and the tally read `5 crewmates · 1.9k tokens · $0.18`.
  - Today's peaked at 529 MB. Its five landed in 5–11 s, and the tally read `5 crewmates · 2.2k tokens · $0.33`.
- **CPU after 10 idle minutes:** ours 14% of a core, today's 2% (SUBMIT 18). Memory then: ours 62.6 MB, today's 416 MB.
- **After one hour** (17:03:00, the same two sessions, left idle after the five-crewmate turn at 16:03):
  - Memory: ours 62.6 MB (window 24.2 MB, daemon tree 38.4 MB), today's 424 MB (window 185 MB, daemon 84 MB, runner 155 MB). Ours held at 62.6 MB, the same as at 10 minutes; today's went from 416 MB to 424 MB.
  - CPU time used over the hour: ours 416 s (window 279 s, runner 89 s, daemon 48 s), about 11% of one core on average. Today's used 86 s (window 69 s, runner 11 s, daemon 6 s), about 2%. That matches SUBMIT 18.
- **Battery and heat:** on AC power at 100% throughout. `pmset -g therm` recorded no thermal or performance warning.

### Row 6: a local model
- 8 GB holds his `qwen3.5:0.8b` (1.2 GB, already in his Ollama). `/localsetup` reads the same in both (`THIS MAC · 8.0 GiB · 5.3 GiB for models · … · llama.cpp b11429 (PATH) · Ollama installed`).
- Ours' pick does not take: the turns go to Opus 5.5 (SUBMIT 19). In today's the same pick answers through Ollama (`POST /api/chat`, about 7 s per answer).
- **What the test left behind:**
  - Starting the Ollama app for the first time raised its own `install the CLI tool` Touch ID / password dialog. I pressed Cancel; nothing was allowed.
  - macOS noted that Ollama can run in the background, so it may now sit in Login Items.
  - I ended the Ollama app (it was not running before) and its API is closed. I downloaded nothing.

### Living in it: real tasks in ours
- **18:57–19:04, a fix in `~/qs-work/humanize`** (ours on the fresh takeover's home, Flow mode, Opus 5.5 at effort max, real turns):
  - `/verify` had found that the working tree's guard `pytest.importorskip("pytest_benchmark")` in `tests/test_benchmarks.py` names the wrong plugin. I asked ours to fix it, have a crewmate check the reasoning, run the file and the full suite, and show the diff, without committing.
  - Ours read the file, `pyproject.toml`, `tox.ini` and the git log. It launched a crewmate in the background, made one Edit (`pytest.importorskip("pytest_codspeed")`), ran both test commands (`749 passed, 148 skipped`) and showed `git diff`. No card came up.
  - The crewmate landed at 19:03:45, after testing both guards in throwaway environments outside the repo. The lead folded its table into a short final answer.
  - Nothing surprised me, so nothing was repeated in today's. The fix stays uncommitted in my clone.

- **19:05–19:12, resizing on the real screen** (ours and today's side by side, the same answer on screen: a table and a code block):
  - At 80×24 and 60×24 both redraw cleanly. The table, the wrapped code line, the input box and the footer all follow the width, and both cut the header with `…` (`humani…`, `human…`). Today's shortens its footer to `S:1 · M:0 · C:0`.
  - At 100×30 both switch to the side-rail layout. Its text reflows cleanly in both; no capture was taken there.
  - Nothing broke. The only new thing was SUBMIT 25.

## Decision log

- 13:48Z: the lead's channel for this loop is watched by pulling `~/mercury-field-tasks` every 5 minutes as the TIP says; it prints only when the last three TIP/STOP lines change.
- 13:51Z: built at a 1-minute load of 18 at the owner's word ("do your job"), not after it fell under 8.
- 14:31Z: I signed the throwaway today's home (`/private/tmp/qs-air/today-home`) in to his Claude account through the browser, so today's could take the same real turns as ours. His own `~/.mercury` was not touched. The macOS `Keychain Not Found` dialog got Cancel, never "Reset To Defaults". The home's credential file stays mode 0600 and out of every receipt (TIP 39r197).
- 15:13Z: no captures of `/logins` in either product, because the view shows his addresses and key tails. The results quote it as `<his address>` and `…<key>`.
- 15:28–15:42Z: walked Row 1 with one Esc between commands. When `/keybindings` opened nano, I quit it without saving and walked the 32 commands it had swallowed again.
- 16:02–17:03Z: the Row 5 hour ran on two idle sessions in ptys (ours, and today's in the throwaway home), not on the real screen.
- 16:28Z: ours' `/localsetup` started the Ollama app, which raised Ollama's own `install the CLI tool` Touch ID / password dialog. I pressed Cancel.
- 16:36Z: I ended the Ollama app (SIGTERM), since it was not running before the test. I used his `qwen3.5:0.8b`, already on disk, and downloaded nothing.
- 16:38Z and 16:45Z: the local-model test had saved `local/qwen3.5:0.8b` as the default in today's throwaway home and in ours. I set both back to Opus 5.5, so the later rows run on the same model as before.
- 16:46Z: his login is watched by behaviour, one message in each product about every hour, because the harness refuses Mercury's credential stores and neither product shows the expiry time.
- 16:47Z: Row 2's tool batches run in scratch copies of the repository (`/private/tmp/qs-air/row2/{ours,today}`, with `.venv` linked). Tools that write files, make worktrees or start services then can't touch `~/qs-work/humanize`.
- 17:05Z: SUBMIT 14's three runs went back to back in one session, each sent after the previous one had answered. TIP 39r206's runs were about a minute apart.
- 17:10Z: for SUBMIT 4 rerun 3, the title and the sheet were captured at ours' Boot face, so no capture holds a session's side panel. The kill -9 went in with a session open. The machine's name is masked in the shell captures.
- 17:10Z, a slip: my AppleScript took my own session's Terminal window for the new one and typed ours' start command into it. Nothing ran. Since then a test window is found by its tty, and the front window is checked before every keystroke.
- 17:18Z: Row 2's first batch was stopped before it was sent, to rerun SUBMIT 18, 12 and 17 first (TIP 39r217). The takeover moves ours' home.
- 17:19–17:31Z: SUBMIT 18's rerun measured CPU for 60 s after ten idle minutes, as in Row 5. I also sampled both screens for changing rows, and counted the bytes each wrote to its terminal.
- 17:35:47Z: the fresh takeover moved ours' home to `~/.quicksilver-before-takeover-3`, kept, as TIP 39r217 says.
- 17:47Z: in Row 2's batch C, today's `http.server` ran on port 8766 instead of 8765, so the two copies didn't collide.
- 17:58Z: after SUBMIT 23's move broke the scratch copy, I restored its `lists.py` with git and removed `lists3.py`, so later batches ran on a whole package.
- 18:14Z: Computer was used only through its read-only `displays` action, under a two-minute screen claim, so no permission prompt or capture reached the shared screen.
- 18:23–18:26Z, a slip: my `/vim` test left both inputs in vim editing. The next commands I typed reached ours' model as one-word messages (`use` at 18:23:53 and 18:24:08). In reply it ran one read-only `git status` / `git diff --stat` and started a skill. I interrupted it, and set both inputs back to standard editing before the next `/codemode` at 18:26:16.
- 18:29Z: both `/review` turns were stopped with Esc once they had listed open PRs, so neither reviewed anything.
- 18:54Z: `/voice` was not run, because turning it on downloads the speech model and asks for the microphone.
- 18:57Z: the floor is walked. The throwaway today's home stays signed in for TIP reruns beside today's while the loop runs. At STOP (TIP 39r197's "when the walk ends") I sign it out from inside today's `/logins` and delete it.

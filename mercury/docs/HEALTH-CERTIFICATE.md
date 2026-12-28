# Health check and defect reports

<!-- answers: how to find and repair a problem with the installation, settings or sign-in with /health or mercury health; what ok, warn, fail, caution and fault mean; how to use the check in a script (--json, exit code); how to report a bug with /bug or /feedback -->

The health check examines the installed program, your settings, sign-ins and tools. It tells you which parts have a fault and how to repair them. It sends no prompt to a model, and it does not start your MCP servers.

## Run the health check

In a chat, type `/health`. In a terminal, type `mercury health`. The check takes a few seconds.

In a chat, the most important corrections are in the first section, `NEXT`. Below it, each row is one part that Mercury examined.

- `↑` and `↓` select a row. `↵` opens it. You see what Mercury found, and after `→` how to correct it.
- If the last line shows `f fix`, Mercury can do the correction for this row. `f` shows what Mercury will do. Then `↵` does it, and `esc` does nothing.
- `r` does the check again. `esc` closes it.

In a chat, the card `health` at the right side of the screen shows the last result, for example `▲ caution`. Before the first check it shows `no cert`.

## What the result means

| `/health` | Text and JSON | What it means |
| --- | --- | --- |
| `OK` | `certified` | Mercury found no fault. |
| `ATTENTION` | `caution` | One or more rows are `warn`, `stale` or `unknown`. Mercury operates, but read these rows. |
| `FAILED` | `fault` | One or more rows are `fail`. Correct these rows first. |

Rows with `ok`, `info` and `off` need no correction. For example, most providers are usually `absent`, because you did not sign in to them.

## Correct what the check found

This table is in the order of the check. A row can contain more words than the message here.

| Row | Message | What to do |
| --- | --- | --- |
| `Sign-in` | `no provider is signed in` | Type `/logins` in a chat. See [Providers and sign-in](PROVIDERS.md). |
| `Anthropic`, `OpenAI` | `sign-in expired` | Sign in again with `/logins`. |
| `Settings` | `settings validation error(s)` | Open the file that the row names and correct it. The row shows only the first error. Do the check again after each correction. |
| `Permission rules` | `names no tool this build offers` | Correct the name of the tool in the rule. See [Permit, ask or refuse with a rule](TRUST.md#permit-ask-or-refuse-with-a-rule). |
| `Keybindings` | `1 keybinding error in user keybindings.json` | Correct the key or the action in the file that the row names. Then run `/health` again. |
| `Skill files` | `skill file refused` | Correct the lines between the first two `---` lines of the `SKILL.md` file. |
| `Content wards` | `problem(s)` | Correct the pattern in `.mercury/wards.json`. |
| `Hidden characters` | `1 hidden character` | See [A warning about hidden characters](TRUST.md#a-warning-about-hidden-characters). |
| `Home repository` | `is a git repository` | Your home folder contains a `.git` folder. Mercury then uses one memory and the same project settings for all folders in it that do not have a `.git` folder. If you use this repository, ignore the row. If you do not use it, close Mercury. Then delete that `.git` folder. |
| `Extra CA bundle` | `could not be read` | The variable `NODE_EXTRA_CA_CERTS` or `SSL_CERT_FILE` contains an incorrect path. Correct the path. Then start Mercury again. |
| `Extra CA bundle` | `no list of certificate authorities` | Install the package `ca-certificates`. Then start Mercury again. |
| `Scheduler daemon` | `is another build` | A part of the previous version continues to run, for example after you update Mercury. Close all Mercury windows. Then start Mercury again. |
| `Install provenance` | `unknown` | This program is not an installed Mercury. See [Install](INSTALL.md). |
| `Artifact signature` | `TAMPERED` | The program file is different from the released file. Install Mercury again. |
| `Model lists` | `not served` | Your account does not have one of the usual models. Select a model in `/model`. |
| `Terminal profile` | `missing` | Your terminal does not have a function that Mercury uses. See [Your terminal](TERMINAL-PROFILE.md). |

For all other rows, do what the line after `→` says.

`mercury health --fix` does a small number of corrections automatically. For example, it removes the entry of an extension if its folder is missing. It prints what it did as JSON. It deletes files or stops processes only if you add `--yes`. It cannot correct your settings files.

## Use the health check in a script

If the output of `mercury health` goes to a file or a pipe, Mercury prints one line for each row, for example `[WARN] Sign-in — no provider is signed in`. The last line is the result: `verdict: CAUTION (3023ms)`. These lines do not tell you how to correct a fault.

`mercury health --json` prints all data:

```bash
mercury health --json > health.json
```

- `verdict` is `certified`, `caution` or `fault`.
- Each item in `sections[].checks[]` has `id`, `label`, `status` and `evidence`. If there is a correction, it is in `fix`.
- `--only settings` prints only the row with that `id`. The verdict is then the result of that row.

The exit code is 3 for `fault`. It is 0 for `certified` and for `caution`. It is 1 if `--only` names an `id` that does not exist, and 2 for an incorrect option.

## Find old Mercury processes

`mercury health processes` lists the Mercury processes of this computer as JSON. A process is `stale` if its window is closed and it has no work. To stop these processes, type `mercury health processes --end-stale`. It does not stop a process that is in use.

## Report a defect

In a chat, type `/bug` and what you did, for example `/bug the arrow keys do nothing`. Mercury asks for more data. `↵` continues, and you can leave the optional fields empty. `/feedback` does the same, but first you select the type of the report.

Mercury adds the version, your system and terminal, the result of the health check and the last errors to the report. It removes the keys that it finds. The report does not contain your chat.

- **If the GitHub program `gh` is installed and signed in:** Mercury shows you the full report. `↵` sends it as an issue to the public Mercury repository on GitHub. `esc` sends nothing.
- **If not:** Mercury says `The issue was not filed` and shows an address. `↵` opens the issue form in your browser with your data in it. Send it there.

All users of GitHub can read an issue. Before you send it, remove all secrets from it.

Mercury also saves each report in the folder `feedback` in its home folder. The `.md` file is the report. The `.json` file also contains your chat. Do not send the `.json` file.

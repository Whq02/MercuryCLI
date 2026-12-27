# Files on another machine

<!-- answers: How do I read, edit or search a file on my server or another computer over SSH? What an ssh:// path looks like, which SSH setup it needs, what Mercury asks first, and why it says "ssh could not reach". -->

Mercury reads, changes and searches files on another machine over SSH. Write the path of the file with `ssh://` and the name of the machine before it: `ssh://web1/srv/app/config.toml`. You install nothing on the other machine.

## Edit a file on another machine

1. In your own terminal, run `ssh web1 true`. It must end without a question.
2. In Mercury, write the path in your prompt: `Set the port to 9090 in ssh://web1/srv/app/config.toml`.
3. If Mercury shows a card, press `↵` for `Yes`.

`web1` is the name that you give to `ssh`: a `Host` of your `~/.ssh/config`, a DNS name or an address. To see the machine names that Mercury finds in your SSH configuration, write `Read ssh://` in your prompt.

## Write the path

| Path | What it is |
| --- | --- |
| `ssh://web1/srv/app/config.toml` | It is the file `/srv/app/config.toml` on `web1`. |
| `ssh://web1/~/notes.md` | It is in the home folder of the account that signs in. |
| `ssh://web1` | It is that home folder. |
| `ssh://ana@web1:2222/srv/app` | It names the account `ana` and the port `2222`. |
| `ssh://web1/var/log/app.log:120-180` | It is lines 120 to 180 of the file. |
| `ssh://` | It gives the machine names in your SSH configuration. |

If a name contains a space, write the space or `%20`. Write an IPv6 address as in this example: `ssh://[2001:db8::7]/etc/hosts`.

## Set up SSH

- Your computer needs the `ssh` program (OpenSSH).
- `ssh` signs in with your SSH key or your SSH agent. Mercury does not type a password, and it refuses a path that contains one.
- The host key of the machine must be known. If `ssh` asks `Are you sure you want to continue connecting`, Mercury does not answer. Connect in your own terminal first, and answer there.
- The other machine needs `sh`, `bash` or `zsh`. A Windows machine without them does not work.

## What Mercury asks first

| Permission mode | Read and search | Change a file |
| --- | --- | --- |
| Flow mode | It does not ask. | It asks: `Flow asks before writing ssh://web1/...: it is on another machine.` |
| Default mode | It asks. | It asks. |
| Sovereign mode | It does not ask. | It does not ask. |

The second row of the card stops the question for that machine until the chat ends: `Yes, allow reading from web1 for this session`, or `Yes, allow all edits on web1 for this session`.

To permit or refuse a path in all chats, add a rule in `/permissions` or in `settings.json`. This example permits all reads on `web1`, but not in `/srv/private`. It also refuses each `.env` file on each machine:

```json
{
  "guardrails": {
    "allow": ["Read(ssh://web1/**)"],
    "deny": ["Read(ssh://web1/srv/private/**)", "Read(ssh://*/**/.env)"]
  }
}
```

- `Edit(ssh://web1/srv/app/**)` is a rule for changes. It also applies to new files.
- Write the same machine name in the rule and in the path. A rule for `web1` applies to each account and each port of `web1`.
- `ssh://*/**` means each machine.
- A rule without `ssh://` applies only to files on this computer. `Read(**/.env)` does not refuse a `.env` file on `web1`.
- When Mercury searches or lists a folder, it does not show the files that a deny rule names.

[Trust and permissions](TRUST.md) explains rules and modes.

## Search a folder on another machine

Write the folder in your prompt: `Find TODO in ssh://web1/srv/app`. The ignore files of that folder apply. The last line shows how many files Mercury read: `(read 2 files (98 bytes) from web1)`.

If the other machine has `rg` (ripgrep), Mercury searches there, and that is fast. If not, Mercury copies each file that it must search, and the line contains `no ripgrep there`. For a large folder, install ripgrep on the other machine, or ask Mercury to run `ssh web1 grep -r TODO /srv/app`.

## What does not work

- Shell commands do not accept `ssh://` paths. To run a program on the other machine, Mercury uses `ssh web1 COMMAND` in its shell.
- Notebook edits, change sets, code patterns and language servers work only with files on this computer.
- Mercury does not read `MERCURY.md` files or skills on the other machine.
- `/rewind` does not change files on another machine. Its page names them: `Stays as written on another machine: ssh://web1/...`. Before a large change, copy the files there, or use git there.

To run a test command or an agent on another machine, see [Cloud runners](CLOUD-RUNNERS.md).

## When it fails

| Mercury says | What to do |
| --- | --- |
| `ssh could not reach web1: Host key verification failed.` | Run `ssh web1` in your terminal and answer the question about the host key. If `ssh` says that the key changed, ask the owner of the machine for the reason before you connect. |
| `ssh could not reach web1: ... Permission denied (publickey).` | It refused your SSH key. If `ssh` asks for the password of the key in your terminal, run `ssh-add` first. Then run `ssh web1 true` again. |
| `ssh could not reach web1: ... Connection refused` | Start the machine. Then examine the address and the port in your SSH configuration. |
| `ssh was not found on this machine` | Install the OpenSSH client. On Windows, find it under Optional features in Settings. |
| `web1 has no POSIX shell that answers` | Give the account `sh`, `bash` or `zsh` on that machine. |
| `There is no file at that path on web1.` | Examine the path. If Mercury finds a file with a name that is near it, it shows that name. |
| `The file changed on disk after your last read.` | Another program changed the file. Ask Mercury to read it again. |

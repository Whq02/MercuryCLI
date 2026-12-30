# Memory

<!-- answers: how to make Mercury remember something, what it remembers about you, how to correct, forget or delete it, /memory and its keys, rules for each chat, one project or all projects, what happens to the memory when you rename, move, copy or clone a project, where memory is on the disk, what a provider gets, how to turn memory on or off -->

Mercury can keep a memory for each project: facts and rules that a later chat can use. Memory is off until you turn it on. When it is on, Mercury writes there only when you ask. The memory is a folder of text files on your computer.

## Turn memory on

Type `/memory on`. From your next message, Mercury saves a fact or a rule when you ask. Each new chat gets your rules and the facts that match your prompt. Memory stays on in all projects until you type `/memory off`.

While memory is off, `/memory` gives this answer: `Memory is off: /memory on turns it on.`

Earlier versions of Mercury had memory on. If you used it, your facts and rules are still on the disk. Type `/memory on` to use them again.

## Ask Mercury to remember

Write it in the chat with a word that asks for it:

- `remember that the staging server restarts each night at 02:00`
- `note: the printer is on the third floor`
- `remember: always answer in British English`

These words also work: `don't forget`, `from now on`, `keep in mind`, `next time`, `for future reference`, `make a note`, `save to memory`, `merk dir`, `recuerda`, `souviens-toi`. The chat shows `Retain 1 fact(s)` and below it `1 stored`.

Without one of these words, Mercury does not save. If you write `I prefer tabs`, only this chat uses it.

If the text contains a known type of key or token, Mercury refuses to save it and says `looks like a secret`. A password has no known format, so Mercury saves it as usual text. Do not put a password in memory.

If the new fact contradicts a saved one, Mercury does not save it. It tells you which fact is there already. Tell it which one is true.

Two facts stay two facts also when only one word is different. If all the words are the same, Mercury keeps the last one, and the first one goes to `history`.

## See what Mercury remembers

Type `/memory`. The first page lists the parts, for example `facts and decisions`, `pinned rules` and `topics`. Select a part with `↑` and `↓`. Then press `Enter`. `Enter` on a fact opens it. `esc` goes back.

To search, type a word on the first page. Mercury then also finds a line in a `MERCURY.md` file.

You can also ask in the chat: `what do you remember about the staging server?` `/memory page` shows all facts as a page in your browser.

Mercury 2.0 copies the memory of 1.1 at its first start.

## Correct or forget a fact

Write it in the chat:

- `forget that the printer is on the third floor`
- `remember: the printer is on the fifth floor instead of the third`

You can also do it yourself:

1. Type `/memory`. Select `facts and decisions`. Press `Enter`.
2. Select the fact. Press `Enter`.
3. Press the key for the change:

| Key | What it does |
| --- | --- |
| `c` | You write the new text. `Enter` saves it. |
| `x`, then `x` again | Mercury removes the fact from memory. A different second key keeps it. |
| `p` | Makes the fact a rule for each chat. |
| `u` | Makes the rule a usual fact again. |

A new chat gets the change. A chat that is open keeps the text from its start.

The old text goes to the `history` part of its file. No new chat gets it. Mercury does not find it when it searches, and the model does not see it when it reads the topic. To remove the words also from the disk, see [Delete memory from the disk](#delete-memory-from-the-disk).

## Set a rule for each chat

A rule is a fact that each new chat of the project gets, word for word. If you write it in more than one line, it keeps its lines. Write it with `always`, `never` or `from now on`, for example `remember: never deploy on a Friday`. The chat shows `1 stored (pinned rule on the shelf)`.

`/memory` lists the rules below `pinned rules`, with `asked for by you`. To make a rule from a fact, open the fact there. Then press `p`.

Mercury does not change this rule without your permission. If you ask for a change in the chat, a card shows the rule and asks `Go ahead?`. `No, keep the rule` changes nothing. In Sovereign mode, there is no card.

All rules together have a size limit of 8,000 characters. Above it, each rule still loads, and Mercury tells you. To change it, open `/config` and select `Pinned memory limit`.

## One project or all projects

Each project has its own memory. The project is the git repository, or the folder if there is no repository. A chat in a folder inside the repository uses the same memory. A chat in a different project does not see it.

If you rename or move the folder of a project, it keeps its memory. The first chat in the new place shows this line:

`This folder was ~/app. Its memory came along: 2 rules, 5 facts.`

On the same disk, Mercury identifies the folder by the number that the disk gives it. On a different disk, that number is new. Then Mercury identifies a git repository by its first commit or by the address of `origin`, but only if the old folder is gone. A folder without git starts with an empty memory on a different disk.

If you copy a folder, the new folder starts with an empty memory. The same is true for a second `git clone` of a repository, while the first folder is there.

If you delete a folder and make a new one with the same path, the new folder gets the memory of the old one. An example is a second `git clone` with the same path. If the new folder is a different git repository, it starts with an empty memory. The first chat shows this line:

`Mercury does not use the memory of an earlier project in this folder (2 rules, 5 facts). /memory takes it over.`

To get these facts and rules, type `/memory`, select `earlier project` and press `Enter`.

For a rule in all projects, use the file `MERCURY.md` in Mercury's home folder. Type `/memory files`, select `User memory` and press `Enter`. The file opens in your editor. Each new chat in each project reads it.

## Memory or MERCURY.md

| | Memory | `MERCURY.md` in the project |
| --- | --- | --- |
| Who writes | Mercury, when you ask | You, or Mercury when you ask |
| Who reads | Your chats on this computer | All who have the repository |
| What a chat gets | All rules, and the facts that match your prompt | The full file |
| Use it for | Your own facts and preferences | The rules of the team |

If you tell Mercury a rule of the project, it can write the rule into `MERCURY.md`. If a project has no `MERCURY.md`, `/orient` writes the first one.

## What leaves your computer

Memory has no server. The files stay on your computer, and Mercury searches them there. But a model reads what a chat uses, and most models run at a provider. When memory is on, the provider of the chat gets:

- the names of the topics and all rules, when each chat starts
- the facts that match your first prompt, up to 4,000 characters
- the title and the last request of the previous chat in this project, if its file is available
- each fact that the model finds when it searches during the chat

If a text must not leave your computer, use a [local model](LLM-HOST.md) or do not save it.

## Turn memory off

Type `/memory off`. From your next message, Mercury does not save or search the memory. A new chat gets no facts, no rules and no text of an earlier chat. The files stay. `/memory on` turns it on again.

A chat that is open keeps the last request of the chat before it. To remove that text also, start a new chat with `/clear`. A new chat still gets the number, the times and the models of your earlier chats in this project. When you ask about an earlier chat, the agent can still read it. See [Sessions](SESSIONS.md).

The switch applies to all projects. The row `Memory` in `/config` does the same. If the settings of the project or managed settings decide, the answer is `Memory stays off.` or `Memory stays on.` and the name of these settings.

For one start without memory, use `mercury --lean`.

## Where memory is on the disk

The second line of `/memory` shows the folder. To open it, type `/memory files` and select `Open the memory folder`.

The folder is `projects/<project>/memory/library` in [Mercury's home folder](INSTALL.md#where-the-files-are). `<project>` is the path of the project with `-` between its parts. If you move the project, this name does not change. The file `folder.json` in `projects/<project>` tells where the project is now.

| File | Contents |
| --- | --- |
| `topic-<name>.md` | Facts, one in each line, with the time. `␤` shows where a line of the fact ends |
| `current.jsonl` | New facts that have no topic |
| `pins.json` | Which facts are rules |
| `front-page.md` | Topics and rules that a chat gets |

These are text files without protection by a password. Each program that runs as your user can read them.

You can open a `topic-<name>.md` file in an editor and add a line that starts with `- `. Mercury keeps it as a fact.

If Mercury cannot read one of these files, it changes none of them. The chat tells you which file it is, and `/memory` also shows it. New facts and rules stay in `current.jsonl` until you correct the file. A new chat gets these rules also during that time.

## Delete memory from the disk

To delete all memory of a project, close Mercury. Then delete the folder `memory`.

To delete one fact:

1. In `/memory`, open the fact. Press `x` two times.
2. Close Mercury.
3. Open its `topic-<name>.md` file. Below `## history`, delete each line that contains the text.

The chat in which you wrote the text is a separate file and keeps it. The next chat in the project gets the last request of the chat before it. [Sessions](SESSIONS.md) tells how to delete a chat.

## The search

Mercury finds a fact by its words and by what they mean: the word `notebook` finds a fact with the word `laptop`. For the second part it uses a small model, `bge-base-en-v1.5`. The model runs on your computer and needs no account. You get it when you download Mercury (118 MB). If it is missing, Mercury downloads it from `huggingface.co` when it starts.

Without this model, memory works, but Mercury finds only facts that contain your words.

## Crewmates and memory

A crewmate gets the topics and all rules, and it can search. It cannot save, correct or remove a fact. It puts what it found into its report. Then you can ask Mercury to save it.

## The journal

The journal is off. If you set `Session journal` in `/config` to `on`, the model can write a short text about the chat: what you wanted, how you like to work and its own errors. When the chat ends, Mercury adds the text to `projects/<project>/journal/journal.md`. You can read it in `/memory`, below `journal`. The next chat gets the last text only if you also set `Journal on the entry page` to `on`.

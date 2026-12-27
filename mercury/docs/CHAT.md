# The chat

<!-- answers: how to use the chat screen: stop or close it, write several lines, add a file or a picture, copy or export, write while it works, run a shell command, answer a permission card, context full, undo with /rewind, scroll, search, all commands and keyboard shortcuts, change a key -->

The chat is the screen where you work with the agent. You type your prompt in the composer, the box below the conversation, and press `Enter`. The row above the composer shows the model, the effort, your folder and its branch.

## Stop the agent

Press `esc`. The turn stops immediately. The text that is already on the screen stays. `ctrl+c` does the same. Then write what the agent must do instead.

Work in the background continues. To stop it:

- **A shell command:** type `/runs`, select the command and press `x`.
- **All crewmates:** press `ctrl+x ctrl+k` two times.
- **A goal:** type `/goal clear`.

To close Mercury, press `ctrl+c` two times in the empty composer, or type `/exit`.

## Write a prompt with more than one line, or edit it

| You want to | Press |
| --- | --- |
| Send the prompt | `Enter` |
| Start a new line | `shift+enter`, or `ctrl+j`, or `\` and then `Enter` |
| Get an earlier prompt | `↑`. `↓` goes back to your draft. |
| Search your earlier prompts | `ctrl+r`, then a part of the prompt. `fix` also finds `Fix`. `ctrl+r` again shows the next match. |
| Clear the composer | `esc` two times. `↑` gets the text back. |
| Undo a change in the composer | `ctrl+_`. `ctrl+x ctrl+r` does the change again. |
| Keep the draft for later | `ctrl+s`. Mercury puts it back after your next prompt. |
| Write in your own editor | `ctrl+x ctrl+e`. Save the file. Then close the editor. |

Ghostty, Kitty, iTerm2, WezTerm, Warp and Windows Terminal report `shift+enter`. If `shift+enter` sends the prompt, your terminal does not report it. Use `ctrl+j`, or `\` and then `Enter`. These work in every terminal.

For `ctrl+x ctrl+e`, Mercury uses the editor in `$VISUAL`, then the one in `$EDITOR`. If neither is set, it uses Notepad on Windows. On macOS and Linux it uses VS Code, `nano` or `vi`.

`/vim` turns the keys of vim on in the composer. `/vim` again turns them off.

Mercury keeps the draft of each chat, also when you close it. A chat without a message does not keep its draft.

## Add a file, a picture or a long text

- **A file:** type `@` and a part of its name. Select the file. Then press `tab`. The agent gets the content with your prompt.
- **A path that you type yourself:** if it has a space, put it in quotation marks, for example `@"My Files/plan.md"`.
- **A file, if you started Mercury in your home folder:** type `@` and a part of its name, or its path, for example `@Documents/`. Mercury reads the folders there only after you type `@`. It does not search the folder `Library` on macOS or `AppData` on Windows.
- **A resource of an MCP server:** type `@` and a part of its name or of its address, for example `@docs:`. Select the resource. Then press `tab`. The agent gets the content with your prompt.
- **A picture:** copy it. Then press `ctrl+v`. On Windows, press `alt+v`. The composer shows `[Image #1]`. Write your question after it.
- **A picture in a file:** paste its path, or move the file onto the terminal with the mouse.
- **A long text:** paste it. Three or more lines become `[Pasted text #1 +39 lines]`. The agent gets the full text.

`Backspace` removes a picture or a pasted text as one piece.

A file that is larger than 256 KB is not sent with `@`. The row says `Dropped`, the name and the reason. Ask the agent to read the part that you need.

A resource is not sent with `@` if it is larger than 100,000 characters, or if the server does not give it in 10 seconds. The row says `Dropped`, the name and the reason.

Over SSH, Mercury cannot see the clipboard of your computer. Put the picture on the remote machine. Then paste its path.

## Copy the answer

Type `/copy`, or press `ctrl+x y`. Mercury copies the full text of the last answer. `/copy 2` copies the answer before it. `/copy code` copies the last code block.

You can also hold the mouse button and move the mouse over the text. Mercury copies it when you release the button. To copy one word, click it two times.

If you want the text selection of your terminal, type `/mouse off`. Mercury then gets no clicks and no wheel. `/mouse on` turns them on again.

If nothing pastes, allow clipboard access in the settings of your terminal.

`/export` copies the whole conversation or saves it in a file, also the part before a compaction. `/export notes.txt` writes text and `/export notes.json` writes JSON. Mercury replaces the keys and tokens that it finds with `[redacted]`.

## Write while the agent works

Type your next prompt and press `Enter`. If a shell command of the agent is in operation, the agent reads your prompt immediately and the command continues in the background. If not, the prompt waits below the last row with the label `queued`. The agent reads it at its next step, in the same turn.

- To take it back, press `↑` in the empty composer.
- To send it now, press `ctrl+s` two times.
- If you press `esc`, the turn stops and your queued prompts start the next turn.

A command that only shows something, for example `/context`, runs immediately. `/compact` waits. A new `/model` or `/effort` applies after the current turn.

`/btw` with a question asks the model a side question while the agent works. Mercury shows the answer in a box above the conversation, and the answer does not go into the conversation. `/btw` alone shows the last answer again.

## Run a shell command yourself

Type `!` in the empty composer, then the command. For example, `!git status`. It runs in your project folder, under the same permission mode as the commands of the agent. The agent reads the command and its output with your next prompt. To leave shell mode, press `esc` in the empty line.

To put a command of the agent in the background, press `shift+b` while it runs. The agent continues. The row says `Running in the background — see /runs`. `/runs` shows the command, its time and its output.

## Answer a permission card

When the agent needs your permission, a card shows the exact command or edit. The number of choices is not always the same. The usual choices are:

| Key | Answer |
| --- | --- |
| `1` | Yes, this time. |
| `2` | Yes, and do not ask again for commands that start with the same words. |
| `3` or `esc` | No. The agent reads your answer and continues without this command. |
| `ctrl+c` | No, and stop the turn. |

- `Enter` gives the answer of the selected row.
- `tab` adds your words to the answer, for example what the agent must do instead.
- `ctrl+e` shows an explanation of the command.
- In Default, the card for a change to a file also has `Yes, switch to Flow`. Later changes then show no card.
- `y` and `n` are not answers. Words that you type below the card stay in the composer as your next prompt.

Mercury writes the answer `2` as a rule in `.mercury/settings.local.json` of the project. `/permissions` shows the rules.

When the agent asks you a question, select an answer. Then press `Enter`. To write your own answer, select `Type something.` and type. `esc` declines the question.

## Decide what the agent can do without a card

Press `shift+tab` to change the permission mode. The line above the status row shows it.

| In this mode | The line says | Mercury asks |
| --- | --- | --- |
| Flow | `≫ flow on (shift+tab cycles)` | before `git push` and before a change outside the project. Edits and commands in the project run. |
| Sovereign | `∀ sovereign on - all tools approved` | never |
| Default | nothing | before each edit and before each command that can change something |

A new chat starts in Flow. [Trust and permissions](TRUST.md) tells the details.

## The context is full

The context is the text that the model can read at one time. The usage card shows how full it is, for example `ctx 45% 1M`. `/context` shows what fills it.

You do not have to do anything. Before the context is full, Mercury writes a summary of the older part. The last part of the chat stays as it is. The row says `Context compacted automatically`.

| The screen says | What to do |
| --- | --- |
| `Context left until auto-compact: 8%` | Nothing. |
| `Context low (4% remaining)   auto-compact is off` | Type `/compact`, or turn on `Auto-compact` in `/config`. |
| `Context overflowed` … `folded and retried` | Nothing. Mercury made a summary and sent your prompt again. |
| `Prompt is too long` | Make the prompt shorter, type `/clear`, or choose a model with a larger context in `/model`. |
| `Nothing to compact yet` | Nothing. The chat is still short. |

To make the summary yourself, for example between two tasks, type `/compact`. You can say what it must keep: `/compact keep the names of the failed tests`. `esc` cancels it.

After a summary the model does not have the exact older words. Your files do not change. `ctrl+o` shows the summary and the part that stayed. The older part stays in a file on your disk. To find something in it, ask the agent to search the transcript of this chat.

The first message of the chat stays word for word after each summary, to a maximum of 8,000 bytes. If it is longer, its first 8,000 bytes stay.

Put a fact that must stay in `/rules`. Mercury sends your rules with every request. A rule that you add or change in `/rules` stays until you delete it. For each summary, the model also lists the rules from your messages. Mercury keeps a rule from this list only if it is in one of your messages word for word. If a later list does not have that rule, Mercury removes it.

For a new task, type `/clear`. It starts an empty chat in the same folder. The old chat stays in the [Session Manager](SESSIONS.md).

## Undo what the agent did

1. Press `esc` two times in the empty composer, or type `/rewind`.
2. Mercury shows your prompts and the files that changed after each one. Select the prompt where you want to go back.
3. Press `Enter`. Then select what to restore.

| Choice | Effect |
| --- | --- |
| `Restore code and conversation` | Both the files and the chat go back to the time before that prompt. The prompt is in the composer again. |
| `Restore conversation only` | Only the chat goes back. |
| `Restore code only` | Only the files go back. |
| `Restore` and a file name | Only this file goes back. |
| `Create a branch session from here` | Mercury makes a new chat from that prompt. This chat does not change. |
| `Rerun from here on a new branch` | Mercury makes and opens a new chat, with the prompt in the composer. |
| `Summarise from here…` | Mercury replaces the prompt and all that follows it with a summary. |

`Undo the rewind` in the same list puts the files and the chat back. It is there until your next prompt, also after you close the chat and open it again.

To take back only your last prompt, press `ctrl+x u` or type `/undo`. The files and the chat go back, and the prompt is in the composer again.

In a git repository, the files that a shell command changed, made or deleted also go back.

Your own changes stay. When you and the agent changed the same file, only the lines of the agent go back.

Rewind cannot restore these:

- **Changes of a shell command that git does not show.** These are changes outside the git repository, in files that git ignores and in files of more than 2 MB. The changes of a command in the background also stay, and the files of a different branch. If Mercury did not see all the changes of a command, it says `1 shell command ran — changes it made are not put back`.
- **Lines that you and the agent changed.** The file stays as it is, and Mercury gives you its name: `notes.txt changed outside this session since its last edit: it stays as it is`. The same occurs when you deleted or moved the file.
- **A change that you possibly made.** Mercury cannot always find who changed a file while a command ran. This change stays: `notes.txt also changed while a command ran, by the command or by you: it stays as it is`.
- **The chat before the last compaction.** If Mercury made the summary while the agent worked on a prompt, Mercury still shows that prompt. Its choice `Restore code` puts the files back. The chat does not change.

For these, use git.

## Read a long conversation

- `PageUp`, `PageDown` and the mouse wheel scroll. `ctrl+Home` goes to the first row and `alt+↓` to the last row.
- `ctrl+o` opens the transcript with the output of each tool call. In it, `/` searches, and `n` and `N` go to the next and the previous match. `q` closes it.
- A row that ends with `▸` has more text. Click it.
- `shift+↑` selects one message. `c` copies it and `esc` goes back.
- `/diff` shows the changed files. `←` and `→` select all changes, the staged changes, or the changes of one turn. `Enter` opens a file.
- In a file of `/diff`, `a` writes a comment on a change. `s` sends your comments to the agent.
- To see the full output of each tool call in the chat, set `Tool output` to `full` in `/config`.

## The cards beside the chat

A window with 100 columns or more shows cards at the left side: your last prompt, commands to try, the project files, and work that runs. A window with 150 columns or more also shows `usage` and `health` at the right side. A smaller window has no cards. Its first row shows the model, the effort and the context.

To use the cards without a mouse, press `tab` in the empty composer. Move with `↑` and `↓`. Press `Enter` to open a card, and `esc` to go back.

`/zen` hides the cards. `/zen` again shows them.

## Commands for the chat

| Command | Effect |
| --- | --- |
| `/goal all tests pass` | Lets the agent work until the goal is complete. `/goal` shows the goal. |
| `/rules` | Shows your own rules. Mercury sends them with every request. `a` adds one and `d` deletes one. |
| `/workbench` | Shows your prompts in this chat and the saved prompts of the project. In `SAVED PROMPTS`, `a` writes one and `s` puts it in the composer. |
| `/browse` | Shows the files of the project. |
| `/codemode` | Lets the model write one program for work that needs many tool calls. The same command turns it off. |
| `/model`, `/effort` | See [Models](MODELS.md). |
| `/usage`, `/update-notes` | Show what you used, and what is new in this version. |
| `/appearance` | Changes the theme, the accent colour and the motion. |
| `/critter on` | Shows a small picture that moves above the chat. `/critter` changes the picture. |

`/help` shows all commands. `/` in the empty composer searches them.

## Keyboard shortcuts

Press `?` in the empty composer, or type `/keys`, to see every key. To find an action, enter a word. These keys are the most important:

| Key | Effect |
| --- | --- |
| `esc` | Stop the turn. Close a card or a window. |
| `ctrl+c` | Stop the turn, clear the composer, or close Mercury. |
| `shift+tab` | Change the permission mode. |
| `alt+p` | Choose a model. On macOS, `opt+p`. |
| `shift+←` | Go to the Session Manager. `shift+→` goes back to the chat. |
| `ctrl+o` | Open or close the transcript. |
| `ctrl+r` | Search your earlier prompts. |
| `ctrl+x y` | Copy the last answer. |
| `ctrl+x u` | Take back your last prompt and its changes. |
| `ctrl+x k` | Open `/workbench`. |
| `ctrl+x f` | Find a file and put its path in the prompt. |
| `ctrl+x g` | Search words in the files and put the file and the line in the prompt. |
| `ctrl+l` | Repair the screen when its text is not correct. |
| `ctrl+a`, `ctrl+e` | Go to the first or the last character of the line. |
| `ctrl+w`, `ctrl+u`, `ctrl+k` | Delete the word before, all before, or all after the cursor. `ctrl+y` puts it back. |

`ctrl+x y` is two keys. Press `ctrl+x`. Release it. Then press `y`.

## Change a key

1. Type `/keys`.
2. Type `stash`, for example, to find the action `chat:stash`. Select its row.
3. Press `ctrl+r`. Then press the new key.

The new key works immediately. The old key also works. `ctrl+c` and `ctrl+d` cannot change. Most keys inside cards, lists and the transcript are fixed.

You can also write the file yourself. `/keybindings` opens `keybindings.json` in Mercury's home folder. On macOS and Linux the path is `~/.quicksilver/keybindings.json`. A project can have its own file, `.mercury/keybindings.json`. For example:

```json
{
  "bindings": [
    {
      "context": "Chat",
      "bindings": {
        "ctrl+g": "chat:externalEditor",
        "alt+n": "chat:newline",
        "ctrl+x d": "command:diff",
        "shift+b": null
      }
    }
  ]
}
```

`command:diff` runs `/diff`. `null` removes a default key. Mercury reads the file when you save it. If it finds an error, the chat says `1 keybinding error found — /health shows the details`. To get the default keys back, delete the file.

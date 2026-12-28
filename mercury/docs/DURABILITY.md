# When something stops

<!-- answers: is my work lost when the window closes, Mercury or the computer crashes, the power or the network goes, the laptop sleeps, the provider has a limit or the disk is full; does the agent continue by itself, and what do I type then -->

Mercury saves a chat while the agent works: each prompt, each answer and each tool result. If something stops during a turn, you can continue from there. The files that the agent changed stay as they are.

## If something stops during a turn

| What stops | What you see | What you do |
| --- | --- | --- |
| The network | `reconnecting — reconnect 2 after network unreachable`. Mercury tries again for 8 hours. When the network is back, the turn continues in approximately one second. | Nothing. |
| The network, for more than 8 hours | `API Error: The patience budget for this reply is spent.` The turn stops. Then `Mercury continues this turn by itself when the provider answers.` | Nothing. To continue earlier, write a prompt. |
| The provider, for a short time | `retrying`. Mercury tries again until the provider answers. | Nothing. |
| The provider, because of your limit | `OpenAI says this account's 5-hour limit is reached on GPT-6.3 Astra   resets 1:50pm`. Then `Mercury continues this turn by itself at 13:50 (in 3h6m)`. | Nothing. When the usage limit ends, the turn continues. To continue earlier, see [A limit is reached](PROVIDERS.md#a-limit-is-reached). |
| The last terminal, with no phone connected | By default, the chat stops. With `Work with all windows closed` on in `/config`, the chat and its crewmates continue. | Type `mercury -c` in the project folder. If the chat stopped, write `continue`. The crewmates stay `stopped` until you resume them. |
| The computer | At the next start, the chat as it was. | Type `mercury -c` in the project folder. After a crash, a chat with crewmates continues by itself. |
| A process of Mercury in the background | `the background daemon ended — Mercury starts it again`, or a row with `notice`. The turn continues. | Nothing. |
| A process of Mercury in the background that does not answer | Your prompt waits. After one minute, Mercury starts a new process and sends the prompt. The chats continue. | Nothing. |
| A chat that needs more time to answer, for example because the computer has a high load | `This chat needs more time to answer. Its work continues.` Your prompts wait. Mercury does not stop the chat. | Nothing. |
| A chat that does not answer and does no work | `The chat did not answer. Mercury starts it again.` Mercury does this after 40 seconds without work. On a computer with a high load, it can take longer. Then the chat gets the prompts that waited. It gets each prompt one time, in the order in which you sent them. | Nothing. |
| A chat on Windows that waits for a file | `This chat waits for a file. Your prompts also wait.` | Wait. When the other program closes the file, the chat continues with your prompts. |
| The disk is full, during a turn | `Mercury cannot save this session: the disk is full.` The agent continues. | Delete files that you do not need. Mercury then saves the chat. |
| The disk is full, before a prompt | `the disk is full, so the session cannot be saved`. Your prompt is in the composer again. | Delete files that you do not need. Then press `Enter`. |

If the computer goes into sleep mode, the turn waits. It continues when the computer is on again.

## After a crash or a power cut

Go to the project folder and type `mercury -c`. Then you find:

- **The chat:** all complete messages are there.
- **A command that did not finish:** it has no result, and it does not start again by itself. After you write `continue`, the agent reads which command stopped.
- **A prompt that waited:** Mercury sends it when you open the chat.
- **Words that you did not send:** they are in the composer.
- **Crewmates:** those that worked continue from their last step. The chat says so: `2 background crewmates continue after a crash`. See [Leave the chat or close Mercury](CREW.md#leave-the-chat-or-close-mercury).
- **Your files:** the changes of the agent stay. See [Undo what the agent did](CHAT.md#undo-what-the-agent-did).

If the crash occurred while Mercury wrote to the disk, the chat says `The last line of the record is not complete: the session goes on without its 476 bytes.` Only this line is missing. You do nothing.

If the chat is not there, see [Where did my chat go](SESSIONS.md#where-did-my-chat-go). To let the agent work without a window, see [What stops when you close a window](SESSIONS.md#what-stops-when-you-close-a-window).

## Set the time that Mercury waits for the network

Mercury waits 8 hours for the network. For a different time, write the minutes into `settings.json` in Mercury's home folder:

```json
{ "patience": { "recoveryBudgetMinutes": 120 } }
```

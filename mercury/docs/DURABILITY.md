# When something stops

<!-- answers: is my work lost when the window closes, Mercury or the computer crashes, the power or the network goes, the laptop sleeps, the provider has a limit or the disk is full; does the agent continue by itself, and what do I type then -->

Mercury saves a chat while the agent works: each prompt, each answer and each tool result. If something stops during a turn, you can continue from there. The files that the agent changed stay as they are.

## If something stops during a turn

| What stops | What you see | What you do |
| --- | --- | --- |
| The network | `reconnect 2 of 23 after network unreachable`. Mercury tries again for 20 minutes. When the network is back, the turn continues. | Nothing. |
| The network, for more than 20 minutes | `API Error: the network was unreachable through 23 reconnects over 20m`. The turn stops. | When the network is back, write `continue`. |
| The provider, for a short time | `retrying`. Mercury sends the request again until the provider answers. | Nothing. |
| The provider, because of your limit | `rate limited (3 h 0 min wait)`. The turn stops. | After the reset, write `continue`. See [A limit is reached](PROVIDERS.md#a-limit-is-reached). |
| The window or the computer | At the next start, the chat as it was. `The window closed` is below the turn. | Type `mercury -c` in the project folder. If crewmates worked, the chat and its crewmates continue. If not, write `continue`. |
| A process of Mercury in the background | `the background daemon ended — Mercury starts it again`, or a row with `notice`. The turn continues. | Nothing. |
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

If the crash interrupted a write to the disk, the chat says `The last line of the record is not complete: the session goes on without its 476 bytes.` Only this line is missing. You do nothing.

If the chat is not there, see [Where did my chat go](SESSIONS.md#where-did-my-chat-go). To let the agent work without a window, see [What stops when you close a window](SESSIONS.md#what-stops-when-you-close-a-window).

## Wait longer for the network

Type `/config`, search for `patience` and set `Stream idle patience` to `patient`. Mercury then tries again for 40 minutes, not 20.

For a different time, write the minutes into `settings.json` in Mercury's home folder:

```json
{ "patience": { "recoveryBudgetMinutes": 120 } }
```

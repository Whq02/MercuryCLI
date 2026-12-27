# The advisor: a second model that gives advice

<!-- answers: how to let a second model read the chat and give advice: /advise on and off, its model, how often it writes a note, what it costs, and how to turn it off for all chats. -->

The advisor is a second model. It reads your chat at intervals and writes a short note to the model of the chat. The note is not for you, but you can read it. Use it when a small and fast model runs the chat and you want a larger one to check it.

The advisor is off until you turn it on, because it uses tokens.

## Turn the advisor on

You do steps 1 and 2 one time. You do step 3 in each chat.

1. Type `/submodels`. Select a model. Press `Enter`. You can choose a model of every provider that you signed in to, also a local one. The key `e` changes its effort. Press `esc` to close the window.
2. Open `/config`. Type `advisor`. Press `Enter` to select the row `Advisor`. Press `→` for `on`. Press `Enter` to save.
3. In the chat, type `/advise on`.

The answer is `advisor on for this chat   claude-fable-5-2   every 10 minutes`. If a step is missing, the answer tells you which one:

- `no advisor model pinned — /submodels sets one`
- `off in the settings — /config → Advisor must be on for any chat to get notes`

A new chat always starts with its advisor off. If you change the model of the chat, or continue the chat later, its advisor stays on. `/advise` alone shows the state.

## Read a note

```
22:21:50 [advisor]   claude-fable-5-2   every 10 minutes
  The new parser has no test for an empty input.
  Add that test before you change the next file.
```

The model of the chat reads the note before its next step. The note is advice. It is not an order from you, and it gives no permission.

If the advisor has nothing to add, you see no note. If its model gives no answer, one row tells you why, and the chat continues: `had nothing to say this round — Invalid API key   Fix ANTHROPIC_API_KEY`.

## Change how often it writes

The advisor writes its first note after 10 minutes, at the next step of the chat. Then it writes one note for each 10 minutes. If the chat does nothing, the advisor does nothing.

To change the time, open `/config` and select `Advisor interval`: 2, 5, 10, 20, 30, 45 or 60 minutes.

Between two notes, the model of the chat can ask the advisor a question. It uses the tool `AskAdvisor` for that.

## See what the advisor costs

Each note is one request to the model of the advisor, with the new part of the chat. `/usage` shows the total on its own line: `Advisor: 1,200 input   42 output tokens   $0.0113`. For a lower cost, choose a longer interval, a lower effort or a smaller model.

## Use the advisor in a run

`mercury run --advise "Check the tests"` turns the advisor on for one run. Do steps 1 and 2 before that. Without them, the run has no advisor, and Mercury does not tell you.

The variable `MERCURY_ADVISOR_MODEL` sets the model for one start of Mercury. During that time you cannot choose a different one in `/submodels`.

## Turn the advisor off

`/advise off` turns it off in this chat.

To turn it off in all chats, open `/config` and select `Advisor`. Press `←` for `off`. Press `Enter` to save. Mercury then sends nothing to that model. To delete the model, select `Unset` in `/submodels`.

[Crewmates](CREW.md) never have an advisor.

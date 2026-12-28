# Models

<!-- answers: how to change the model or the default model, get deeper or faster answers (effort), add your own server, see the context window, search the web, and why a model was refused. -->

Mercury runs each chat on one model of a provider that you signed in to. This page tells you how to choose the model, the effort and the default. To connect a provider, read [Providers and sign-in](PROVIDERS.md).

## Change the model

Type `/model` in a chat. A window opens with one group for each provider and one row for each model. Use `↑` and `↓` to select a row. Press `Enter`. The next message uses that model, and the status row shows its name.

To find a model, type a part of its name. Mercury starts to search at the first letter. `tab` moves between your text and the rows. `esc` clears your text. The next `esc` closes the window, and the model stays the same.

```
▾ ANTHROPIC   API key   …-000   15 live
  Sonnet 5.6            claude-sonnet-5-6                          1M ctx
  Opus 5.6              claude-opus-5-6                            1M ctx
❯ Haiku 5.5             claude-haiku-5-5              current      1M ctx
```

| On the screen | What it tells you |
| --- | --- |
| `15 live` | You can choose from 15 models of this provider. |
| `1M ctx` | Size of the context window, in tokens |
| `current` | Model of this chat |
| `next` | You chose this model while the old model worked. The chat changes to it when the turn ends. |
| `unavailable` | You cannot choose this model. Select the row, and the last lines of the window tell you why. |
| `GPT — sign in`, `DeepSeek — attach a key` | You are not signed in to this provider. `Enter` opens the sign-in. |
| `↓ 10 more   ↵ unfolds the rest` | More models are in this group. Press `Enter` on this row. |
| `run it → /llmhost` | Mercury can start this model on a cloud machine or on your own. Read [Host a model](LLM-HOST.md). |

More keys: `←` and `→` close and open a group. `pgup` and `pgdn` move one page. `ctrl+e` changes the effort.

A few models have two context windows, for example Opus 4.6: `1M ctx` and `200k ctx`. `ctrl+w` changes between them.

You can also type the model: `/model opus`, `/model Opus 5.6` or `/model claude-opus-5-6`. The answer tells you how to go back:

`Opus 5.6 → claude-opus-5-6   21:23 UTC   saved as your default for new sessions — /model claude-haiku-5-5 switches back to Haiku 5.5`

If no model has the name that you entered, the window opens and shows the nearest names: `'opsu' names no listed model (nearest: Opus 5   Opus 5.6   Opus 5.5); pick a row below`.

## Change the default model

The model you choose with `/model` also becomes the default for new chats. To change the default without a chat, open `Default Model` on the home screen. To delete the saved default, type `/model default`.

A new chat takes the first item of this list that you set:

1. `--model` on the command line
2. the variable `MERCURY_MODEL`
3. the default you saved (`engine.model` in the settings)
4. the default model of the provider you signed in to last. For Anthropic this is Opus 5.5, or Fable 5.2 with a Claude Max 20x subscription. For the other providers it is usually the latest model that your account has.

`mercury health` has a row `Default model`. It tells you which model a new chat takes, and why.

## Name a model

`/model` and `--model` take the same names:

| You type | You get |
| --- | --- |
| `opus`, `sonnet`, `haiku`, `fable` | Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2 |
| `Opus 5.6`, `Sonnet 5.6` | Latest Claude Opus and Claude Sonnet. `opus` and `sonnet` alone still give 5.5. |
| `gpt` | Latest GPT model that your account has |
| `glm`, `kimi`, `deepseek`, `grok`, `muse`, `mistral`, `minimax`, `cohere`, `qwen` | Default model of this provider for your account |
| `claude-opus-5-6`, `gpt-6.3-astra` | Model with this identifier |
| `claude-opus-4-6[1m]` | Opus 4.6 with its 1M context window |
| `openrouter/<vendor>/<model>`, `huggingface/<org>/<model>` | Model of a gateway |
| `local/<model>` | Model of a server on your machine, for example Ollama. Read [Local setup](LOCAL-SETUP.md). |
| `compat/<name>/<model>` | Model of your own endpoint. Read [Add your own server](#add-your-own-server). |

In a run: `mercury run --model "Opus 5.6" "Check the tests"`.

`mercury models` prints each provider you signed in to, with its models and their effort levels. `mercury models --json` gives the same as JSON.

A new model of your account appears in `/model`, and you do not need to update Mercury. A Claude model that no list has can still run: `mercury run --model claude-...` sends the identifier, and Anthropic answers if the model exists. To add that identifier as a row in `/model`, put it in the variable `MERCURY_CUSTOM_MODEL_OPTION`.

## Change the model in the middle of a chat

The new model gets the full conversation: your prompts, the replies, and each tool call with its result. The reasoning of the old model is not always included. If Mercury removes it, `ctrl+o` shows `Preserved thinking: 1 thinking block written by Haiku 5.5 stays out of the requests to Fable 5.2`.

If the model works, the change waits. The status row shows `Haiku 5.5 → opus` until the turn ends.

If the conversation is larger than the window of the new model, `Model switch preview` opens with both numbers. `Enter` makes a summary of the conversation with the old model, then changes the model. `esc` keeps the old model.

The first message after a change costs more, because the new model has no part of the conversation in its [prompt cache](#why-a-long-pause-costs-more-the-prompt-cache).

## Get deeper or faster answers: effort

`/effort` opens the levels of the model in use. `/effort low` sets a level immediately.

| Level | Use it for |
| --- | --- |
| `low` | Short questions. It is the fastest level and uses the smallest number of tokens. |
| `medium` | Usual work |
| `high` | Work with more tests and more checks |
| `xhigh` | Complex code and long runs |
| `max` | Work that needs the most reasoning. It takes the most time and tokens. |
| `persistent` | One goal that takes many hours. Only `gpt-6.3-astra` has it. |
| `auto` | No saved level |

Mercury saves the level for later chats: `Saved as your default for future sessions.` `/effort auto` deletes the saved level. The chat you are in keeps its level until you choose a different one. Mercury does not save `persistent`: that level is only for the chat you are in.

With no saved level, a chat runs at `high`, and `mercury run` uses the default of the model.

Not every model has all levels. Haiku 4.5 has none. Sonnet 4.6 has no `xhigh`. GLM-5.4 has `low`, `high` and `max`. If the model does not have the level you set, Mercury uses the nearest level that it has and tells you: `glm-5.4 has no medium, so its next request runs low`.

In a run, add `--effort low`. The variable `MERCURY_EFFORT_LEVEL` sets the level for one start of Mercury. Mercury then does not use the saved level.

For faster answers at a lower cost, choose a smaller model, for example Haiku 5.5, or a lower level.

## Read or stop the reasoning

The chat shows the reasoning of the model as one row: `∴ thinking… ▸`. Press `ctrl+o` to read the text. Press `ctrl+o` again to go back.

To stop the reasoning, open `/config`, type `thinking` and press `Enter` to select the row. Press `→` for `off`, then `Enter` to save. The setting is `engine.reasoning`. A few models always reason: the row then says `n/a — Fable 5.2 keeps thinking on` or `n/a — GPT models take the effort dial`. For those models, use a lower effort.

## Which model does the small work

For the title of a chat and the summary of a web page, Mercury uses the model of the chat at a low effort. For a title it can also take a model of the same provider with a lower price. To give this work to a small local model, use `Helper model` in `/config` ([Local setup](LOCAL-SETUP.md)).

Crewmates use the model of the chat, unless you ask for a different model ([Crew](CREW.md)). The second model that gives advice has its own setting ([Advisor](ADVISOR.md)).

## See the context window

The side panel shows how full the window is: `ctx 3% 1M`. `/context` shows what uses it. `/model` shows the window of each model.

`~200k` tells you that no source gives the window. Mercury then uses 200,000 tokens. `1.05M pin` is a number from Mercury, before the provider confirms it.

You can give the facts of an unknown model. Put them in `settings.json` in Mercury's home folder (`~/.quicksilver`, or `%LOCALAPPDATA%\Quicksilver` on Windows):

```json
{
  "models": {
    "compat/mybox/qwen-test": {
      "contextWindow": 32768,
      "prices": { "input": 0.5, "output": 1.5 }
    }
  }
}
```

The side panel then shows `33k` as the window, and the cost in dollars in place of `unpriced`. The prices are US dollars for 1,000,000 tokens.

## Add your own server

Mercury can use every server that has the OpenAI API, for example vLLM or a gateway of your team.

Type `/logins`, select `Add an OpenAI-compatible endpoint` and press `Enter`. Mercury asks for the address (`http://192.168.1.20:8000/v1`), a name and a key. The name field already has a name from the address. To use your own name, delete that text with `Backspace` first. If the server has no key, leave the key empty. The answer is `mybox added at http://192.168.1.20:8000/v1   2 models   /model shows them under mybox`.

Mercury writes the server into `settings.json` in its home folder. You can also write it there yourself:

```json
{
  "compatProvider": {
    "mybox": { "baseUrl": "http://192.168.1.20:8000/v1", "label": "My box" }
  }
}
```

In `/model`, the group is `CUSTOM ENDPOINT   MY BOX (MYBOX)`, and the identifiers start with `compat/mybox/`. Mercury reads the models from the server. If the server gives none, add the names: `"models": ["qwen-test"]`.

- To add or change the key later, type `/logins compat/mybox`. You can also put the key in the variable `MERCURY_COMPAT_<NAME>_API_KEY`, with `MYBOX` as the name here.
- To send more headers, add `"headers": { "x-team": "blue" }`.
- If the server has only the Responses API, add `"dialect": "responses"`.
- Mercury reads `compatProvider` from your own settings, not from the settings of a project.

To use a server without settings, set `MERCURY_COMPAT_BASE_URL` and `MERCURY_COMPAT_MODELS`. The identifier is then `compat/<model>`.

If you or your team made the certificate of an `https` server, put its path in the variable `NODE_EXTRA_CA_CERTS`. Then start Mercury again.

If the server does not answer, the status row says `reconnecting — reconnect 1 after network unreachable (connection refused)`. Start the server, or press `esc` to stop.

## Why a long pause costs more: the prompt cache

A provider keeps the first part of your conversation for a short time. During that time, the old text costs only a small part of its price with each message. After a long pause, the next message costs the full price for all of it.

Anthropic keeps the tools, the instructions and the conversation for 5 minutes or for 1 hour. Mercury compares the two with the times between your messages and between your chats, and uses the one that costs less. `/caching` shows the times and prices of each provider. You cannot change values there.

For GPT-5.6 and later with an OpenAI API key, Mercury makes the same comparison for the tools and instructions. It compares 30 minutes and 12 hours. You can set the time with `routing.openai.promptCacheTtl`: `30m` or `12h`.

## What each step sends to Claude

With a Claude model, Mercury sends the full conversation one time. Each later step sends only what is new. For this, Anthropic keeps the conversation in memory. Anthropic encrypts the data and does not write it to a disk. Anthropic deletes it one hour after the last use, or earlier.

Anthropic does not include this feature in its Zero Data Retention policy. If your group has Zero Data Retention, write this in your settings:

```json
{ "routing": { "anthropic": { "messageThreads": false } } }
```

Each step then sends the full conversation. Your administrator can write the same key for all users of a computer. The variable `MERCURY_MESSAGE_THREADS=0` does the same.

## One open connection for each chat

With an OpenAI API key, a ChatGPT plan or an xAI API key, Mercury keeps one connection open for each chat. Each step then sends only its new text, so the answer starts earlier. The price does not change. If the connection ends, Mercury opens a new one and sends the full chat again.

If your network does not permit this connection, Mercury sends each request separately. To always send separate requests, set `routing.webSocket` to `false`.

## Choose who can answer on OpenRouter

Mercury asks OpenRouter to use only hosts that do not store your data and that accept all parameters. To change that, open `/config` while the chat uses a model of OpenRouter. Select `OpenRouter routing policy`. The setting is `routing.openrouter`, with `dataCollection`, `requireParameters`, `allowFallbacks` and `zeroDataRetention`.

## A model was refused

Mercury never uses a different provider in place of the one you chose. It stops and tells you why.

| Words in the message | What to do |
| --- | --- |
| `Not logged in`, `cannot run: no openai sign-in is saved` | Sign in with `/logins`. |
| `choose a model` | Open `/model` and choose a row. |
| `names no listed model` | Use one of the nearest names, or read the names in `mercury models`. |
| `not served by the connected OpenAI API key` | Choose a different row, or sign in to an account that has the model. |
| `is not offered by the OpenAI API key (env) live catalogue` | Your account does not have this model. The message then gives the models that you can use. |
| `Prompt is too long` | Type `/compact` or `/clear`, or choose a model with a larger window. |
| `has no configured endpoint in compatProvider` | Correct the name after `compat/`, or add it to your settings. |
| `no local server lists this model` | Start the local server, then open `/model` again. |
| `Unrecognised effort level` | Use `low`, `medium`, `high`, `xhigh` or `max`. With `gpt-6.3-astra`, you can also use `persistent`. |

## Search the web

Ask in the chat, and the model uses the tool `WebSearch`. It works with each model, also with a local model. It needs no key. The only cost is the tokens of the results. The search engine gets your words and your IP address.

Install Mercury's own browser one time with `/browser install` ([Browser](BROWSER.md)). Mercury then asks Google, DuckDuckGo and Brave Search in this order. Without that browser, Mercury reads the results page of DuckDuckGo, which can refuse programs: `DuckDuckGo rate-limited this client`. To stop this, set `DuckDuckGo page scraping` to `off` in `/config`.

To read one page, the model uses [WebFetch](WEBFETCH.md).

## Hide a provider or a model

In `settings.json`, `"engine": { "disabledProviders": ["openrouter"] }` removes a provider from `/model`. `"engine": { "roster": ["opus", "claude-haiku-5-5"] }` shows only these models.

# Providers and sign-in

<!-- answers: how to sign in with a Claude, ChatGPT, Gemini or Copilot subscription or an API key, also without a browser, what it costs, which variable a provider reads (ANTHROPIC_API_KEY), a second account, sign out, what is left of a limit, and what to do when a sign-in or key is refused. -->

A provider runs the model. You sign in with a subscription or with an API key. You can use many providers at the same time. Each model runs on its own provider, and Mercury does not replace the provider by itself.

The page `PROVIDER-LIST.md`, which Mercury writes itself, has the tables: each provider and key host, its word, its variable, its key page and the start of its model ids.

## What it costs

Mercury has no price. The provider of your model can charge you:

- **Subscription:** your plan includes the model. The plan has limits, for example for five hours and for seven days. See [what is left](#see-what-is-left).
- **API key:** the provider charges you for each request. The usage card at the side of a chat shows the approximate cost of the chat, for example `spend $0.26`.
- **A model on your computer:** no provider charges you. See [Local models](LOCAL-SETUP.md).

To use a smaller number of tokens, type `/clear` before a new task, select a smaller model with `/model`, or use a lower `/effort`. Crewmates use the same plan or key.

## Sign in

1. Type `/logins` in a chat, or select `Logins/Keys` on the home screen.
2. Write a part of the provider name, for example `copilot`.
3. Press Enter. If the card shows more than one row, select a row. Then press Enter.
4. Approve the sign-in in your browser. For an API key, paste the key. Then press Enter.

Mercury then shows the result, for example `Signed in as you@example.com.` Press Enter to close the card. To open one provider at once, write its word: `/logins openai`. `/login` is the same command.

A chat that you opened before your first sign-in gets a model after the sign-in. If its last row still says `no model chosen`, type `/model` and select one.

The first start of Mercury shows 24 providers in the step `Sign in`. To sign in later, press `s`. That step does not show GitHub Copilot and the other accounts. Use `/logins` for them.

## Sign in with a subscription

| Subscription | Command | What you do |
| --- | --- | --- |
| Claude (Pro, Max, Team or Enterprise) | `/logins claude` | Select `Claude subscription — browser sign-in`. If the page shows a code, paste it in the card. |
| ChatGPT | `/logins chatgpt` | Select `ChatGPT subscription — browser sign-in`. |
| Google AI Pro, Google AI Ultra, or a Google account without a subscription | `/logins gemini` | Select `Sign in with Google`. After the line about the terms, press Enter two more times. |
| GitHub Copilot | `/logins`, then `copilot` | Keep the Enterprise host empty for github.com. Then enter the code on the GitHub page. |
| SuperGrok or X Premium | `/logins grok` | Select `Sign in with your Grok account`. Then enter the code on the xAI page. |
| Kimi | `/logins kimi` | Select `Sign in with Kimi`. Select `Global` or `Mainland China`. Then enter the code on the Kimi page. |
| Muse Code | `/logins muse` | Select `Sign in with Meta`. Then enter the code on the Meta page. |
| GLM Coding Plan | `/logins glm` | Select `GLM Coding Plan key`. Then paste the key. |
| MiniMax M Plan | `/logins minimax` | Paste the key of the plan. |
| Qwen Token Plan or Qwen Coding Plan | `/logins qwen` | Paste the key. Mercury finds the region and the plan of the key. |

If a GitHub Copilot model needs your consent, the sign-in gives that consent in your GitHub account.

The same list has Cursor, Kiro, GitLab Duo, Factory Droid, Azure OpenAI, Google Vertex AI and other accounts. Find them by name.

## Sign in with an API key

In `/logins`, select the provider and its row for a key. Mercury opens the page that makes the key. Paste the key. Then press Enter. The card hides the key and shows only its last four characters.

Mercury asks most providers if the key is valid. If the provider refuses it, the card says `nothing stored`.

You can also set the environment variable of the provider before you start Mercury:

```sh
export GROQ_API_KEY=your-key
```

In PowerShell, write `$env:GROQ_API_KEY = "your-key"`. The page `PROVIDER-LIST.md` has the name of each variable. Examples are `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY` and `XAI_API_KEY`.

When a window finds `ANTHROPIC_API_KEY` for the first time, it asks `Use this key? Anthropic then charges you for each request.` The answer `No, ignore it` is selected. With that answer, Mercury does not use the key.

To change the answer later, open `/config` and type `custom`. Press Enter to select the row `Use custom API key`. Press `→` for `on`. Then press Enter to save. If the chat has no model, type `/model` and select one. Before you answer the question, `mercury run` uses the key.

Each chat uses the variables of the terminal in which you opened it. A chat that is open does not see a variable that you set later. Close its window. Set the variable.

Start `mercury` in the same terminal. Then open the chat again. A key that you store with `/logins` works in all windows.

Mercury can also get a key from a command, for example from a password manager. Write the command in `settings.json`: `{"credentials": {"keyCommands": {"deepseek": "pass show deepseek"}}}`. The name is the word of the provider.

## Sign in from the command line

| Command | Result |
| --- | --- |
| `mercury auth login` | signs in to a Claude subscription in the browser |
| `mercury auth login openai` | asks for the browser, an API key or a code |
| `mercury auth login groq` | asks for the key and hides it |
| `mercury auth login groq --key KEY` | stores the key without a question, for a script |
| `mercury auth login zai --key KEY --coding` | stores a key of the GLM Coding Plan |
| `mercury auth login openai --device` | shows a code for a browser on a different computer |
| `mercury auth list` | shows each provider and its account |
| `mercury auth status openai` | shows the accounts of one provider. If you are not signed in, the exit code is 1 |

Your shell can keep a command with `--key` in its history. These commands accept each word of the page `PROVIDER-LIST.md`, for example `mercury auth login compat/github-copilot`.

## Sign in on a computer without a browser

- Claude: the card shows an address. Press `c` to copy it. Open it on a different computer. Then paste the code from that page.
- ChatGPT: press `d` in the card to get a code, or use `mercury auth login openai --device`. ChatGPT must permit device codes in its security settings.
- Grok, Kimi, Muse Code, Hugging Face, Nous Portal and OrcaRouter show an address and a code. In a terminal, use `--device`.
- OpenRouter and Devin: select the row that starts with `Headless`.
- Google: sign in on the other computer. The last page does not open there. Copy its address and paste it in the card.
- CI: `mercury auth mint` makes a Claude token that is valid for one year. Set it as `MERCURY_OAUTH_TOKEN`.

## Which account Mercury uses

`/accounts` lists each account and key. The row in use says `active source`. Mercury never shows a key or a token.

- A key in a variable has priority over a stored key of the same provider.
- For Claude, Kimi, Hugging Face, Nous Portal, OpenRouter and Devin, the variable also has priority over the sign-in.
- For ChatGPT, Grok, Muse Code and Google, the sign-in has priority over the variable.
- `GOOGLE_API_KEY` has priority over `GEMINI_API_KEY`.

A command of the model can read your environment and the keys in it. A stored key is not in the environment, but a program that the agent starts can find it. See [Files that Mercury protects](TRUST.md#files-that-mercury-protects).

## Use a second account

Mercury keeps one sign-in and one API key for each provider. A second sign-in with the same provider replaces the first.

You can have a subscription and an API key for Claude or ChatGPT at the same time. To use the other one, open the provider in `/logins`. Then press `s`. The next turn uses it.

If you have two subscriptions with one provider, make a second profile. Select `Profiles` on the home screen. Then press `n`. The new profile has its own sign-ins, settings and sessions. The command `mercury2` starts it.

## Sign out

- One account: open `/accounts`. Select the row. Then press Backspace two times. In a terminal, use `mercury auth logout openai`.
- All accounts: type `/logout`, or use `mercury auth logout` in a terminal. `/logout` also closes Mercury. The next start shows the first steps again. Your sessions and settings stay.
- A key in a variable: Mercury cannot remove it. Remove the variable from your shell.

This removes the sign-in from your computer. `/logout` also ends the Claude sign-in at Anthropic. For a different provider, remove Mercury in the account settings of that provider.

## Where keys and sign-ins are

| System | Location |
| --- | --- |
| Linux | in files in `~/.quicksilver/secrets`. Only your user can read them |
| macOS | in the same files. The Claude sign-in and the Claude key are in the Keychain |
| Windows | in files in `%LOCALAPPDATA%\Quicksilver\Secrets`. Only your Windows user can read them |

## Select the provider of new sessions

A new session starts on the latest model of your last sign-in. `/defaultprovider` shows all providers, and Enter selects one. `/defaultprovider anthropic` selects it at once. A chat that is open keeps its model.

A model that you select with `/model` has priority. Mercury saves it as `engine.model`. For more, read [Models](MODELS.md).

To hide a provider in `/model`, add its word to `engine.disabledProviders` in your settings: `{"engine": {"disabledProviders": ["openai"]}}`. `mercury run` then refuses the models of that provider. The sign-in stays.

## See what is left

The usage card at the side of a chat shows the provider in use, the account and each window. `5h ━━━━ 41% 1h 59m` means: you used 41% of the five-hour window, and it starts again in 1 hour 59 minutes.

`/usage` shows all providers. Providers with a sign-in are first. `mercury usage` prints one line, and `mercury usage --json` prints all figures. Mercury reads the figures from the provider at most one time each minute.

The provider decides what you can see:

- Claude, ChatGPT, Kimi, Muse Code and the GLM Coding Plan: each window and its reset.
- Google sign-in: the quota that is left for each model.
- OpenRouter, DeepSeek and Moonshot keys: the credit or the account balance.
- xAI and Mistral keys: the usage of the team, after you add a second key. For xAI, `/logins xai` asks for it. For Mistral, set `MISTRAL_ADMIN_API_KEY`.
- Other keys: only the tokens of this session. The page of the provider shows the rest.

`mercury usage --history --days 7` adds the sessions on this computer by day, model and project. Its dollar figures are estimates.

At 80% and at 90% of a window, a line below the composer tells you, for example `Anthropic: 82% of the session limit used`.

## A limit is reached

Mercury stops the turn and names the provider that refused it. It does not use a different provider. Mercury puts your prompt in the composer again.

To continue now, type `/model` and select a model of a different provider. Mercury then sends the prompt again. If you wait for the reset, send the prompt yourself.

| Limit | Message |
| --- | --- |
| Claude subscription | `Anthropic says this account's session limit is reached on Haiku 5.5   resets 12:05am` |
| Claude, with the time until the reset | `Anthropic is rate limited (2 h 0 min wait)` |
| ChatGPT subscription | `the ChatGPT plus subscription request was refused (openai-usage_limit_reached)` |
| GLM Coding Plan | `Z.AI is rate-limiting this account` |
| API key without credit | `reports the account out of credit`. Add credit with the provider. Then write the prompt again |

## A sign-in or a key is refused

Mercury puts your prompt in the composer again. After a new sign-in, Mercury sends it.

| Message | What to do |
| --- | --- |
| `Not logged in   Run /logins` | Type `/logins` and sign in. If the key is in a variable, read [Sign in with an API key](#sign-in-with-an-api-key). |
| `choose a model   /model` | Type `/model` and select a model. If the list has no model, sign in first. |
| `no model to run` in `mercury run` | Use `mercury auth login`, or name a model with `--model`. |
| `cannot run: no anthropic sign-in is saved` | Sign in to that provider, or name a model of a different provider with `--model`. |
| `Anthropic sign-in expired` | Type `/logins claude` and sign in again. |
| `Invalid API key   Fix ANTHROPIC_API_KEY` | Correct the variable in your shell, or remove it. |
| `OpenAI rejected the ChatGPT plus subscription credential` | Type `/logins chatgpt` and sign in again. |
| `DeepSeek rejected the credential`, or a different provider | Make a new key on the page that the line names. Store it with `/logins`. If you use a variable, correct the variable. |
| `Groq refused this key (HTTP 401) — nothing stored` | Copy the full key again. Use a key of this provider. |
| `No QwenCloud or Model Studio endpoint accepted this key` | Set `DASHSCOPE_BASE_URL` to the address of your region. |
| `did not list its models (HTTP 401) — check the key` | Type `/logins` again and paste a valid key. Mercury stored this one, but the key host refused it. |
| `UNVERIFIED` | Send a prompt to test the key. Mercury stored it, but the provider did not answer the check. |
| `the chat could not start` and `no-credential` | Type `/logins` and sign in. If the key is in a variable, set the variable in the same terminal. Then start `mercury` there. |
| `needs a key for DeepInfra` | Type `/logins compat/deepinfra`, or set the variable that the line names. |
| `The browser did not open` | Press `c` to copy the address. Then open it in a browser. |
| `loopback listener unavailable (port 1455 is taken)` | Close the other sign-in on this computer, or paste the address of the last page. |
| `The token exchange failed — try again.` | Press Enter to sign in again. |
| `Kimi sign-in expired before the code was entered` | Start the sign-in again. |
| `Unknown provider family` | Use a word from the list in the message. |

## Notes for some providers

- GLM: Mercury finds the plan of a key in `ZAI_API_KEY` itself. To set the plan yourself, set `ZAI_KEY_PLAN` to `coding` or `general`.
- Amazon Bedrock: requests use the Region `us-west-2`. To use a different Region, set `MERCURY_BEDROCK_REGION`. Mercury uses `AWS_BEARER_TOKEN_BEDROCK` only after you select a Bedrock model or type `/defaultprovider bedrock`, because other AWS tools also read that variable.
- OpenRouter: Mercury asks for hosts with `data_collection` set to `deny` that support all parameters of the request. If OpenRouter finds no host for a model, use the row `OpenRouter routing policy` in `/config`.
- GitLab Duo Agent: the card asks to turn on three settings for the full GitLab group. Only the owner of the group can do that. `No, change nothing in GitLab` keeps your group as it is.
- Your own server: [Models](MODELS.md) tells how to add its address.

## JEV: a second opinion for the model

JEV is an optional service of TypeSafe. With JEV, your model can ask a second model a closed question about facts. The answer is a number. Each question has a cost, and TypeSafe gets the facts. JEV is off until you turn it on.

1. Type `/jev on`. To use OpenRouter for it, type `/jev or on`.
2. For TypeSafe, type `/jev` and select the row `Key`. Press Enter. Paste the key. Then press Enter again. You can also set `TYPESAFE_API_KEY`. With OpenRouter, JEV uses your OpenRouter key.

From the next prompt, the model has the tool `JevEval`. `/jev` shows the state, the number of requests and the cost of this chat. JEV can use $20.00 for each chat. To set a different value, select the row `Allowance`. `/jev off` turns JEV off.

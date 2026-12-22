# Mercury

<!-- answers: what Mercury is, the steps of the first start and the sign-in, which page tells about which subject, how to report a problem, and its licence. -->

Mercury is an agent that works in your terminal. You tell it what you want. It reads and edits the files of your project, runs commands, and shows you what it did. You select the provider and the model. You decide what it can do on its own.

Mercury runs on macOS, Linux and Windows. This is version 2.0.

## Start

1. Install Mercury with the one line in [Install](INSTALL.md).
2. Open a terminal in your project folder and type `mercury`.
3. The first start asks for a theme and a sign-in. Then it asks `Trust this folder?`. To start without a sign-in, press `s` at the sign-in step.
4. On the home screen, select `New Session` and press Enter.
5. Type what you want in plain words and press Enter. `/` lists the commands.

To stop the agent, press `esc`. To close Mercury, press `ctrl+c` two times.

For one question without a screen, type `mercury run "your question"`.

## Which page to read

| You want to | Page |
| --- | --- |
| install, update or remove Mercury, or move from 1.1 | [Install](INSTALL.md) |
| go back to a chat, run more than one, close or delete one | [Sessions](SESSIONS.md) |
| use the chat screen and its keys, or undo a change | [The chat](CHAT.md) |
| sign in, use an API key or see your usage | [Providers and sign-in](PROVIDERS.md) |
| select a model or its effort, add an endpoint or search the web | [Models](MODELS.md) |
| decide what the agent can do without a question | [Trust and permissions](TRUST.md) |
| edit a setting | [Settings](SETTINGS.md) |
| let more than one agent work | [The crew](CREW.md) |
| let a second model give advice | [Advisor](ADVISOR.md) |
| add an MCP server | [MCP servers](KIT.md) |
| install or make an extension, or write a skill | [Extensions and skills](EXTENSIONS.md) |
| run your own command at an event | [Hooks](HOOKS.md) |
| let Mercury keep facts of a project | [Memory](MNEME.md) |
| start work at a time or again and again | [Schedules](SATURN.md) |
| use Mercury in a script, in CI or in an editor | [Automation](AUTOMATION.md) |
| let a different agent use Mercury | [Mercury as an MCP server](MCP-SERVER.md) |
| run a model on your computer | [Local models](LOCAL-SETUP.md) |
| run a model on a GPU in a data centre, or connect a model server | [Model hosts](LLM-HOST.md) |
| run CI or an agent on a different machine | [Cloud runners](CLOUD-RUNNERS.md) |
| edit a file on a different machine | [Files on another machine](REMOTE-FILES.md) |
| let it use your screen or a browser | [Computer use](COMPUTER-USE.md), [Browser](BROWSER.md) |
| use your phone | [Phone](PHONE.md) |
| use your voice, not the keyboard | [Voice](VOICE.md) |
| make images or video | [Images and video](MEDIA.md) |
| read or make a PDF, a Word file or a spreadsheet | [Documents](DOCUMENTS.md) |
| see a report or a design as a page | [Samples](SAMPLES.md) |
| debug a program or run its tests | [Debugger and tests](DEBUGGER.md) |
| rename or find code in the full project | [Code intelligence](LANGUAGE-SERVICE.md) |
| set the colours, the sound or the motion | [Your terminal](TERMINAL-PROFILE.md) |
| see which shell runs the commands | [The shell](TERMINAL-RUNTIME.md) |
| find why something does not work | [Health](HEALTH-CERTIFICATE.md) |

Mercury also writes five lists itself. They are not in the repository: `COMMANDS.md`, `COMMAND-LINE.md`, `KEYS.md`, `PROVIDER-LIST.md` and `SETTINGS-REFERENCE.md`. In a chat, `/` shows the commands and `/keys` shows the keys. In a terminal, `mercury --help` shows the options.

You can also ask Mercury. Type your question in a chat, for example `how do I use my own model server?`. It answers from these pages.

## Report a problem

First run `mercury health`. It names each fault of the installation and how to repair it.

If `mercury health` finds nothing, type `/bug` in a chat. Mercury asks what you did and writes the report. It shows you the text before it sends it. [Health](HEALTH-CERTIFICATE.md#report-a-defect) tells the steps.

You can also open an issue at https://github.com/Whq02/MercuryCLI. Write what you did, what you saw and what you expected. Add the output of `mercury --version`, your system and your terminal. Remove private data from the text before you send it.

## Licence

Mercury is open source. Its licence is the Apache License 2.0.

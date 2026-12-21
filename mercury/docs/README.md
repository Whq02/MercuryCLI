# Mercury

<!-- answers: what Mercury is, how to start with it, which page tells about which subject, how to report a problem, and its licence. -->

Mercury is an agent that works in your terminal. You tell it what you want. It reads and edits the files of your project, runs commands, and shows you what it did. You select the provider and the model. You decide what it can do on its own.

Mercury runs on macOS, Linux and Windows. This is version 2.0.

## Start

1. Install Mercury with the one line in [Install](docs/INSTALL.md).
2. Open a terminal in your project folder and type `mercury`.
3. The first start asks for a theme and a sign-in. Then it asks `Trust this folder?`. To start without a sign-in, press `s` at the sign-in step.
4. On the home screen, select `New Session` and press Enter.
5. Type what you want in plain words and press Enter. `/` lists the commands.

To stop the agent, press `esc`. To close Mercury, press `ctrl+c` two times.

For one question without a screen, type `mercury run "your question"`.

## Which page to read

| You want to | Page |
| --- | --- |
| install, update or remove Mercury, or move from 1.1 | [Install](docs/INSTALL.md) |
| go back to a chat, run more than one, close or delete one | [Sessions](docs/SESSIONS.md) |
| use the chat screen and its keys, or undo a change | [The chat](docs/CHAT.md) |
| sign in, use an API key or see your usage | [Providers and sign-in](docs/PROVIDERS.md) |
| select a model or its effort, add an endpoint or search the web | [Models](docs/MODELS.md) |
| decide what the agent can do without a question | [Trust and permissions](docs/TRUST.md) |
| edit a setting | [Settings](docs/SETTINGS.md), [every setting](docs/SETTINGS-REFERENCE.md) |
| let more than one agent work | [The crew](docs/CREW.md) |
| let a second model give advice | [Advisor](docs/ADVISOR.md) |
| add MCP servers or skills | [MCP servers, extensions and skills](docs/KIT.md) |
| make or install an extension | [Extensions](docs/EXTENSIONS.md) |
| run your own command at an event | [Hooks](docs/HOOKS.md) |
| let Mercury keep facts of a project | [Memory](docs/MNEME.md) |
| start work at a time or again and again | [Schedules](docs/SATURN.md) |
| use Mercury in a script, in CI or in an editor | [Automation](docs/AUTOMATION.md) |
| let a different agent use Mercury | [Mercury as an MCP server](docs/MCP-SERVER.md) |
| run a model on your computer | [Local models](docs/LOCAL-SETUP.md) |
| run a model on a GPU in a data centre, or connect a model server | [Model hosts](docs/LLM-HOST.md) |
| run CI or an agent on a different machine | [Cloud runners](docs/CLOUD-RUNNERS.md) |
| edit a file on a different machine | [Files on another machine](docs/REMOTE-FILES.md) |
| let it use your screen or a browser | [Computer use](docs/COMPUTER-USE.md), [Browser](docs/BROWSER.md) |
| use your phone | [Phone](docs/PHONE.md) |
| use your voice, not the keyboard | [Voice](docs/VOICE.md) |
| make images or video | [Images and video](docs/MEDIA.md) |
| read or make a PDF, a Word file or a spreadsheet | [Documents](docs/DOCUMENTS.md) |
| see a report or a design as a page | [Samples](docs/SAMPLES.md) |
| debug a program or run its tests | [Debugger and tests](docs/DEBUGGER.md) |
| rename or find code in the full project | [Code intelligence](docs/LANGUAGE-SERVICE.md) |
| change the colours, the sound or the motion | [Your terminal](docs/TERMINAL-PROFILE.md) |
| know which shell runs the commands | [The shell](docs/TERMINAL-RUNTIME.md) |
| find why something does not work | [Health](docs/HEALTH-CERTIFICATE.md) |

Mercury writes three lists itself: [slash commands](docs/COMMANDS.md), [the command line](docs/COMMAND-LINE.md) and [keys](docs/KEYS.md).

You can also ask Mercury. Type your question in a chat, for example `how do I use my own model server?`. It answers from these pages.

## Report a problem

First run `mercury health`. It names each fault of the installation and how to repair it.

If `mercury health` finds nothing, open an issue at https://github.com/Whq02/MercuryCLI. Write what you did, what you saw and what you expected. Add the output of `mercury --version`, your system and your terminal. Remove private data from the text before you send it.

## Licence

Mercury is open source. Its licence is the Apache License 2.0.

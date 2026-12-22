# Code intelligence: definitions, renames and errors after an edit

<!-- answers: how Mercury finds definitions and references, renames a symbol in the full project, sees type errors after an edit, how to install a language server, and how it edits many files at one time without damage. -->

Mercury reads code with language servers, as an editor does. The agent can go to the definition of a name and list all its uses. It can rename the name in the full project, or move a file with its imports. After each edit, it sees the type errors.

You do not start this yourself. You can ask for it: `Rename loadUser to readUser in the full project`.

## Which languages work immediately

TypeScript, JavaScript and Python need nothing. For C and C++, Mercury uses `clangd` if you installed it.

## Add a language server

1. Run `mercury lsp list`. It shows each language server. If one is absent, it shows how to install it.
2. Run `mercury lsp install gopls`, for example. Mercury shows the command and asks you before it runs it.
3. Start a new chat.

Mercury never installs a language server without your answer. A server that an [extension](EXTENSIONS.md) adds also works.

`mercury health` shows the state in the row `IDE-hands (LspRead)`.

## Edits in many files

The agent can change many files in one step. Mercury examines all changes first. If one of them is not possible, it writes none of them.

- Before an edit, the agent must read the part of the file that it changes. If you or a different program changed the file after that, Mercury refuses the edit, and the agent reads the file again. Your change stays.
- After an edit, the agent sees new errors of the language server and can repair them immediately.
- `/diff` shows all changes. `/rewind` puts the files back. See [Undo what the agent did](CHAT.md#undo-what-the-agent-did).

## Search and replace by the form of the code

For a change that a text search cannot do, the agent can search for a form of code. For example: `Replace each console.log(x) with logger.debug(x), but not in the tests`. This works on the structure of the code, so it does not change text or comments. It works for the usual languages, for example Python, TypeScript, Go, Rust, C++, C#, PHP and Ruby.

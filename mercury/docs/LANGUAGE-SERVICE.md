# Code intelligence: definitions, renames and errors after an edit

<!-- answers: how Mercury finds definitions and references, renames a symbol in the full project, sees type errors after an edit, how to install a language server, and how it edits many files at one time without damage. -->

Mercury reads code with language servers, as an editor does. The agent can go to the definition of a name and list all its uses. It can rename the name in the full project, or move a file with its imports. After each edit, it sees the type errors.

You do not start this yourself. You can ask for it: `Rename loadUser to readUser in the full project`.

## Which languages work immediately

TypeScript, JavaScript and Python need nothing. For C and C++, Mercury uses `clangd` if you installed it.

## Add a language server

1. Run `mercury lsp list`. It shows each language server. If one is absent, it shows how to install it.
2. Run `mercury lsp install gopls`, for example. Mercury shows the command and asks you before it runs it. Then each chat uses the server at the next file of its language.

Mercury never installs a language server without your answer. A server that an [extension](EXTENSIONS.md) adds also works.

Most servers need the project file of the language. Examples are `go.mod` for Go and `Cargo.toml` for Rust. Mercury tries to find it in the folder of each file and in the folders above that. As a result, a project below the folder where you started Mercury also has its servers. The servers for Ruby and PHP start in all folders.

`mercury health` shows the state in the row `IDE-hands (LspRead)`.

## Memory and time limits of the helper programs

Mercury starts helper programs, for example the language servers. Each of these programs has a maximum memory and a maximum time without work. A program that goes above one of them ends. It starts again at the next request, and you do nothing. The language servers, the TypeScript compiler and the browser can use more memory than their maximum. They end only when they have no work and less than one in eight bytes of memory is available on your computer.

A helper program starts when the agent needs it. The servers for TypeScript, JavaScript, Python, HTML, CSS and JSON start when the agent starts to write a file or asks about one. A server that you installed also starts when the agent reads a file, because it must read the project first. Chats that work in the same folder also use the same language servers.

| Program | Memory | Time without work |
| --- | --- | --- |
| A language server | 2 GB | 10 minutes |
| A language server that reads the full project first, for example for Rust, Go or Java | 4 GB | 30 minutes |
| The browser | 4 GB | 5 minutes, but not for a page that you tell Mercury to keep open |
| The TypeScript compiler | 1 GB | 2 minutes |
| The program that uses your screen | 256 MB | 2 minutes |
| The speech model | 2 GB | 5 minutes |

A server that you add with `MERCURY_LSP_SERVERS` or with an extension can have its own limits: `memoryBudgetMb` and `idleTimeoutMs`. Mercury uses the TypeScript compiler when it moves a file with its imports, and when it searches JavaScript or TypeScript code by its form.

When crewmates work in many copies of one project, the TypeScript server keeps all of them in memory. If it has more than four copies, and one of them had no request for 2 minutes, the server ends.

`/lsp status` shows the memory of each server, its limit, and why a server ended.

## Edits in many files

The agent can change many files in one step. Mercury examines all changes first. If one of them is not possible, it writes none of them.

- Before it changes a file, the agent must read the part that it changes. This is not necessary when a language server renames or moves a symbol, because the server finds all its uses. If you or a different program changed the file after that, Mercury refuses the agent's change, and the agent reads the file again. Your change stays.
- After a change, the agent sees new errors of the language server and can repair them immediately. If the server still starts, the agent continues and gets the errors with its next step.
- `/diff` shows all changes. `/rewind` puts the files back. See [Undo what the agent did](CHAT.md#undo-what-the-agent-did).

## Search and replace by the form of the code

For a change that a text search cannot do, the agent can search for a form of code. For example: `Replace each console.log(x) with logger.debug(x), but not in the tests`. This works on the structure of the code, so it does not change text or comments. It works for the usual languages, for example Python, TypeScript, Go, Rust, C++, C#, PHP and Ruby.

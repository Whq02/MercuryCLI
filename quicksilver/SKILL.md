---
name: quicksilver
description: Write, build and repair Quicksilver programs, the language for AI agents. Use when a task names Quicksilver, a .qk file, quick or quickls, a build refusal or a Fault.
---

# Quicksilver

`quick` compiles a tree of `.qk` files as one program.

## Write a function

Put the condition of every `if`, `else if` and `while` in parentheses. Use braces for the body.

```
function marks(s: string): int[] {
  let out: int[] = []
  let i = 0
  while (i < s.length) {
    if (s[i] == "!") { out.push(i) }
    i += 1
  }
  return out
}
```

- `s.length` counts bytes. `s[i]` is a one-byte **string**, not an `int`. For the number use `s.charCodeAt(i)`. `s.slice(a, b)` excludes byte `b`.
- Use `for (const x of xs) { ... }` or `for (let i = 0; i < xs.length; i += 1) { ... }`. Prefer loops to recursion. The default build must know the maximum call depth.

## References

Run `./build` (`build.cmd` on Windows) in the repository for these references:

- [LANGUAGE.md](references/LANGUAGE.md): syntax, types, built-in operations, vows and refusals.
- [LIBRARY.md](references/LIBRARY.md): door operations, `library/` and `secure/`. Look here before you write a new function.
- [MEMORY.md](references/MEMORY.md): how a program holds memory and how the limit stops it.

## Build and run a program

1. Write one `main`. Its `int` result is the exit code, or 0 for no result.
2. Build with `quick OUTPUT FILE.qk ...`. To check without writing a file, use `quick --check FILE.qk ...`.
3. Run `OUTPUT`.

`./build` makes `.mercury/quick`, `.mercury/bin/quicksilver` and `.mercury/bin/quickls`.

## Correct a refusal

Read each `FILE:LINE:COLUMN: what to write`, such as `load.qk:3:16: add uses files to load`. Make the corrections and build again. Do not work around a refusal. If the compiler is wrong, report the smallest program that shows it.

## Rules

- Do not write comments or `import`. Each file needs a unique base name. It is the namespace: `scan` in `lexer.qk` is `lexer.scan` in another file.
- Start each statement with a keyword or name. In a function or a braced arrow, write `return value`, not a bare expression. `none`, `fail` and `null` are reserved.
- Read each local and parameter. Start an unused parameter name with `_`.
- After `uses`, name each door that the function or its callees use: `files`, `screen`, `shell`, `network`, `clock`, `random`, `secrets`, `memory`, `jobs` or `models`.
- After `fails`, name each failure that can leave the function. A failure that a door gives continues without a name after `fails`.
- Do not write a statement after `return`, `fail`, `break` or `continue` in the same block.
- Use records, not classes. Write the type on a local when its value does not show the type.

## Values

- Bind with `const` or `let`. Use `let` for a value you change. A change to one copy of a value does not change another. An arrow shares the variables it captures.
- A function changes a caller's argument only through a `mut` parameter, as in `function bump(mut c: Counter)`.
- An `int` has 64 bits and wraps. A number with a point is a `float`, which is IEEE 754 binary64.
- `let counts: Map<string, int> = new Map()` makes a map. Write with `counts.set(k, n)`. Read with `counts.get(k) ?? 0`.
- Parse JSON with `json.parse<T>(text)` for a known type `T`. Write it with `json.stringify(value)`.
- To port a JavaScript limit in UTF-16 units, use `utf8.count(s)` and `utf8.slice(s, from, to)`.
- A union is a set of records with a label field, as in `kind: "call"`. Test the label before reading a field that only some arms have.
- Test a `T | null` against `null` before using it as a `T`. Use `x?.field` and `a ?? b` for a value that can be absent.
- Guard an index or give a default with `xs[i] ?? d`.

## Vows

```
function at(xs: int[], i: int): int
  requires i >= 0 && i < xs.length
  ensures result == xs[i]
{
  return xs[i]
}
```

- Put each `requires` and `ensures` on its own line after `uses` and `fails`. Start the body on the next line. `result` is the return value.
- Keep vows pure: no doors, `spawn` or `await`.
- Use `requires` for an index or field the caller supplies. It narrows the body: under `requires p.kind == "call"` you can read `p.name`.
- A known violation such as `at(xs, -1)` stops the build. Otherwise the program checks the vow. A broken `requires` is a Fault at the call, a broken `ensures` at the function.
- Call a function with vows by name. To give it as a value, put the call in an arrow: `(x) => f(x)`.

## Failures and Faults

- Declare `type Missing = { path: string }`. Give it with `fail Missing { path }`.
- Catch it with `try { ... } catch (e: Missing) { ... }`.
- `files.read(path)` gives a string. `files.write(path, text)` replaces a file. Both need `uses files`.
- To change a file based on its contents, do not read then write. Use `files.update(path, text => (text ?? "") + suffix)`. The arrow uses no door and can run again. It gets `null` for a missing file. Return `null` to leave it unchanged.
- `const text = files.read(path) catch (e: files.NotFound) { "" }` gives a default only for a missing file. A denial still reaches the caller.

A Fault stops the job. Examples: a bad index, an absent map key, a field of `null`, division by zero or a broken vow.

- Other jobs continue. At `await`, use `catch (e: Fault)`. `e.what` tells the cause and `e.at` gives the file and line.
- In `main`, a Fault gives exit 70 and a message on standard error.

## Jobs

- `const job = spawn f(x)` starts a job. `const value = await job` takes its result. Start independent jobs before you wait. `await` on a list of jobs gives results in order.
- To record jobs, write `spawn f(x) record path` or give the program `--record PATH` as its first two arguments.
- `arena f(x)` calls `f` in memory of its own and keeps only the result.

## Before you stop

Build and run the program. Compare its output with what the task asks for.

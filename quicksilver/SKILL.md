---
name: quicksilver
description: Write, build and repair Quicksilver programs, the language for AI agents. Use when a task names Quicksilver, a .qk file, quick or quickls, a build refusal or a Fault.
---

# Quicksilver

Agents write Quicksilver. The compiler reads it. A tree of `.qk` files is one program. The compiler is `quick`.

## References

Read a reference when the task needs it. Do not guess a rule that a reference gives.

To get the references, run `./build` (`build.cmd` on Windows) one time in the Quicksilver repository. The build writes them into `references/`.

- [references/LANGUAGE.md](references/LANGUAGE.md) is the language: the syntax, the types, the statements, the built-in operations, the doors, the vows and the refusals.
- [references/LIBRARY.md](references/LIBRARY.md) gives the operations of each door and the files in `library/` and `secure/`. Read it before you write a new function. The library can have that function.
- [references/MEMORY.md](references/MEMORY.md) tells how a program holds memory and how the memory limit stops a program.

## Build and run a program

1. Put one function with the name `main` in the program.
2. Build the program with `quick OUTPUT FILE.qk ...`.
3. Run `OUTPUT`.

- To check a tree and write no file, use `quick --check FILE.qk ...`.
- In the Quicksilver repository, run `./build` (`build.cmd` on Windows). It builds `.mercury/bin/quicksilver` and `.mercury/bin/quickls`.
- An `int` result of `main` is the exit code. A `main` with no result exits with 0.

## Do what a refusal tells

The build refuses a program that is not correct. Each refusal is one line: `FILE:LINE:COLUMN: what to write`.

1. Read all the refusals.
2. Do what each line tells.
3. Build again.

```
load.qk:3:16: add uses files to load
load.qk:2:9: remove unused local unused
part.qk:4:12: test p.kind == "call" before p.name: only that arm of part.Part has the field name
```

Do not avoid a refusal with a different construct. If the compiler is wrong, write the smallest program that shows the problem. Report that program.

## Rules

The build refuses each break of these rules.

- Do not write comments. Quicksilver has no syntax for a comment.
- Do not write `import`. The base name of a file is its namespace: `scan` in `lexer.qk` is `lexer.scan` in a different file.
- Give each file a base name that no other file in the tree has.
- Read each local and each parameter. Start the name of a parameter that you do not read with `_`.
- After `uses`, name each door that the function or its callees use: `files`, `screen`, `shell`, `network`, `clock`, `random`, `secrets`, `memory`, `jobs` or `models`.
- After `fails`, name each failure that can leave the function. A failure that a door gives continues without a name after `fails`.
- Do not write a statement after `return`, `fail`, `break` or `continue` in the same block.
- Do not write a class or a cast.

## Values

- A value is plain data. When you bind, pass, store or return a value, the receiver gets its own copy. A change to one copy does not change a different copy.
- A function changes a value of its caller only through a `mut` parameter, as in `function bump(mut c: Counter)`.
- An `int` has 64 bits and wraps. A number with a point is a `float`, which is IEEE 754 binary64.
- A `string` is bytes. `s.length` counts bytes, and `s[i]` is one byte.
- JavaScript counts UTF-16 units. When you port a JavaScript limit on characters, count with `utf8.count(s)`. Cut with `utf8.slice(s, from, to)`.
- A union is a set of records with one label field, as `kind: "call"`. Test the label before you read a field that only some arms have.
- A `T | null` value is a `T` only after a test against `null`. Use `x?.field` and `a ?? b` for a value that can be absent.
- An index outside a list or a string stops the program. Use `xs[i] ?? d` when `i` can be outside the list.

## Vows

A function can state what must be true when it starts and what is true when it returns.

```
function at(xs: int[], i: int): int
  requires i >= 0 && i < xs.length
  ensures result == xs[i]
{
  return xs[i]
}
```

- Put each `requires` and each `ensures` on a line of its own, after `uses` and `fails`. Put the `{` of the body on the next line.
- In an `ensures`, `result` is the value that the function gives.
- Keep a vow pure. A vow does not use a door, does not call a function that has `uses`, and does not spawn or await.
- Write a `requires` on a function that reads an index or a field that its caller gives.
- A `requires` narrows the body. Under `requires p.kind == "call"`, the body can read `p.name`.
- When the build can decide that a call breaks a `requires`, it refuses the call. It refuses `at(xs, -1)`.
- The program checks each other vow when it runs. A broken `requires` is a Fault at the line of the caller. A broken `ensures` is a Fault at the line of the function.
- Call a function with vows by its name. To give that function as a value, put the call in an arrow: `(x) => f(x)`.

## Failures and Faults

A failure is a record that a function gives in place of its result.

- Declare a failure as a type: `type NotFound = { path: string }`.
- Give the failure with `fail NotFound { path }`.
- Catch the failure with `try { ... } catch (e: NotFound) { ... }`.
- Give a value in place of a failure with `const text = files.read(path) catch { "" }`.

A Fault is a stop when the program runs. These are Faults: an index outside a list, a key that a map does not have, a field of `null`, a division by zero and a broken vow.

- In a program that spawns, a Fault stops only its job. The other jobs continue.
- `await` gives the Fault to the code that waits. Catch it with `catch (e: Fault)`. `e.what` tells the cause, and `e.at` tells the file and the line.
- In `main`, a Fault stops the program with exit 70 and one line on standard error:

```
at(xs, i) requires i >= 0 && i < xs.length at unseen.qk:9
```

## Jobs

- `spawn f(x)` starts a job. `await job` gives the result of the job.
- A program keeps a record of its jobs only when asked: write `spawn f(x) record path`, or give `--record PATH` as the first two arguments of the program. Without either, its jobs keep no record.
- `arena f(x)` calls `f` in memory of its own and keeps only the result.

## Before you stop

1. Build the program.
2. Run the program.
3. Compare the real output with the output that the task wants.

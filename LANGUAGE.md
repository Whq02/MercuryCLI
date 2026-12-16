# Quicksilver

Agents write it. The compiler reads it. A tree of `.qk` files is one program.

## Core

Core is the whole language until the compiler builds itself. The compiler is written in Core.

```
type Token = { kind: string, text: string, at: int }

type Expr =
  | { kind: "num", value: int }
  | { kind: "neg", inner: Expr }
  | { kind: "add", left: Expr, right: Expr }

const LIMIT = 4096

function digit(c: string): bool {
  return c >= "0" && c <= "9"
}

function scan(src: string): Token[] {
  let out: Token[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (digit(c)) {
      const start = i
      while (i < src.length && digit(src[i])) {
        i += 1
      }
      out.push({ kind: "num", text: src.slice(start, i), at: start })
    } else if (c == "+" || c == "-") {
      out.push({ kind: c, text: c, at: i })
      i += 1
    } else {
      i += 1
    }
  }
  return out
}

function value(e: Expr): int {
  switch (e.kind) {
    case "num":
      return e.value
    case "neg":
      return 0 - value(e.inner)
    case "add":
      return value(e.left) + value(e.right)
  }
  return 0
}

function count(mut seen: Map<string, int>, word: string) {
  const had = seen.get(word)
  if (had == none) {
    seen.set(word, 1)
  } else {
    seen.set(word, had + 1)
  }
}

function main(args: string[]): int needs files, screen {
  const src = files.read(args[0])
  if (src == none) {
    screen.error(`cannot read ${args[0]}`)
    return 1
  }
  for (const t of scan(src)) {
    screen.print(`${t.at} ${t.kind} ${t.text}`)
  }
  return 0
}
```

### Files

- A file's base name is its namespace. `scan` inside `lexer.qk` is `scan` there and `lexer.scan` everywhere else.
- Base names are unique in a tree. A local never takes a file's name.
- Top level holds `type`, `function` and `const` only. A top-level `const` is a literal.
- The program starts at `main.main(args)`. Its result is the exit code.
- There is no import, no export, and no way to name code outside the tree.

### Values

- `int` is 64-bit and wraps. `bool`. `string` is bytes that never change. `none`.
- `T[]` is a list. `Map<K, V>` has `string` or `int` keys and keeps insertion order.
- A record has the fields its `type` names. A union is records told apart by `kind`.
- `T | none` is a value that may be absent.
- Every value is plain data. Binding, passing, storing or returning one never lets a later change show through anywhere else.
- `const` never changes. `let` changes: `xs.push(x)`, `p.at = 3`, `xs[i].text = "a"`, `i += 1`.
- A function changes its caller's value only through a `mut` parameter. The argument is a `let` name or a `mut` parameter.
- A record type is written only in a `type`. Signatures and locals use names.

### Statements

`const` `let` `=` `+=` `-=` `*=` `if` `else` `while` `for (const x of xs)` `for (let i = 0; i < n; i += 1)` `switch` `break` `continue` `return`, and a call.

- Conditions take parentheses. Bodies take braces.
- A `case` ends at the next `case`. Empty cases share the body below them. `default` is allowed.
- A statement starts with a keyword or a name. A line that starts with anything else continues the line above. A line that ends in an operator, `,`, `(`, `[`, `{`, `=`, `.`, `?` or `:` continues below.
- Read and then dropped by the compiler: `;` at a statement's end, `===` for `==`, `!==` for `!=`, `i++` for `i += 1`, `'text'` for `"text"`.

### Expressions

- `+ - * / %` on `int`. `/` drops the remainder. `& | ^ << >>`. `+` joins strings.
- `== != < <= > >=` on `int` and `string`. `==` and `!=` also on `bool` and `none`.
- `&& || !`, `c ? a : b`, calls, `x.field`, `xs[i]`.
- Literals: `12`, `0xff`, `1_000`, `"text"`, `` `text ${expr}` ``, `true`, `false`, `none`, `[a, b]`, `{ field: value }`, `new Map()`.
- Escapes: `\n \t \r \0 \\ \" \' \` \$ \xHH`.

### Built in

- string: `.length` `s[i]` (one byte, as a string) `.slice(a, b)` `.charCodeAt(i)` `.startsWith(p)` `.indexOf(p)` (`-1` when absent) `String(n)` `String.fromCharCode(n)` `parseInt(s)` (`int | none`)
- list: `.length` `xs[i]` `.push(x)` `.pop()` (`T | none`) `.slice(a, b)` `.join(sep)`
- map: `new Map()` `.get(k)` (`V | none`) `.set(k, v)` `.has(k)` `.delete(k)` `.size` `.keys()`
- Anything else is written in Quicksilver.

### Doors

A function reaches the machine only through a door, and names each door it or its callees use after `needs`.

- `files.read(path)` gives `string | none`. `files.write(path, bytes)` takes `int[]`. `files.writeProgram(path, bytes)` writes a runnable file.
- `screen.print(text)` writes a line to standard output. `screen.error(text)` writes a line to standard error.

### It stops

Index out of range, a field of `none`, division by zero: the program prints why to standard error and exits 70.

## Refused

- Comments. There is no syntax for one.
- A function, type, field, parameter, local or constant nothing uses.
- A door not named in `needs`.
- A name from outside the tree.
- Arrow functions, classes, `null`, `undefined`, `any`, casts, exceptions, globals that change.

## Held for after the compiler builds itself

`fails` `fail` `try` `job` `spawn` `await` `with` are reserved.

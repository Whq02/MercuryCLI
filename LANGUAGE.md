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
  if (had == null) {
    seen.set(word, 1)
  } else {
    seen.set(word, had + 1)
  }
}

function main(args: string[]): int uses files, screen {
  const src = files.read(args[0])
  if (src == null) {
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
- Top level holds `type`, `function` and `const` only. A top-level `const` is a literal, or a list, record or map made only of literals.
- The program starts at its one function named `main`, in any file. `main` takes nothing, `args: string[]`, or parameters filled from the arguments in order: a `string` as written, an `int` read with its sign, a label type one of its labels, and a last `string[]` the rest. A wrong count or bad value prints one usage line naming the parameters on standard error and exits with code 2. Its `int` result is the exit code. A result of `void` or no result means exit 0. Nothing calls `main`. An escaping failure prints its name and fields on one line of standard error and exits with code 1.
- There is no import, no export, and no way to name code outside the tree.

### Values

- `int` is 64-bit and wraps. `bool`. `string` is bytes that never change. `null`.
- `T[]` is a list. `Map<K, V>` has `string` or `int` keys and keeps insertion order.
- A record has the fields its `type` names. A union is records told apart by one field holding a quoted label, such as `kind: "num"` or `role: "user"`: the first such field of its first arm.
- `T | null` is a value that may be absent.
- A local of type `T | null` reads as `T` where it cannot be `null`: under a check against `null`, after an `if` whose `null` side ends in `return`, `break`, `continue` or `fail`, and once it is given a value that is never `null`.
- Every value is plain data. Binding, passing, storing or returning one never lets a later change show through anywhere else.
- `let` changes: `xs.push(x)`, `p.at = 3`, `xs[i].text = "a"`, `i += 1`. A local `const` that its function changes is read as `let`; a top-level `const` never changes.
- A function changes its caller's value only through a `mut` parameter. The argument is a `let` name or a `mut` parameter.
- A record type is written only in a `type`. Signatures and locals use names.

### Statements

`const` `let` `=` `+=` `-=` `*=` `/=` `%=` `if` `else` `while` `for (const x of xs)` `for (let i = 0; i < n; i += 1)` `switch` `break` `continue` `return`, and a call.

- Conditions take parentheses. Bodies take braces. An `if`, `else`, `while` or `for` body may instead be one statement on the same line.
- A `case` ends at the next `case`, and its body may be one block: `case "red": { … }`. Empty cases share the body below them. `default` is allowed.
- A statement starts with a keyword or a name. A line that starts with anything else continues the line above. A line that ends in an operator, `,`, `(`, `[`, `{`, `=`, `.`, `?` or `:` continues below.
- Read and then dropped by the compiler: `;` at a statement's end, `===` for `==`, `!==` for `!=`, `i++` for `i += 1`, `i--` for `i -= 1`, `fn` for `function`, `number` or `duration` for `int`, `boolean` for `bool`, `: void` for no result, `'text'` for `"text"`, `needs` for `uses`, `none` for `null`, `,` for `|` between failures.

### Expressions

- `+ - * / %` on `int`. `/` drops the remainder. `& | ^ << >>`. `+` joins strings.
- `== != < <= > >=` on `int` and `string`. `==` and `!=` also on `bool` and `null`.
- `&& || !`, `c ? a : b`, calls, `x.field`, `xs[i]`.
- Literals: `12`, `0xff`, `1_000`, `"text"`, `` `text ${expr}` ``, `true`, `false`, `null`, `[a, b]`, `{ field: value }`, `new Map()`.
- Escapes: `\n \t \r \0 \\ \" \' \` \$ \xHH`.

### Built in

- string: `.length` `s[i]` (one byte, as a string) `.slice(a, b)` `.charCodeAt(i)` `.startsWith(p)` `.indexOf(p)` (`-1` when absent) `String(n)` `String.fromCharCode(n)` `String.fromCharCode(...bytes)` `parseInt(s)` (`int | null`)
- list: `.length` `xs[i]` `.push(x)` `.pop()` (`T | null`) `.slice(a, b)` `.join(sep)`
- map: `new Map()` `.get(k)` (`V | null`) `.set(k, v)` `.has(k)` `.delete(k)` `.size` `.keys()`
- Anything else is written in Quicksilver.

### Doors

A function reaches the machine only through a door, and names each door it or its callees use after `uses`.

- `files.read(path)` gives `string | null`. `files.write(path, text)` writes a string. `files.writeProgram(path, bytes)` takes `int[]` and writes a runnable file.
- `screen.print(x)` writes a line to standard output and `screen.error(x)` one to standard error. `x` is a string, an int or a bool, written as `${x}` writes it.

### It stops

Index out of range, a field or method of `null`, division by zero: the program prints why to standard error and exits 70.

## Refused

- Comments. There is no syntax for one.
- A function, type, field, parameter, local or constant nothing uses.
- A door not named in `uses`. A failure not named in `fails`.
- A name from outside the tree.
- Classes, `undefined`, `any`, casts, globals that change.

## After the compiler builds itself

Forty models each wrote twelve programs before this page existed. The language takes the spellings they reached for.

```
type NotFound = { path: string }

function load(path: string): string uses files fails NotFound | Denied {
  const text = files.read(path)
  if (text.length == 0) {
    fail NotFound { path }
  }
  return text
}

function both(first: string, second: string): string[] uses shell fails Failed {
  const a = spawn run(first)
  const b = spawn run(second)
  return [await a, await b]
}

function patient(url: string): string uses network, clock fails Unreachable {
  for (const wait of [1000, 2000, 4000]) {
    try {
      return fetch(url)
    } catch (e: Unreachable) {
      clock.sleep(wait)
    }
  }
  return fetch(url)
}
```

- Labels: `type Color = "red" | "green"`, or in place, as in `op: "+" | "-"`. Every quoted value of `Color` is a label. A switch whose cases cover every label of its subject, or of the union whose quoted label it reads, or both bools needs no default; a literal case comes once and never outside them. Labels fit any label type holding them all. Where `c == "+" || c == "-"` holds, a string `c` is `"+" | "-"`.
- `match (x) { "a" | "b" => 1, _ => 2 }` takes the first arm equal to `x`, an `int`, `bool` or string, as a value or as a statement. Arms end at `,` or a line end. They cover every label of `x`, or of the union whose quoted label `x` reads, or both bools, or end with `_`, and `_` must be reachable. A value arm is a value, `fail` or `return`; a statement arm is a statement or a block, and its `break` and `continue` reach the loop around the match. A record `x` takes patterns such as `{ kind: "tool", callId }`: a field given a literal must equal it, and a field alone or given a name binds that name in an arm with no `|`. A pattern takes the arms of `x`'s union that have its fields and labels, and covers them when it tests only labels.
- Time: a decimal integer followed immediately by `ms`, `s`, `m` or `h` is a duration in milliseconds. `30s` is `30000`.
- Strings: `text.slice(start)`, `text.indexOf(part, start)`, `text.includes(part, start)`, `text.startsWith(part, start)`, `text.endsWith(part)`, `text.toLowerCase()` (ASCII), `text.trim()` and `text.trimEnd()` (ASCII whitespace, bytes 9 to 13 and 32), `text.split(separator)`. A `for of` over a string takes one byte as a string at a time. `\uXXXX` accepts one scalar or a paired surrogate.
- Iterators: `for (const x of v)` also takes a value whose type's file declares `function next(mut it: T): X | null`. Each pass calls `next` on a copy of `v`, and `null` ends the loop. A loop left early by `break`, `return` or a failure first calls the file's `function stop(mut it: T)` when it declares one, with no result and no fails. A `next` or `stop` of any other shape is an ordinary function. The loop needs the doors of `next` and `stop` and passes on the failures of `next`.
- Copies: `[...items, item]` spreads a list. `{...p, x: 1}` copies a record and updates fields.
- An inline record such as `{ path: string, line?: int }` names a shape by its fields. `line?: int` means `line: int | null`; an omitted optional field is null.
- Pairs: `[A, B]` is a type, and `[x, y]` builds one where a pair is expected. `p[0]` and `p[1]` read it. `const [a, b] = v` binds `v[0]` and `v[1]`, and `const [a, b] = [x, y]` binds `x` and `y`. `await [a, b]` is `[await a, await b]`, in that order.
- A union may include values such as `null | bool | int | string | Value[] | Map<string, Value>`. A non-null value carries its kind: `bool`, `int`, `string`, `list`, `map` or its type's name. Where an `if`, `&&`, `||`, `? :` or `case` proves `v.kind == "int"` for a local `v`, `v` is that `int`, and likewise for each kind; `v.kind` still reads the kind. `Record<K, V>`, `{ [k: K]: V }` and `{ [k in K]: V }` spell `Map<K, V>`.
- Maps: where a `Map<string, V>` is expected, `{ red: 31, "x-api-key": key }` builds one in the order written and `{}` is empty. A label type can key a map, as in `Record<Color, int>`, and then every key is one of its labels and a literal in braces holds all of them. `m[k]` gives `V` and stops the program with `missing key`, exit 70, when `k` is absent. `m[k] = v` adds or replaces `k`; `m[k] += v` needs it present. `m.get(k)` gives `V | null`. `k in m` asks `m.has(k)`; with labels as keys, `k` may be any string.
- `json.parse(text)` returns a `json.Value` or fails with `BadJson { at: int }` at the offending byte, such as a `[` or `{` nested 257 deep. A number whose exact value is an `int` is `number`; any other number is `decimal`, whose `literal` keeps it as written. `json.stringify(value)` writes compact JSON, writes a `decimal`'s `literal` unchanged, and replaces each maximal ill-formed UTF-8 subpart in strings and keys with U+FFFD. Duplicate keys are refused.
- `math.max(a, b)` returns the larger integer. Module lookup uses the exact name first, then its lowercase form, so `Math.max` and `JSON.parse` work too.
- The program consists of the named files in the folder containing `main` and its subfolders. Files named from outside it are libraries: they are checked, but unused declarations are omitted without complaint. File base names must be unique across the whole tree.
- `quick --check PROGRAM.qk ...` checks a tree and writes nothing. A tree with no `main` is a library: every function in its named files counts as used.
- `library/edit.qk` gives `edit.replace(text, old, value)`: `text` with its one exact occurrence of `old` replaced by `value`. It fails `edit.NoMatch` when `old` occurs nowhere and `edit.Ambiguous { first: int, second: int }`, the lines where the first two occurrences start, when it occurs again. Overlapping occurrences count, and an empty `old` is ambiguous.
- `library/history.qk` keeps typed lines in memory. `history.create(limit)` holds at most `limit` of them. `history.add(mut h, line)` stores a line that is not blank as the newest and moves an equal older one there. `history.older(mut h, current)` and `history.newer(mut h, current)` step through them, skip a line equal to `current`, and give the line to show or `null`. What was being typed and every edit to a recalled line stay until `add` or `history.reset(mut h)`. `history.find(h, prefix, before)` gives the newest index below `before` whose entry starts with `prefix`, or `-1`.
- `library/textfile.qk` reads files as text. Text is valid UTF-8 with no NUL byte, and anything else is binary. A line ends at `\n`, and a `\r` right before it belongs to the ending. `textfile.read(path, most)` gives the bytes of a text file of at most `most` bytes, or `null`. `textfile.window(path, { first, count, width, most })` reads at most `most` bytes and stops after the last line asked for. It gives `{ kind: "text", lines, more }` with lines `{ number, at, text, cut }` numbered from 1, each `text` at most `width` bytes cut on a character boundary, or `{ kind: "binary", at }` with the first byte that is not text. `textfile.start(want)`, `textfile.feed(mut r, piece)` and `textfile.finish(mut r)` give the same lines from pieces of any size.
- `library/utf8.qk` holds text to Unicode's UTF-8: no overlong form, no surrogate, nothing past U+10FFFF. `utf8.decode(text)` gives the scalars and fails `utf8.BadUtf8 { at: int }` at the first ill-formed byte. `utf8.encode(points)` and `utf8.char(point)` write them back and fail `utf8.BadScalar { value: int }` on a value that is not a scalar. `utf8.valid(text)` never fails, and `utf8.invalid(text, from)` gives the first ill-formed offset at or after `from`, or `-1`. For terminal data a text is a run of units, each one scalar or one maximal ill-formed piece read as U+FFFD. `utf8.next(text, at)` and `utf8.previous(text, at)` step between unit boundaries. `utf8.start(text, at)` is the start of the unit holding byte `at`. `utf8.point(text, at)` is its scalar, or `-1` outside the text. `utf8.pending(text)` counts the bytes at the end that begin a scalar not yet complete. `utf8.repair(text)` makes each ill-formed piece U+FFFD.
- `library/dates.qk` converts UTC instants, the Unix epoch milliseconds `clock.now()` gives, for the years 0000 through 9999. `dates.civil(ms)` gives a `dates.Civil { year, month, day, hour, minute, second, milli }`, or `null` outside those years. `dates.instant(c)` gives the instant back, or `null` when a field is out of range or the day is past its month. `dates.weekday(ms)` is 0 for Sunday through 6 for Saturday. `dates.format(ms)` writes `YYYY-MM-DDTHH:MM:SS.sssZ`, or gives `null` outside those years. `dates.parse(text)` reads an RFC 3339 date-time, with `T` and `Z` in either case and fraction digits past the third dropped, and fails `dates.BadDate { at: int }` at the first byte that does not fit. A second of 60 counts only at 23:59:60 UTC, as the next day's 00:00:00.
- `library/difference.qk` compares two texts as lines. `difference.lines(text)` cuts after each `\n` and keeps every ending, `\r\n` included, so the lines joined give `text` back. `difference.between(before, after)` gives `{ before, after, changes }`: the lines of both texts and the fewest `difference.Change { before: int, removed: int, after: int, added: int }` that turn the first into the second, where lines are equal only byte for byte. A change replaces `removed` lines at index `before` with `added` lines at index `after`, counting from 0. Changes ascend, a kept line separates any two, and each sits as late as it can. `difference.changes(before, after)` does the same for two line lists, in memory linear in the lines.
- `library/webdate.qk` reads and writes HTTP dates. `webdate.parse(text, nowMs)` gives the Unix epoch milliseconds of an IMF-fixdate, rfc850 or asctime date spelled exactly as RFC 9110 writes it, weekday included, or `null`. An rfc850 two-digit year is read in the century of `nowMs`, and 100 years earlier when that is more than 50 years after `nowMs`. `webdate.format(ms)` writes IMF-fixdate, such as `Sun, 06 Nov 1994 08:49:37 GMT`, or gives `null` outside the years 0000 through 9999. `webdate.retryAfter(text, nowMs)` gives the milliseconds a Retry-After value asks to wait: its seconds, at most 2^31 of them, or its date minus `nowMs`, at least 0. Any other text, and `null`, gives `null`.
- `library/paths.qk` reads a path as POSIX or Windows does and touches no file. Every call takes a `paths.Style`, `"posix"` or `"windows"`, first. `paths.parse(system, text)` gives `{ root, names }`, and `paths.format(system, parsed)` writes it back. `paths.normalize(system, text)` drops `.`, lets `..` remove the name before it but never climb above a root, and gives `.` for nothing. `paths.join(system, base, tail)` gives an absolute `tail` normalized, and otherwise puts it on `base`, the way Windows puts `\x` on base's drive and `D:x` on base only when base is on `D:`. `paths.relative(system, from, to)` is the way from folder `from` to `to`, or `null` across roots. `paths.within(system, outer, inner)` says whether `inner` is `outer` or below it. `paths.isAbsolute`, `paths.dirname`, `paths.basename` and `paths.extname` take `(system, text)`, and `paths.expandHome(system, home, text)` puts `home` in place of a leading `~`. On Windows `/` and `\` both separate, output uses `\`, names compare without ASCII case, a drive is one character and `:`, and after an exact `\\?\` or `\??\` only `\` separates and `.` and `..` are names.
- `library/workspace.qk` keeps a tool's paths inside one folder by reading their text alone. It never touches the disk, so a link or junction inside the folder still leads wherever it points. `workspace.root(path)` takes an absolute folder, `/a` read as POSIX, or `C:\a` or `\\server\share\a` read as Windows, drops its `.` names, and gives a `workspace.Root { path, style }` with the `paths.Style` it was read with. Other text fails `workspace.Refused { path, part, reason }` with reason `"relative"`, where `part` is the piece at fault. A `..` fails `"climbs"`, a NUL in a POSIX folder fails `"control"`, and a Windows server, share or name fails as `place` would refuse it. `workspace.place(root, path)` reads `path` the same way on every system: `/` and `\` both separate and a `.` name is dropped. It gives a `workspace.Place { relative, path }`, where `relative` is the names joined with `/`, or `""` when there are none, and `path` is the root's path with the names added by its own separator. It refuses `""` (`"empty"`), a leading separator or a drive (`"absolute"`), a `..` (`"climbs"`), and any name some system reads differently: a control character (`"control"`), one of `< > : " | ? * / \` (`"character"`), invalid UTF-8 (`"encoding"`), a trailing dot or space (`"trailing"`), a device name such as `CON`, `com1.txt` or `CONIN$` in any case (`"reserved"`), or more than 255 bytes (`"long"`). `workspace.portable(name)` says whether one name, such as one from a listing, passes those checks.
- `library/style.qk` paints terminal text. A `style.Style` holds `fg` and `bg`, each a `style.Color { kind, value }` whose kind is `"default"`, `"palette"` with `value` 0 to 255, or `"rgb"` with `value` `0xRRGGBB`, plus `bold`, `dim`, `italic`, `underline`, `inverse` and `strike`. `style.plain()` sets none of them, and `style.role(r)` gives the shared look for `"dim"`, `"strong"`, `"emphasis"`, `"strike"`, `"heading"`, `"title"`, `"code"`, `"link"`, `"quote"`, `"added"`, `"removed"`, `"accent"`, `"error"` or `"warning"`. `style.paint(text, s)` turns on only what `s` sets and turns it off again with each attribute's own off code, never a full reset, and an inner off code inside `text` turns `s` back on, so paints nest. `style.link(text, url)` makes an OSC 8 link, with every URL byte outside `!` to `~` percent-encoded. `style.apply(s, params)` folds the parameters of one `ESC[…m` into `s`, skipping any it does not model, and `style.open(s)` writes the `ESC[…m` that sets `s` from plain. `style.fit(text, depth)` rewrites every SGR in `text` for a `"none"`, `"mono"`, `"basic"`, `"palette"` or `"rgb"` terminal and leaves every other byte alone; `"none"` also drops OSC 8 links.
- `library/fence.qk` reads CommonMark fenced code a line at a time and never runs it. `fence.open(line)` gives a `fence.Fence { mark, indent, info }` for three or more backticks or tildes indented at most three columns, with tab stops every 4 columns and no backtick in the info after backticks, or `null`. `fence.closes(f, line)` is true for a run of the same character at least as long, indented at most three columns and followed only by spaces and tabs. `fence.strip(f, line)` removes up to `f.indent` columns of indentation from a content line. For a line still arriving, `fence.opening(partial)` and `fence.closing(f, partial)` say whether it could yet become an opening or closing fence. `fence.head(f)` and `fence.foot(f)` paint the fence lines dim, and `fence.code(text)` paints a content line in the code style.
- `library/patch.qk` writes and reads unified patches. `patch.make(from, to, before, after, context)` gives a `patch.Patch { from, to, hunks }` of the line changes between two texts with `context` kept lines around each change, and `patch.write(patches)` writes them as `diff -u` does, with `\ No newline at end of file` after a last line that has none. A hunk is `{ before, after, lines }`: how many lines of each side come before it, then lines `{ kind: "kept" | "removed" | "added", text }`, each with its ending. `patch.read(text)` gives every patch in a unified diff, skipping the text around them, and fails `patch.BadPatch { line, reason }` when a hunk holds other lines than its header counts, or the diff is binary, a rename, a copy or a mode change. `patch.apply(text, p)` fails `patch.Mismatch { hunk, line, reason }` unless every kept and removed line is at its place byte for byte. `/dev/null` names an absent file.
- `library/glob.qk` matches paths against glob patterns, byte for byte. `glob.compile(text, { braces, dot })` gives a `glob.Pattern` and never fails. A malformed pattern sets `error` and `at` and matches nothing: an unclosed `[` or `{`, an unknown `[:class:]`, a lone trailing `\`, or more than 4,096 alternatives or 63 names. `*` and `?` match within one name. `[...]` takes ranges, `!` or `^` negation and POSIX classes, and `\` escapes. A name of two or more stars matches any number of names, and `x/**` matches below `x` but not `x` itself. No wildcard matches `..`, and `.` names are dropped. With `dot: false` a name starting with `.` needs a literal `.`; `dot: true` is git's rule. `braces` expands `{a,b}`. Leading slashes must agree (none, `/` or `//`), and a trailing `/` matches folders only. `glob.matches(p, path, from, folder)` tests the path from byte `from`. `glob.inside(p, path, from)` says whether anything below that folder can match. `p.base` is the literal folder every match lies under, and `p.literal` is the path itself when the pattern has no wildcard. Matching reads the path once per 64 pattern steps and allocates nothing.
- `library/ignore.qk` reads git's ignore files and decides what they leave out, byte for byte as git does. `ignore.parse(text, base)` gives the `ignore.Rules` of one file in the folder `base`, `""` at the top or a path like `src/app`. It skips a UTF-8 BOM, `\r` before `\n`, blank lines and lines starting `#`, drops unescaped trailing spaces and ends a line at NUL. `!` brings a path back, `\` escapes, a trailing `/` matches folders only, and a `/` anywhere else anchors the pattern at `base`; without one it matches a name at any depth. Patterns are `glob` patterns with `dot: true` and no braces, and one holding an empty or `.` name never matches. `ignore.ignored(layers, path, directory)` asks the layers from last to first, and the first one whose `base` holds `path` and has a matching line decides by its last such line, so a later layer outranks an earlier one. It judges `path` alone: git never enters an ignored folder, so nothing below one comes back, and a walk skips that folder whole.
- `library/walk.qk` walks a folder tree without recursion, one entry per call. `walk.start(root, options)` gives a `walk.Walker` and fails `NotFound | Denied` when `root` or `within` cannot be listed. `options` may hold `within`, a folder below `root` to walk instead, plus `depth`, `limit`, `hidden` and `ignored`. `walk.next(mut w)` gives the next `walk.Item { path, relative, kind, ignored }`, or `null` at the end. `kind` is `"file"` or `"folder"`, `relative` is the path below `root` joined with `/`, and `path` is `root` joined to it. A folder comes before what it holds, and names come in byte order. A link inside the tree, and anything that is not a file or folder, is never yielded or followed. A name starting with `.` comes only with `hidden`, and `.git`, `.hg`, `.svn`, `.bzr`, `.jj` and `.sl` never come. A name `workspace.portable` refuses never comes. Each folder's `.git/info/exclude`, `.gitignore` and `.ignore` apply below it through `ignore`, as ripgrep reads them. Any `.ignore` outranks any `.gitignore`, which outranks `exclude`, and among files of one kind the deeper one wins. Below a folder that holds `.git`, the `.gitignore` and `exclude` files above it stop applying, and `.gitignore` applies even where no `.git` is found. An ignored entry, and everything under an ignored folder, comes only with `ignored`, marked. With `within`, the files of `root` and of every folder down to `within` apply. `walk.skip(mut w)` right after a folder leaves it unentered. A folder `depth` levels down is yielded but not entered, and `depth` 0 yields nothing. After examining `limit` entries, 1,000,000 unless given, the walk stops and sets `w.cut`. `w.skipped` counts what ignore files and unportable names held back, and `w.unread` names the folders and ignore files that could not be read.
- `library/search.qk` finds literal text in files. `search.find(path, text, limit)` reads the file `path`, or each file `walk.start(path, {})` yields when `path` is a folder, so only the ignore files in `path` and below it apply. It gives at most `limit` `search.Match { path, line, text }`, one for each line that holds `text`, in walk order. `line` counts from 1, and `text` is the whole line without its `\n` or `\r\n`. A file that `textfile.read` does not take as text, for a NUL, ill-formed UTF-8 or more than 256 MiB, is skipped, and so is one that cannot be read. A `text` holding `\n` matches nothing, and `""` matches every line. It fails `NotFound` or `Denied` when `path` itself cannot be read.
- `library/paste.qk` makes a bracketed paste editor text. `paste.on()` and `paste.off()` give the `ESC[?2004h` and `ESC[?2004l` that turn bracketed paste on and off. `paste.clean(text, limit)` keeps at most `limit` bytes cut on a character boundary, turns `\r\n` and a lone `\r` into `\n`, writes ESC, every other control byte but tab and `\n`, and DEL as caret text such as `^[` and `^?`, and makes each ill-formed UTF-8 piece U+FFFD.
- `library/keys.qk` turns raw terminal bytes into keys. `keys.start(limit)` gives a `keys.Reader`. `keys.feed(mut r, bytes)` returns every whole `keys.Key { name, text, ctrl, alt, shift }` in `bytes` and holds back a cut escape sequence, UTF-8 character or paste. `keys.flush(mut r)` ends what is held when no more bytes are waiting: a lone ESC is `"escape"`, and ESC with one more byte is that byte with `alt`. `name` is `"text"` with one character in `text`, or `"paste"` with a whole bracketed paste through `paste.clean(text, limit)`, or `"enter"`, `"tab"`, `"backspace"`, `"delete"`, `"insert"`, `"escape"`, an arrow, `"home"`, `"end"`, `"pageup"`, `"pagedown"`, `"f1"` to `"f20"`, or `"unknown"` with the raw sequence in `text`. A control byte is that letter with `ctrl`, so BS is ctrl+`h` and LF is ctrl+`j`. It reads xterm, VT220, rxvt, the Linux console, kitty's `CSI u` and xterm's modifyOtherKeys, and ill-formed UTF-8 becomes U+FFFD.
- `library/grapheme.qk` finds user-perceived characters, Unicode 17 extended grapheme clusters. `grapheme.next(text, at)` is the first cluster boundary after byte `at` and `grapheme.previous(text, at)` the last one before it; `at` may fall anywhere, and every boundary starts a UTF-8 unit as `utf8` reads them. `grapheme.extend(code)` is true for a combining or joining scalar (GCB Extend or ZWJ) and `grapheme.pictographic(code)` for an Extended_Pictographic one.
- `library/cells.qk` measures terminal columns, one grapheme cluster at a time. `cells.width(text)` sums them. A cluster of controls, format characters, lone marks or Hangul vowel and final jamo draws 0. A wide or fullwidth character at Unicode 17, a pair of regional indicators, an emoji with VS16, a joined emoji sequence and a text-default emoji with a skin tone draw 2. VS15 makes an emoji 1, and every other cluster, U+FFFD for each ill-formed UTF-8 piece included, draws 1. `cells.columns(text, at, end)` measures bytes `[at, end)` without a slice, `cells.cluster(text, at, end)` measures the one cluster `grapheme.next` found there, and `cells.fit(text, at, end, limit)` gives the furthest cluster boundary whose columns from `at` fit in `limit`. Escapes and tabs are wrap's.
- `library/wrap.qk` fits terminal text to columns. SGR `ESC[…m` and OSC 8 links ended by BEL or `ESC\` draw nothing and are kept. Every other escape and every control byte but `\t` and `\n` is dropped, a tab moves to the next stop of 8, and ill-formed UTF-8 becomes U+FFFD. `wrap.width(text)` is the columns its widest line draws. `wrap.lines(text, columns)` cuts after each `\n`, so `""` gives no row and a final `\n` adds none. It breaks each line at blanks into rows of at most `columns`, each standing alone: a style or link open at a break is closed at the row's end and opened again on the next row, while codes `style.apply` skips are copied untracked. Blanks at a break are dropped. A word wider than a row starts a new row unless starting it on the current one saves a row, and it breaks between grapheme clusters; a cluster wider than a row gets one to itself. `wrap.clip(text, columns, tail)` gives the first line cut to `columns`, with `tail` inside them when anything was cut and `tail` fits. `wrap.plain(text)` drops every escape and every control byte but `\t` and `\n`, and repairs UTF-8. `wrap.rows(text, columns)` gives the offsets where the rows of one plain line start under the same breaks, covering every byte, for an editor's cursor.
- `library/drawinput.qk` draws the input box. `layout(text, at, width, look)` breaks text into rows with wrap's rule and places the cursor. `offset(l, row, column)` gives Up/Down offsets. `frame(l, look, previous)` keeps the cursor inside `look.rows` and paints the prompt, text, placeholder and hint. `draw(previous, next)` returns only the bytes that change the screen. `clear(frame, width)` and `leave(frame)` erase the box or step below it. It never writes the last column or a raw control byte.
- `library/input.qk` edits the text a person types, one key at a time, and never changes a value in place. An `input.Input` holds `text`, the cursor's byte offset `at` (always between graphemes), the column `goal` kept across rows, the last killed text `cut` and a `history.History`. `input.create(h)` starts empty. `input.apply(s, key, width, look)` takes one `keys.Key` and gives an `input.Step { input, act, text }`. `act` is `"submit"` on Enter, with the typed line in `text` and `input` emptied after the line joins history; `"close"` on Ctrl-D with nothing typed; `"other"` for a key left to the caller, such as Tab, Escape or Ctrl-C; and `"edit"` otherwise. Shift-Enter, Alt-Enter and Ctrl-J start a new line, and Enter right after a `\` turns it into one. Arrows, Home, End, Ctrl-A, Ctrl-B, Ctrl-E, Ctrl-F, Ctrl-P, Ctrl-N, Alt-B and Alt-F move by grapheme, word, row and line as `drawinput.layout(text, at, width, look)` lays the text out, and Up on the first row or Down on the last steps through history. Backspace, Delete, Ctrl-H, Ctrl-D, Ctrl-K, Ctrl-U, Ctrl-W, Alt-D and Alt-Backspace delete or kill, and Ctrl-Y puts the last kill back. `input.insert(s, text)` types text at the cursor, and `input.clear(s)` empties the text but keeps the kill and the history.
- `library/markdowninline.qk` reads the inline markdown of one block for the terminal. `markdowninline.spans(text)` gives the text as `markdowninline.Span { text, strong, emphasis, strike, code, link, image }` runs in order. It follows CommonMark for `*` and `_` emphasis, code spans, backslash escapes, entities, inline links and images, autolinks and line breaks, and GitHub for `~~strike~~` (exactly two tildes) and bare `http://`, `https://` and `www.` links. A link or image puts its destination in `link`, with `http://` before a `www.` link and `mailto:` before an address, and shows the destination as its text when it has none. A line break, hard or soft, is `\n`, and blanks around the text are dropped. Whatever does not match stays literal text: raw HTML, reference links, footnotes, a single `~`, a named entity outside a short list, and a numeric one that names a control character; `&#0;` gives U+FFFD. It takes time linear in the text.
- `library/markdown.qk` turns a reply's markdown into terminal rows while it arrives. `markdown.start(width)` gives a `markdown.Stream`; the caller may change `s.width` between calls. `markdown.feed(mut s, chunk)` takes any slice of the text, even mid-line or mid-character, and gives the rows that are now final; nothing after the last `\n` is read until its line ends. `markdown.draft(mut s)` gives the open blocks and the unfinished line as `finish` would draw them, to redraw below the final rows; an unfinished line that is still only block markers, or that would join an open table, is held back. `markdown.finish(mut s)` ends the text, gives the rest and closes an open fence. It reads CommonMark blocks: block quotes, bullet and ordered lists with lazy lines and tab stops of 4, ATX and setext headings, thematic breaks, fenced and indented code, and paragraphs, plus GitHub tables drawn with box lines whose columns shrink and wrap to fit. HTML blocks and reference definitions stay text. Text passes `wrap.plain` first, inline markdown goes through `markdowninline`, and a link shows its destination dimmed after the text unless they match. Every row is styled with `style`, holds no `\n` or tab, and is at most `width` columns, keeping at least half of them for text under deep nesting. A blank line between blocks gives one empty row.
- `library/regexparse.qk` parses a regular expression for `regexprog`. `regexparse.parse(pattern, flags)` gives `regexparse.Parsed { root, names }`, or fails `regexparse.BadPattern { at, reason }` at the byte offset where it stops. `root` is a `regexparse.Node`: `empty`; `text` with its UTF-8 bytes; `class` with sorted scalar `ranges` as lo, hi pairs (an empty one matches nothing); `look` (`lineStart`, `lineEnd`, `textStart`, `textEnd`, `word`, `notWord`); `group { index, inner }`; `repeat { min, max, greedy, inner }`, where max -1 has no bound; `concat { items }`; or `either { items }`. `names[i]` is capture group i's name, or `""`. The syntax is Rust regex's: flags `i m s x U` in `flags` or inline as `(?flags)` and `(?flags:…)`, ASCII group names in `(?<name>…)` or `(?P<name>…)`, nested classes with `&&`, `--` and `~~`, and Unicode 17 simple case folding under `i`. But `\d`, `\s`, `\w` and the `[[:name:]]` classes are ASCII. Under the flag `l` each line stands alone: `^` and `\A` are `lineStart`, `$` and `\z` are `lineEnd`, and no class or literal matches `\n`. It refuses ill-formed UTF-8, `\p`, backreferences, look-around, `\<`, `\>`, `\b{…}`, a repetition of a repetition such as `a**` (`(?:a*)*` is allowed), a count above 1000, and more than 100 open groups and classes.
- `library/regexprog.qk` compiles a `regexparse.Node` into a state program with `regexprog.compile(node)`: parallel `kinds`/`xs`/`ys` states (`BYTES`, `SPLIT`, `LOOK`, `SAVE`, `MATCH`), byte-range transitions `lows`/`highs`/`targets`, an anchored `start` and unanchored `search`, capture `slots`, byte `classes`, and a `needle` every match holds (`fold`: in the ASCII-lowercased match, `lead`: at its start). Past 100,000 states and transitions it fails `regexprog.TooBig { size, limit }` before building, so compiling is linear in its result.
- `library/regex.qk` matches a regular expression in time linear in the text, with no backtracking: a lazy DFA of at most 2,048 states finds where a match ends, and a Pike VM fills in its groups. `regex.compile(pattern, flags)` gives a `regex.Regex` and fails `regexparse.BadPattern` or `regexprog.TooBig`; `regex.prepare(program, names)` takes a program `regexprog.compile` already made. `regex.find(mut re, text, from)` gives the leftmost-first `regex.Match { start, end, groups }` that starts at byte `from` or later, or `null`. `groups` holds a start and an end for each group, group 0 first, and -1 for a group that took no part. `regex.all(mut re, text)` gives the matches from left to right, leaving out an empty match where the previous one ended. `regex.test(mut re, text)` says whether anything matches. `regex.lines(mut re, text, most)` gives the start of each line, cut after `\n`, in which a match starts, at most `most` of them, so with the flag `l` it lists the lines grep would. `regex.group(m, text, k)` and `regex.named(re, m, text, name)` give a group's text, or `null`. `regex.escape(text)` puts `\` before every character the syntax reserves, so outside the flag `x` the result matches `text` itself. While no match is under way it skips ahead to a literal every match holds, ignoring ASCII case under `i`, to the nearest of up to 8 literals that every match starts with, or to the next line when every match starts one. When the DFA has to start over three times within 16 KiB, the Pike VM finishes the search alone, still linear in the text.
- A last `catch (e) { ... }` catches the remaining failures, keeping each payload. `catch { ... }` discards the binding. `fail e` raises the caught value again.
- `screen.isTerminal()` tests standard output. `screen.readHidden()` reads a line from a terminal with echo off, or gives `null` without a terminal or on cancellation. It is never recorded.
- A final `screen.readLine()` at end of input lets the job take more input next time. If a later call follows, replay sees the same end of input before it.
- In a failure list or a catch, a door prefix (`File`, `Files`, `Net`, `Network`, `Shell`, `Json`, `JSON`) before `Error`, `Failure` or `Failed` covers every failure of that door: `FileError` is `files.NotFound | files.Denied`, `NetFailure` is `network.Unreachable | network.TimedOut | network.Closed | network.Untrusted | network.Taken`, `ShellFailed` is `shell.TimedOut | shell.NotStarted` and `JsonError` is `json.BadJson`. Before a failure name it means that one: `FileMissing` and `FileNotFound` are `files.NotFound`, `NetworkTimeout` is `network.TimedOut` and `ShellTimeout` is `shell.TimedOut`. Alone, `Missing` is `files.NotFound` and `Timeout` is `network.TimedOut`; after a namespace they keep it, so `shell.Timeout` is `shell.TimedOut`. A declared name keeps its own meaning. After `uses`, `file` means `files` and `net` means `network`.
- Failing: any record type can be failed with. `failure Name { fields }` and `error Name { fields }` declare records. `fails A | B` follows `uses`. `fail Name { fields }` fails. A call passes a failure on by itself when its function lists it. A leading `try` on a call is optional. `try { } catch (e: A | B) { }` handles one. `fail { fields }` infers the only listed failure, or the one whose quoted label it sets. A catch can list several types and has a single handler.
- Doors: `files` `network` `clock` `shell` `screen` `random` `secrets`. A door call that goes wrong fails: `files.read(path)` gives `string` and fails `NotFound | Denied`, as does `files.write(path, text)`, which replaces the file whole, keeping its permissions, or leaves its old bytes; a file the program may not write is `Denied`. Both failures carry `path: string`; `files.NotFound` (also `files.Missing`) and `files.Denied` are their qualified names. `files.list(path)` gives `Entry[]`, each `{ name, kind }` with kind `"file"`, `"folder"`, `"link"` or `"other"`: one level, sorted by name, without `.` and `..`, never following a link. `files.append(path, text)`, `files.remove(path)` (a file, a link or an empty directory), `files.rename(from, to)` and `files.mkdir(path)` fail the same way. `clock.now()` returns Unix epoch milliseconds. `clock.sleep(ms)` waits that many milliseconds. `screen.write(x)` writes it without a newline. `screen.readLine()` reads a line without its line ending, or returns `null` at end of input. End of input is not journalled. `random.bytes(n)` gives `int[]` from the system.
- `network.open(host, port, limitMs)` returns a connection handle or fails with `network.Unreachable {host}` or `network.TimedOut {ms}`. `network.send(fd, bytes)` writes the entire list and returns its length or fails with `network.Closed {fd}`. `network.send(fd, bytes, limitMs)` must write the entire list within `limitMs` of the call, or fails with `network.TimedOut {ms}`, after which part of the list may have gone out. `network.receive(fd, max, limitMs)` returns up to `max` bytes, an empty list only at EOF, or fails with `network.Closed` or `network.TimedOut`. `max` must be positive. `network.close(fd)` retires the handle. IPv4 literals do not require a lookup. The open deadline includes name resolution. Limits count only time the system is awake, on its steady clock, so setting the date never moves them. `network.Untrusted {host, reason}` is the failure for a host that is refused trust. `network.listen(address, port)` listens on `127.0.0.1` alone: `address` is `"127.0.0.1"` or `"localhost"`, and any other fails `network.Untrusted`. It returns a listener handle or fails with `network.Taken {port}` when the port is in use, refused or outside 1 to 65535. `network.accept(listener, limitMs)` waits up to `limitMs` for one connection and returns its handle, which `send`, `receive` and `close` take like an opened one and whose sends are bounded by `limitMs`; it fails with `network.TimedOut {ms}`, or `network.Closed {fd}` when `listener` is not a listener. `network.close` also ends a listener.
- `shell.run(command)` runs `/bin/sh -c command` (`cmd /c` on Windows) and gives `shell.Output`, `{ code, stdout, stderr }`; a nonzero `code` is data. `shell.run(command, { timeout: ms })`, also spelled `timeoutMs` or `limitMs`, and `shell.run(command, ms)` fail with `shell.TimedOut {ms}`, the same type as `network.TimedOut`, once that time passes. A shell that cannot start fails with `shell.NotStarted {command, code}`.
- `files.target()` gives the full target name, such as `linux-x86-64`. It requires `uses files` and is a compile-time constant. Without `--target`, `quick` builds for its own system and chip.
- `files.system()` gives the system the program was built for: `"macos"`, `"linux"` or `"windows"`. It requires `uses files` but reads no file and writes no record.
- `files.roots(chain)` takes a server's DER certificates, leaf first, as `int[][]`. On Windows it gives `[anchor]`, the DER of the root that system trust validates the chain to for server authentication, or `[]` when it does not; on macOS and Linux it gives `null`. Nothing falls back.
- Unused is judged over the files a program names. What the compiler supplies itself is left out of a program that never calls it.
- Jobs: `spawn f(x)` starts one and `await` takes its result. `x` is evaluated and fails at `spawn`; what `f` fails, `await` fails, so a `try` around `await` handles it. A job that fails and is never awaited ends the program once `main` returns, printed and exiting like an escaping failure. Every door call a job makes is written down before it starts and after it ends, so a job that dies is picked up from that record, on any machine.
- A job's record: `spawn f(x) record path` keeps the record in that file. It starts the job, or picks it up where the record stops. A bare `spawn` under it writes to the same record. A record that is already open, or was started with other arguments, is refused.
- Cut off: a door call that had started and never ended is not made again. When its job is picked up it fails `Interrupted`, whose `door` and `call` name it. A function that uses a door passes it on without listing it. The program catches it and says what happens next. Uncaught, it stops the program: exit 70.
- A program's own door: `door function ask(q: Question): Answer uses network, random, clock, secrets fails Unreachable` is written down as one call, its arguments and its result. Nothing it does inside is written down, and it takes no `mut` parameter. `secrets` hands out sign-in material from this machine and is called only inside a `door function`, where nothing is written down. `secrets.get(name)` gives `string | null`, `secrets.set(name, value)` stores and `secrets.remove(name)` deletes. Each fails `secrets.Exposed {name}` when the store is not private to this user, or `secrets.Denied {name}` when the name or the store is refused. `secrets.random(n)` gives `n` bytes from the system as `int[]`, 16 to 65,536 of them. In a recorded job, a door function whose result or failure would hold a stored secret or those bytes whole stops the program with exit 70 and writes nothing of it. That check finds a secret only whole and in order.
- The store: a program whose `main` lists `secrets` takes `--secrets DIR` as its first two arguments, or right after `--record PATH`, and `main` never sees them. Without it the store is `~/.quicksilver/secrets` on macOS and Linux, a folder only its owner may enter, and `%LOCALAPPDATA%\Quicksilver\Secrets` on Windows, where each value is sealed to the user. A Windows sign-in that carries no password, such as ssh with a key, cannot seal or unseal, and every call fails `secrets.Denied`.
- Absent: `name?: T`, `x?.field`, `a ?? b`.
- Shapes: `{ path }` for `{ path: path }`, `{ ...p, at: 3 }`, `[...xs, x]`, `Name { fields }` for a record of type `Name`, `"red" | "green"` as a type, record types written in place, `<T>`.
- Functions as values: `x => x + 1`, the type `(x: int) => int uses files fails NotFound`, and with them `.map` `.filter` `.sort`.
- More built in: `.split` `.endsWith` `.includes` `.indexOf(p, from)` `.startsWith(p, at)`, the escapes `\b \f \u{1b}`, and `json` and `math` written in Quicksilver.
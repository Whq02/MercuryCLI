# Copyedit: `/copyedit` and the `Copyedit` tool

Copyedit rewrites user-facing prose with a separate open model. The model
that writes your session does not do the rewriting: it hands a piece of its prose to the engine you picked,
puts what comes back in place, and corrects it only as it would correct your
own draft.

Copyedit rewrites your text on this machine and sends it nowhere. It is off
until you turn it on in a session, and a session that never turns it on
carries no tool and no instructions for it.

## Turn it on

Run `/copyedit`. The panel shows this machine's memory and how much of it a
model can use, whether Copyedit is on, and the engines as rows. Each row gives
the file's size on disk, the memory it needs once loaded, whether it fits this
machine, and whether the file is downloaded, in the Bank but not yet checked,
or not downloaded. One row is marked as the best fit. A row that fits this
machine but needs more memory than is free right now reads `free 3.7 GiB` (what
to free) where it would read `fits`, and under the cursor the line below it
says what the engine needs, what is free right now, read the way the engine's
start reads it, and that the start is refused until that much is free.

Use the arrow keys and Enter. Enter on a row picks it:

- a downloaded engine turns Copyedit on at once;
- a file found in the Bank is checked against its digest first, with no
  download;
- an engine that is not downloaded asks once, with its size and the folder it
  goes to, and downloads after a second Enter;
- an engine that does not fit this machine says what it needs and what the
  machine has, and nothing else happens.

Picking an engine turns Copyedit on for this session. The **Off** row turns it
off. Escape leaves everything as it was. The engine you picked is remembered:
the panel opens on it the next time, in any session.

The typed forms work without the panel, in a session or a run with no screen.
`/copyedit use <engine>` turns on an engine whose file is downloaded, or checks
a file in the Bank first; it does not download, and it does not change the
engine the panel remembers. `/copyedit off` and `/copyedit status` do what they
say, and `/copyedit voice` sets a voice (below).

## The engines

Every engine is one size of the humanizer, an Apache-2.0 fine-tune of Gemma 4
12B that rewrites English and Chinese (`jialinyyzz/humanizer` on Hugging Face,
pinned to one revision). Larger files keep more of the model's quality.

| Engine | File | On disk | Device + host memory |
| --- | --- | --- | --- |
| `humanizer-q8-0` | `humanizer-12b-Q8_0.gguf` | 13 GB | 13.5 GiB |
| `humanizer-q6-k` | `humanizer-12b-Q6_K.gguf` | 10 GB | 11.0 GiB |
| `humanizer-q4-k-m` | `humanizer-12b-Q4_K_M.gguf` | 7.6 GB | 8.8 GiB |
| `humanizer-q3-qat` | `humanizer-12b-Q3-QAT.gguf` | 5.6 GB | 6.2 GiB |
| `humanizer-iq2-xs-qat` | `humanizer-12b-IQ2_XS-QAT.gguf` | 3.9 GB | 4.6 GiB |

The memory needed comes from Mercury's shared local-fit rule using llama.cpp
b13082's device and host breakdown at the 4,096-token window (weights, 544 MiB
KV cache, 125 MiB GPU compute, and host buffers). Copyedit runs its server
with no prompt cache, so none is counted (see [the engine
process](#the-engine-process)).

## Which engine is the best fit

An engine fits when the memory it needs (including Metal's 1 GiB fit target on
a Mac or the card's reserve on a discrete GPU) is within what this machine can
give a model: the Metal working set on a Mac, the graphics card's VRAM on
Linux and Windows, and 70% of memory on CPU-only machines. On a graphics card
of its own, an engine that does not fit the card whole reads `GPU + CPU` when
at least half of it fits the card and the machine's memory holds the rest,
and llama.cpp splits its layers between the two; an engine less than half of
which fits reads `CPU · slow` and runs with `-ngl 0 --no-repack`.

The best fit is the largest engine that fits on a graphics processor here and
(on unified memory) takes no more than half of the machine's memory, so the
rest stays free for your other work. In practice that is `IQ2_XS-QAT` on 6 GB
discrete GPUs and 12 GB Macs, `Q3-QAT` on 8 GB discrete GPUs and 16 GB Macs,
`Q4_K_M` on 18 GB Macs, `Q6_K` on 24 GB Macs, and `Q8_0` from 32 GB Macs or
24 GB discrete GPUs.

Three kinds of machine get no best fit, and for the second and third the panel
says why:

- **8 GB of memory.** The smallest engine fits but leaves too little beside
  it. When it needs more than is free right now, the line under it says so
  and to close other apps first.
- **No graphics processor that can hold an engine.** A rewrite runs on the
  processor and is slow. On Windows this is read from the display adapters.
- **A graphics processor Mercury cannot read.** On Linux with no answer from
  `nvidia-smi`, on Windows when the adapters cannot be read or a card other
  than NVIDIA reports the 4 GB ceiling of its adapter memory, the panel says
  that Mercury cannot read this machine's graphics processor and that a
  rewrite on the processor alone is slow. On a Mac the graphics processor
  shares the memory, so the mark stands.

On each of them the panel also names the paraphrase extension as the road for that
machine and says how to enable it; that extension sends your text to Scribbr's
site to rewrite it, so it is a separate choice. The rows stay pickable either
way: the mark is a recommendation, never a refusal.

Just before an engine is loaded, Mercury reads how much memory is free. When
the engine needs more than that, it is not loaded: the tool answers with how
much is needed, how much is free and what to do.

## What the model does with it

While Copyedit is on, the model has one more tool, `Copyedit`, which takes one
piece of prose as `text`. It is told to:

- use it for prose paragraphs of user-facing text, such as page copy and
  messages; leave list items, table cells and headings as written and not send
  them; never send code, identifiers, commands or anything in a code block;
- use it when you ask for copy to sound less like AI, or more natural or
  human;
- offer it once after writing page copy, and otherwise say nothing about it;
- put what comes back in place;
- correct anything that is off the way it would correct a user's draft, with
  the smallest change, keeping the engine's wording, and never rewrite it in
  its own voice;
- tell you what the tool said when it answers with an error or returns the
  piece as written, keep the piece as written, and not rewrite the prose
  itself.

The result is the engine's prose and, beside it, one line for the model to
check. It lists the names, numbers and links the check read in the draft and
finds missing or changed in the rewrite: a name, a first word of a sentence
that is gone, a word with a dot or a slash inside it, a number that appears
fewer times. With nothing to list it says how many of each it compared, or
that it read none; it does not read meaning. The tool reads and writes no file
of your project and does not ask for permission.

Each piece gets up to four tries, and the first that passes every check is
returned; a try that fails a check is never handed back. A try fails when:

- a name, number, link or piece of code of the draft is missing, or a
  command, a handle or a word with a digit in it is not there exactly as
  written;
- a name with a capital in the draft comes back only in lower case;
- a sentence starts with a small letter, unless it starts with a command, a
  file name or a word a sentence of the draft starts with;
- a hyphen, a double hyphen or a dash stands between words where the draft
  has none;
- it is under 0.6 or over 1.4 times the draft's length in words, or the
  engine stopped at its length limit;
- it uses a praise word the draft does not, "powerful" or "great" for
  instance;
- it says "we", "us" or "our" where the draft does not;
- a draft in the Latin alphabet comes back in another alphabet;
- it is the draft handed back unchanged or nearly so: nine in ten of its runs
  of five words are the draft's, and nine in ten of the draft's runs are its
  own;
- it holds five words in a row of the instruction, or of one of the voice's
  examples, that the draft does not hold;
- it holds a placeholder the draft's names do not, holds one twice or lacks
  one; names in another order are no fault;
- with the names put back, it holds more `{` or `}` than the draft.

When all four tries fail, the piece comes back as written, and the line beside
it names the checks that failed and in how many tries.

The names, links and code spans of the draft go to the engine only as numbered
placeholders such as `{1}`, put back where the engine leaves them. A
capitalised word that opens a sentence and appears nowhere else may be an
ordinary word, so it goes as written; if a try changes it, the line beside the
result names it. A draft that already holds a number in braces goes as written. A piece
that is 80% or more names, links and code is not sent at all: it comes back as
written, and the line beside it says so in place of the check.

A long piece is rewritten in parts of about 350 words, cut at sentence ends,
and joined again with its paragraph breaks.

## A voice

A voice is a file of your own writing that the engine takes your manner from:
pairs, each a bland version of a paragraph beside the same paragraph in your
own words. `/copyedit voice <file>` sets it, `/copyedit voice off` clears it,
and `/copyedit voice` says which one is set. It is remembered like the engine,
for every session, and the panel says in one line which voice is set and how
many examples it holds. Mercury ships no voice.

The file is JSON with a `pairs` list. Each pair holds `bland` and one more
text field with your own words, named as you like:

```json
{ "pairs": [{ "bland": "Users are able to configure the settings.", "words": "Change the settings to suit you." }] }
```

With a voice set, each pair goes before the piece as a worked example in the
engine's own format: the instruction, the bland version, `### Rewritten:`,
your words and three newlines. Then come the instruction, the piece and the
separator. The request runs at temperature 0.6 instead of the card's 1.0, and
stops if the engine starts another example. When the examples leave too little of the
engine's 4,096-token window for a piece and its answer, the call is refused
with how many tokens to cut. A voice file that cannot be read stops every
rewrite until it is fixed or cleared.

## Where the files live

Engine files live in the Bank, the model folder Mercury shares between every
profile on this machine (see [LLM-HOST.md](LLM-HOST.md)). A second profile
finds a file the first one downloaded and downloads nothing. Mercury looks in
the Bank folder it uses, in `~/mercury-model-bank` and `~/models`, and in
`/Volumes/<drive>/mercury-model-bank` and `/mnt/<drive>/mercury-model-bank` for
each drive there, and with no Bank yet it creates `~/mercury-model-bank` when
you accept a download.

A file you place yourself is adopted, never fetched again: put it at
`<Bank>/jialinyyzz--humanizer/<file>` and press Enter on its row. Mercury
hashes it once against the pinned digest and writes `SHA256SUMS` beside it. A
file with another digest is refused and left untouched, and so is a link or a
file of another size at that path, before any hashing; nothing is downloaded
over it.

A profile uses a file without hashing it only after that profile has hashed it
itself, and only while the file has not changed since. A file another profile
downloaded or hashed, or that sits in another Bank folder, is hashed once on
its first pick; nothing is downloaded.

A download uses the Bank's Hugging Face downloader, which needs Python 3: it
installs a pinned `huggingface_hub` package from PyPI into Mercury's own folder
`~/.local/share/mercury-host/hf` and runs its `hf download`, pinned to the
repository revision and the one file. On macOS and Linux the download makes
that environment with the first `python3` on your PATH that can make a virtual
environment, started from `~/.local/share/mercury-host` in Python's isolated
mode, so no file in your project folder is taken for one of Python's own
modules; an environment already there that works is kept, and where no
`python3` on PATH can make one the download stops and says which Python failed
at `-m venv` and what it said. On Windows it uses the `python` on PATH. The
repository is
public, so Mercury hands the download none of the Hugging Face sign-ins it
stores, and runs it with Hugging Face's implicit token off, so a token in your
shell or in `hf`'s own login is not sent either. Escape, or a download still running after 12 hours,
stops it and every process it started, and then removes the part it wrote. Any
pick that downloads or checks a file removes the parts of Copyedit's files that
nothing has written for a minute, so a download still running in another window
keeps its part, and the room on the disk is measured after that.

Copyedit never changes which folder is your Bank. When that folder is on a
drive that is not connected, the question before a download says so and names
the folder the file would go to.

## The engine process

Engines run on llama.cpp's `llama-server`: Mercury's own built llama.cpp when
present, then `llama-server` on `PATH`, then Homebrew's. The humanizer needs
llama.cpp build 11335 or newer.

The server is started at the first `Copyedit` call of a session, so that call
waits for the file to load. It loads every layer onto the graphics processor
when the engine fits there whole (`--n-gpu-layers all`), as Mercury's engine
does; on a graphics card that holds at least half of it, llama.cpp splits the
layers between the card and the processor (`--fit on --fit-target`);
otherwise, and on a machine with no GPU, it runs on the CPU with
`-ngl 0 --no-repack`. It starts with no prompt cache (`--cache-ram 0`, where llama.cpp's default
would set 8 GiB aside): a draft tried again reuses the server's own checkpoint
of that part, and a new part is processed whole whatever a cache holds. It
listens on the loopback address only, on a free port that is never your local
model's, and Mercury reaches it directly: a proxy you have configured never
sees the request. When it starts the server, Mercury checks that the server
answering on that port is its own and serves the engine's file; before each
later draft it checks that this server is still running, and starts a fresh
one if it is not.

Each part goes with the prompt and sampling the humanizer's own guide gives,
with one change: an answer may run to twice the part's length in the engine's
tokens, at least 32 and at most 2,048, where the guide sends 2,048 for every
draft. An answer that reaches that length fails its try.

It is stopped after ten minutes without a call and when the session ends; the
next call starts it again. A server also ends by itself when the Mercury that
started it dies, and one that was left behind is stopped the next time an
engine starts or `/copyedit` opens in that project.

## When it cannot answer

Each refusal is one sentence that says what to do:

- Copyedit is off, or its engine is no longer one of the engines: open
  `/copyedit` and pick one.
- The engine's file is not downloaded, or is in the Bank unchecked: press
  Enter on its row in `/copyedit`.
- The engine does not fit this machine, or the memory free right now: pick a
  smaller engine, or close other apps and run it again. No engine is started
  and the text stays as written.
- macOS reports critical memory pressure: run it again when the pressure has
  eased.
- llama.cpp is not installed: install it (`brew install llama.cpp` on macOS,
  `winget install llama.cpp` on Windows).
- The installed llama.cpp is older than the engine needs: the sentence gives
  the build found and the build needed; update it.
- The engine stopped answering: run it again.
- The voice's file cannot be read: fix it, or clear it with
  `/copyedit voice off`.
- The voice's examples leave too little of the engine's window for the piece
  and its answer: the sentence says how many tokens to cut from them.

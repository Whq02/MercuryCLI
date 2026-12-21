# our own code against c: how much is the algorithm, how much is the compiler

R2, 20 dec 2026, 01:15 utc. main's compiler as of 79b31d962 (remote cache key d3d8f1c2…; later commits up to 1c1717de4 touch the heap and vector paths, not these loops). library/png.qk, library/zlib.qk, secure/shash256.qk as of 95c96e46a.
machine: the rented builder, AMD EPYC 7B13 (Zen 3), one core (taskset 124), gcc 13.3 -O2. x64 is timed. arm64 is read from `quick --target linux-arm64` beside aarch64-linux-gnu-gcc -O2 and not timed (no arm64 machine was allowed).
input: a busy 1512×982 frame (centre crop of a busy desktop screenshot, 5.94 MB RGBA), and the 4.46 MB of filtered rows ours makes from it.
the probes, the c twins, the ladder and the frame are in tmp/R2/language-speed (run.sh). ours and c agree on every result: the same token checksum, the same digest, and the same filtered rows byte for byte.

## the three loops (x64, best of three)

| loop | ours | c, same algorithm and layout | ours ÷ c | c with a better algorithm or layout |
|---|---|---|---|---|
| byte copy: `dst[i] = src.charCodeAt(i)`, 5.94 MB into an int[] | 35.9 ms (6.05 ns per byte) | 3.0 ms (0.50 ns) | 12x | 1.7 ms into bytes, not 8-byte ints |
| match search: squeeze's tokenizer (library/zlib.qk:466-561), chain 128, 4.46 MB | 1,439 ms | 353 ms | 4.1x | the whole deflate: zlib level 1 28 ms, fdeflate's coder 7.9 ms |
| sha-256 (secure/shash256.qk) of 4.46 MB | 41.96 ms (106 MB/s) | 27.1 ms | 1.55x | 15.3 ms plain u32 c; 2.6 ms OpenSSL on the CPU's SHA instructions |

work in the match search per busy frame: 607,433 positions searched, 58.0 million chain steps, 116.9 million bytes compared, 361.6 million string byte reads.
one sha round: ours 9.4 ns, c with the same algorithm 6.1 ns, plain u32 c 3.4 ns, the CPU's SHA instructions 0.59 ns.

## the busy screenshot, split

| | ours | c, our algorithm | c, today's algorithm (png 0.17.16 `Compression::Fast`, png.rs:14-20) |
|---|---|---|---|
| filter | ~109 ms: five filter sums for every byte (png.qk:227-246) | 26 ms | 4.5 ms: one Sub filter, RGBA |
| deflate | 1,413 ms: chain 128, nice 258, lazy up to 258 | 257 ms: zlib tuned to our numbers (good 32, lazy 258, nice 258, chain 128), 642,138 bytes beside our 642,144 | 10.5 ms: fdeflate 0.3.7, a fixed Huffman code for filtered rows, zero runs, no search |
| whole | 1,522 ms, 642 KB | 283 ms | 15 ms, 1.17 MB |

- the algorithm is about 19x (283 → 15 ms in c), the compiler about 5.4x (1,522 → 283 ms), together about 100x on this machine.
- the middle road: our five filters with fdeflate's coder take 26 + 7.9 = 34 ms in c and give 769 KB, a third smaller than today's PNG. zlib level 6 (chain 128, nice 128, good 8, lazy 16) gives 649 KB in 180 ms. zlib level 1 gives 847 KB in 28 ms.
- for A18's floor ("faster than c's zlib at its fast level"): on filtered rows, fdeflate's coder in c is 3.6x faster than zlib level 1 and 9% smaller.

## what quick emits

byte copy (copy.qk):
- x64 (0x1e4-0x230, and 0x1cc33 for the byte read): 20 instructions in the loop, and a call for every byte into a runtime read that runs 11 more, with its own two checks. arguments are pushed and taken off with `ret $0x10`. `i` and `n` stay in stack slots (`addq $1,0x8(%rsp)` on each pass). each store loads the list again through the `mut` pointer, tests the share count, tests the length and loads the data pointer again.
- arm64 (0x1e0-0x238): a 23-instruction loop with 9 loads, 2 stores and 4 conditional branches for each byte. the byte read is inline and `i` is in a register. `n` is loaded from the stack on each pass (`ldr x0, [sp, #64]`), and the byte is stored to the stack and loaded back around the possible copy-on-write call.
- gcc, both targets: 5 instructions (`ldrb; str; add; cmp; b.ne`).

match search, the inner compare `while (same < most && data.charCodeAt(from + same) == data.charCodeAt(at + same))`:
- x64: two calls for each byte compared (about 41 instructions). `same`, `from`, `at` and `most` are all in stack slots.
- arm64 (0x548-0x58c): 18 instructions for each byte, with two length loads and two bounds checks. the locals are in registers.
- gcc arm64: 7 instructions.
- c with every byte read made a call (register arguments) takes 778 ms, against 353 ms inline. the calls alone are 425 ms of our 1,086 ms gap. the stack slots and the stack arguments are most of the rest.

sha round, two rounds on each pass:
- x64: every local is in a stack slot (`let b = h1` is `mov 0x198(%rsp),%r11; mov %r11,0xc8(%rsp)`).
- arm64: 170 instructions for each two rounds (r ≥ 16), with 34 stack loads and 23 stack stores. the 16 schedule words and the temporaries do not fit the 17 kept registers (arm64.qk:204, :241). there are six `mov; movk; mul` for `* 0x100000001`, where gcc writes one `add x, x, x, lsl 32`. one slot is loaded twice in a row (`ldr x1, [sp, #768]; ldr x2, [sp, #768]`). `k[r >> 1]` is bounds-checked though `r < 64` proves it.
- gcc also spills: this algorithm keeps about 35 values live, which is why the gap is only 1.55x.

## the three compiler changes that buy the most

a ladder, measured: the copy loop exactly as quick emits it for x64, played again in assembly (tmp/R2/language-speed/ladder), then one change at a time. step one reproduces the probe (37.8 ms against 35.9 ms).

| step | ms for 5.94 MB | ns per byte |
|---|---|---|
| as quick emits it | 37.8 | 6.37 |
| + the byte read inline | 18.2 | 3.06 |
| + locals in registers | 8.9 | 1.50 |
| + checks done once before the loop | 3.0 | 0.51, the same as gcc |

1. **check once for each loop, not once for each access** (both targets; the biggest single step, and the one the Mac needs).
   - where a loop's index is bounded by a tested length (`i < n` with `n = src.length`; `same < most` with `most <= size - at`), drop the bounds check.
   - where nothing proves it, test the range once before the loop and run a body without checks (loop versioning). today every access is checked (LANGUAGE.md:150).
   - treat the copy-on-write share test and the header, length and data loads the same way: a list made unique stays unique in a loop that never shares it.
   - the vow checker already reasons through these tests ("whole numbers are reasoned through several tests together", LANGUAGE.md:172). today it uses them to refuse calls, not to drop checks.
   - buys: copy 8.9 → 3.0 ms on x64 (measured, 2.9x). on arm64 the copy loop goes from 23 to 5 instructions and the compare loop from 18 to 7. sha loses the `k[r >> 1]` check.
2. **inline the string byte read on x64, as arm64 already does.**
   - arm64fast.qk:29 and :55 inline `rt_search.code`. x64call.qk:68-71 inlines the list get and spot but not this read, so every `charCodeAt` on x64 is a call with pushed arguments.
   - buys: copy 37.8 → 18.2 ms (measured, 2.1x). match: 361.6 million calls a frame, worth at least 425 ms of its 1,086 ms gap.
3. **give locals and arguments registers on x64, and weight uses by loop depth on arm64.**
   - x64.qk:1029-1039 gives every local a stack slot and every call pushes its arguments. port the homes of arm64.qk:201-262 and pass arguments in rdi, rsi, rdx, rcx, r8 and r9.
   - on arm64 the loop-depth weights (arm64.qk:522-570) run only in functions with more than 20 slots (:222). smaller functions give a register only to a local with three or more uses written (:241), so the copy loop's bound stays on the stack. apply the weights to every function.
   - with this, multiply by a constant with shifts and adds (`x * 0x100000001` is `x + (x << 32)`), and keep a constant in a register across its loop.
   - buys: copy 18.2 → 8.9 ms (measured, 2.0x). sha 41.96 → toward 27.1 ms, the c time of the same algorithm. match: most of what the calls leave.

after all three, the c twins say the three loops should take 3.0 ms, 353 ms and 27.1 ms on x64 (ours now: 35.9, 1,439 and 41.96).

## beyond the compiler

- **library, the screenshot's algorithm**: one filter, or our five, with fdeflate's coding, instead of the 128-deep search. 283 → 15-34 ms in c (8-19x). the coder reads eight bytes at a time and finds zero runs with trailing-zero counts. to match it, the compiler must turn the `charCodeAt` reads that build one word (`zlib.word` does it with four, zlib.qk:193-201) into one load.
- **runtime, sha-256 on the CPU's own instructions**: SHA-NI on x64 (this EPYC has it), the SHA2 extension on every Apple silicon. 41.96 → 2.6 ms for 4.46 MB (16x). each round the gauge hashes the system text and the tool roster (requestGauge.qk:68-70 → :42-44), about 0.94 ms per 100 KB today on x64, after a `text.bytes()` that makes an 8-byte int for every byte.
- **language, a byte list**: `int[]` spends 8 bytes on each byte. the copy writes 47.5 MB for a 5.94 MB frame. in c that is 3.0 ms where bytes take 1.7 ms. the cost is the same for png's rows, zlib's window and output, and every `.bytes()`.

## so
- the screenshot is mostly the algorithm (19x) and then the compiler (5x). the fast level should be fdeflate's coder, not zlib level 1.
- sha-256 is mostly the missing CPU instruction: the compiler is 1.55x (41.96 → 27.1 ms), the algorithm 1.8x (→ 15.3 ms), the instruction 5.8x more (→ 2.6 ms).
- the general compiler gap is 4-12x on x64, where locals live in memory and string reads are calls. arm64 already reads bytes inline and keeps most locals in registers, so checks done once for each loop is what buys most on the Mac.
told A18 and B2 (20 dec).

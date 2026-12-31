# Quicksilver: memory

The program can use the memory of a value again when nothing holds the value. A name holds its value until the function returns or the name gets a new value. In a function that waits, the names of a block hold nothing after the end of the block: the program lets their values go at the next wait. If the block contains `await` or `screen.keys` as a full statement, the values stay, because a job can go back to that statement after a stop. The program keeps empty blocks for the next request. It returns an empty group of blocks to the system when no request used the group for 0.5 seconds to 1 second. The program does this while it works and while it waits. A value of 20 KiB or more has its own pages. The program returns the pages of a value of more than 128 KiB immediately.

When nothing holds a value of 20 KiB to 128 KiB, the program keeps its pages for the next request. It returns these pages to the system after a maximum of 1 second. When an `arena` call returns, the program keeps a maximum of 64 MB of the memory of that call for the next `arena` call. It returns the rest of that memory to the system. It also returns the memory that no `arena` call used for 0.5 seconds to 1 second.

A loop can run its `arena` calls on more than one core. Such a call uses the memory of its values again only after it took 1 MB of memory. A shorter call is faster because it does not record who holds a value.

When `jobs.cancel` or a fault stops a job, the program releases the values it tracked for the calls it leaves, including the call that stopped. A value still held by the caller or another job stays available. A `catch` can still leave some temporary values in memory when a call stops in the middle of an expression. A loop that catches the same fault on every turn can therefore keep using more memory.

## Memory limit

The program uses the first limit in this list:

1. The value of `QUICKSILVER_MEMORY` in the environment.
2. The last value that the program set with `memory.limit(bytes)`.
3. The physical memory of the machine.

The memory limit is for the memory that the main program holds. That memory does not include the memory of the `arena` calls that a loop runs at the same time.

Set `QUICKSILVER_MEMORY` to a whole number of bytes. You can add `K`, `M`, or `G` to the number. Each unit is 1024 times the unit before it. You can also use `KB`, `MB`, or `GB`, or `KiB`, `MiB`, or `GiB`, and you can put a space before the unit. The letters can be in lower case. Use `off` or `0` for no limit.

The program checks the setting when it needs more than the first `1 MiB` of memory. It also checks the setting when it reads or sets the memory limit. If the setting is not valid, the program shows the required format and stops with code `2`.

If a job cannot get memory, the job fails with `Fault`. The field `what` is `out of memory`. The field `at` gives the file and line. The program keeps the memory limit and can run other jobs.

If the main program needs more memory than the memory limit permits, it writes one line to standard error and stops with code `71`. Example:

```
out of memory: 128 MB in use, 127 MB more would pass its 200 MB limit; set QUICKSILVER_MEMORY=400MB to raise it
```

If the system cannot supply memory for the main program, the message is `out of memory`. The exit code is `71`.

## Memory functions

These functions use `memory`:

- `memory.limit()` gives the memory limit in bytes. The value `0` means no limit.
- `memory.limit(bytes)` sets the memory limit in bytes. Use `0` for no limit. If you set `QUICKSILVER_MEMORY`, the function has no effect.
- `memory.used()` gives the number of bytes that the main program holds from the system now. When the program returns memory, this number is smaller. The number does not include the memory of an operation that runs in a different thread: a file read, a file write, a connection, or one of the `arena` calls that a loop runs at the same time.

If a job sets a memory limit below the memory in use, the job fails and the old limit stays in effect. If the main program sets this limit, it stops with code `71`. Example:

```
out of memory: 73 MB in use is past its 10 MB limit; set QUICKSILVER_MEMORY=80MB to raise it
```

A negative memory limit stops the program with code `70` and the message `memory limit below 0`.

## Firmware pages

On `efi-x86-64`, `memory.used()` counts bytes in pages held from the firmware now. `memory.peak()` gives the largest such count since startup. Both use `memory`. They include the whole reserved stack, the heap (65,536 bytes at startup) and blocks from `system.memory`, each with its header and page rounding. They exclude the loaded image and the firmware framebuffer. Releasing a block lowers the current count, not the peak.

With the default stack and no other allocations the count starts at 327,680 bytes. That is reserved space, not the depth of the calls. Use `--stack BYTES` at build time to change the stack. The hosted memory limits and environment settings do not apply to this target.

## Machine memory

The function `shell.machine()` uses `shell`. It gives `{ cores, load, memory, free }`.

- `memory` is the physical memory of the machine in bytes. The value is `0` if the system does not supply this information.
- `free` is the memory in bytes that programs can get before the system moves other memory to disk. On macOS, this includes the pages of files and the purgeable pages. On Linux, the value is `MemAvailable`. On Windows, the value is the available physical memory.

LIBRARY.md tells you about `cores` and `load`.

## Process memory

The function `shell.usage(pid)` uses `shell`. It gives `{ resident, footprint, peak, worked }` for a process. It gives `null` if the process ended. On macOS and Windows, it also gives `null` if the process is for a different user.

- `resident` is the resident memory in bytes.
- `footprint` is the memory in bytes that the system charges to the process. This is the physical footprint on macOS and the commit charge on Windows. On Linux, this is the resident memory without the pages of files, plus the memory that the system moved to disk.
- `peak` is the largest number of bytes that the process held.
- `worked` is the processor time in milliseconds that the process used.

The function `shell.footprint(child)` uses `shell`. The value `child` is the handle that `shell.start` gives. The function gives the sum, in bytes, of the footprints of that command and of each process that it started. On Windows, these are the processes in the job of the command. On macOS and Linux, these are the processes in the group of the command, and their descendants. On Linux, memory that these processes share counts one time. It gives `0` after the command ended.

## Memory summary

Set `QK_CENSUS` to a path in the environment of a program. Then each process of the program appends a summary of its memory to the file `PATH.PID`, where `PID` is the number of the process. The process writes a summary one time each minute. It also writes one when its values of 20 KiB or more hold 256 MiB more than at the last summary. It writes only when it waits or calls an operation of the system, for example `screen.print` or `clock.now`. A path of 900 bytes or more gives no summary.

If a summary takes more than 6 seconds, the process waits 10 times that time before the next summary.

Example:

```
census 65 s: 4 values over 20 KiB live, 7 MB in them; the heap holds 60 MB; 48 MB in spans of small values, 47 MB of it live; 0 MB in arenas; the system counts 59 MB of its own, 60 MB resident with its files
by the first place outside the runtime that made them, most first:
  4096 KB in 1  main.qk:11
  2047 KB in 1  main.qk:10
  2047 KB in 2  main.qk:17
small values, by the places that opened a span for them:
  10 MB in 687, 10 MB live  main.qk:17
  10 MB in 672, 10 MB live  main.qk:9 < main.qk:23
arenas, by the places that took them:
kept, by who holds it, most first:
  40 MB, 21 MB alone  main.qk:3 rows
  23 MB, 4096 KB alone  main.qk:5 names
  12 MB  2 jobs in main.qk:15
  0 KB  by neither a door variable nor a job
the largest:
  4096 KB list   main.qk:11 < main.qk:9 < main.qk:23
  2047 KB list   main.qk:10 < main.qk:23
```

The first line gives the time in seconds since the process started to record its memory. Then it gives these numbers:

- The number of values of 20 KiB or more that the process holds, and their size.
- The memory that the main program holds from the system. This is the number that `memory.used()` gives.
- The memory in the groups of blocks for smaller values, and the part of that memory that is in use.
- The memory that `arena` calls hold.
- The `footprint` and the `resident` memory that `shell.usage` gives for the process.

The first line also gives the number of values that the process did not record, if that number is not zero.

The lines below the first line, but not the group `kept`, give the locations in the source that made the memory. Each location is a file and a line. The location of the caller follows `<`, to a maximum of 8 locations.

The first three groups of lines show a maximum of 20 locations each, largest first: for the values of 20 KiB or more, for the groups of blocks for smaller values, and for the memory of `arena` calls. The last group of lines shows a maximum of 60 values, largest first. Each of these lines gives the size of the value and one of the words `text`, `list` and `bytes`.

The group `kept` shows what keeps the memory in use, largest first, to a maximum of 20 lines. A line can give a variable that the source declares outside its functions. It can also give the number of jobs that run one function, and the location of that function. The last line of the group gives the memory that no variable and no job keeps.

The first size on a line is all the memory that the variable or the jobs can get to. If other variables or jobs can also get to a part of that memory, the line has a second size with the word `alone`. The second size is the memory that only this variable or these jobs keep. The program can use that memory again when they release it.

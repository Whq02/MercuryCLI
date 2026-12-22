# Quicksilver: memory

The program can use the memory of a value again when nothing holds the value. The program keeps empty blocks for the next request. When the program waits, it returns empty groups of blocks to the system. This occurs when the program waits for a job, and in `clock.sleep`, `screen.keys`, `network.receive`, `shell.run`, `shell.wait` and `shell.read`. When an `arena` call returns, the program keeps a maximum of 64 MB of the memory of that call for the next `arena` call. It returns the rest of that memory to the system.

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
- `memory.installed()` gives the physical memory of the machine in bytes. It gives `0` if the system does not supply this information.
- `memory.free()` gives the available physical memory in bytes. On macOS, this includes free pages and speculative pages. On Linux, the value is `MemAvailable`. On Windows, the value is the available physical memory.

If a job sets a memory limit below the memory in use, the job fails and the old limit stays in effect. If the main program sets this limit, it stops with code `71`. Example:

```
out of memory: 73 MB in use is past its 10 MB limit; set QUICKSILVER_MEMORY=80MB to raise it
```

A negative memory limit stops the program with code `70` and the message `memory limit below 0`.

## Process memory

The function `shell.usage(pid)` uses `shell`. It gives `{ resident, footprint, peak, started }` for a process. It gives `null` if the process ended. On macOS and Windows, it also gives `null` if the process is for a different user.

- `resident` is the resident memory in bytes.
- `footprint` is the memory in bytes that the system charges to the process. This is the physical footprint on macOS and the commit charge on Windows. On Linux, this is the resident memory without the pages of files, plus the memory that the system moved to disk.
- `peak` is the largest number of bytes that the process held.
- `started` is the start time in milliseconds since 1970.

## Memory summary

Set `QK_CENSUS` to a path in the environment of a program. Then each process of the program appends a summary of its memory to the file `PATH.PID`, where `PID` is the number of the process. The process writes a summary one time each minute. It also writes one when its values of 64 KiB or more hold 256 MiB more than at the last summary. It writes only when it waits or calls an operation of the system, for example `screen.print` or `clock.now`. A path of 900 bytes or more gives no summary.

Example:

```
census 0 s: 6 values over 64 KiB live, 389 MB in them; the heap holds 446 MB; 54 MB in spans of small values, 53 MB of it live; 0 MB in arenas; the system counts 441 MB of its own, 442 MB resident with its files; 1 not followed
by the first place outside the runtime that made them, most first:
  381 MB in 5  main.qk:20
  8191 KB in 1  main.qk:5
small values, by the places that opened a span for them:
  54 MB in 3473, 53 MB live  main.qk:5 < main.qk:17
arenas, by the places that took them:
the largest:
  78125 KB list   main.qk:20
  8191 KB list   main.qk:5 < main.qk:17
```

The first line gives the time in seconds since the process started to record its memory. Then it gives these numbers:

- The number of values of 64 KiB or more that the process holds, and their size.
- The memory that the main program holds from the system. This is the number that `memory.used()` gives.
- The memory in the groups of blocks for smaller values, and the part of that memory that is in use.
- The memory that `arena` calls hold.
- The `footprint` and the `resident` memory that `shell.usage` gives for the process.

The first line also gives the number of values that the process did not record, if that number is not zero.

The lines below the first line give the locations in the source that made the memory. Each location is a file and a line. The location of the caller follows `<`, to a maximum of 8 locations.

The first three groups of lines show a maximum of 20 locations each, largest first: for the values of 64 KiB or more, for the groups of blocks for smaller values, and for the memory of `arena` calls. The last group of lines shows a maximum of 60 values, largest first. Each of these lines gives the size of the value and one of the words `text`, `list` and `bytes`.

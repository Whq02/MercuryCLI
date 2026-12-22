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

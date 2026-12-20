# Quicksilver: memory

The program can use the memory of a value again when nothing holds the value. The program keeps empty blocks for the next request. When the program waits for work, it returns empty groups of blocks to the system.

## Memory limit

The program uses the first limit in this list:

1. The value of `QUICKSILVER_MEMORY` in the environment.
2. The last value that the program set with `memory.limit(bytes)`.
3. The physical memory of the machine.

Set `QUICKSILVER_MEMORY` to a whole number of bytes. You can add `K`, `M`, or `G` to the number. Each unit is 1024 times the unit before it. You can also use `KB`, `MB`, or `GB`. The letters can be in lower case. Use `off` or `0` for no limit.

The program checks the setting when it needs more than the first `1 MiB` of memory. It also checks the setting when it reads or sets the memory limit. If the setting is not valid, the program shows the required format and stops with code `2`.

If a job cannot get memory, the job fails with `Fault`. The field `what` is `out of memory`. The field `at` gives the file and line. The program keeps the memory limit and can run other jobs.

If the main program needs more memory than the limit permits, it writes one line to standard error and stops with code `71`. Example:

```
out of memory: 128 MB in use, 127 MB more would pass its 200 MB limit; set QUICKSILVER_MEMORY=400MB to raise it
```

If the system cannot supply memory for the main program, the message is `out of memory`. The exit code is `71`.

## Memory functions

These functions use `memory`:

- `memory.limit()` gives the memory limit in bytes. The value `0` means no limit.
- `memory.limit(bytes)` sets the memory limit in bytes. Use `0` for no limit. If you set `QUICKSILVER_MEMORY`, the function has no effect.
- `memory.used()` gives the number of bytes that the program holds from the system now. When the program returns memory, this number is smaller.
- `memory.installed()` gives the physical memory of the machine in bytes. It gives `0` if the system does not supply this information.
- `memory.free()` gives the available physical memory in bytes. On macOS, this includes free pages and speculative pages. On Linux, the value is `MemAvailable`. On Windows, the value is the available physical memory.

If a job sets a limit below the memory in use, the job fails and the old limit stays in effect. If the main program sets this limit, it stops with code `71`. Example:

```
out of memory: 73 MB in use is past its 10 MB limit; set QUICKSILVER_MEMORY=80MB to raise it
```

A negative memory limit stops the program with code `70` and the message `memory limit below 0`.

## Process memory

The function `shell.usage(pid)` uses `shell`. It gives `{ resident, footprint, peak, started }` for a process of the current user. It gives `null` if the process ended or the process is for a different user.

- `resident` is the resident memory in bytes.
- `footprint` is the memory in bytes that the system charges to the process. This is the physical footprint on macOS, the resident memory on Linux, and the commit charge on Windows.
- `peak` is the largest number of bytes that the process held.
- `started` is the start time in milliseconds since 1970.

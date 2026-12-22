# Where today's Mercury went

One line for each file of today's Mercury (`src/...`), in the list of its area, saying where it went:

    src/a/b.ts -> mercury/a/b.qk
    src/a/c.ts -> mercury/a/b.qk (folded)
    src/a/d.tsx -> not needed: the screen library draws this
    src/a/e.ts -> mercury/a/e.qk (NotYet inside)

A file with no line is not ported yet. Add lines at the end; the lists merge by union.

The MacBook's rest measure of SUBMIT 18, rerun 3, from the field channel's field/results/QUICKSILVER-REAL-USER-AIR.md at field commit c08db0f9f (2026-12-20 22:59 UTC), lines 399 to 403:

- **Rerun 3 (22:59:15Z, TIP 39r233, build 25d89cdbf, which includes de5adf44b): PASS. Ours at rest uses 1.32% of a core, today's 2.22%, with a language server up in each.**
  - Like Row 5: ours in a pty in `~/qs-work/humanize`, today's 1.1.10 on the throwaway home in its copy. No other window of either product was open, and ours' daemon was fresh at this build. In each, one turn read `src/humanize/filesize.py`. That started no language server in either, so a second turn used `LspRead` (documentSymbol, 14 symbols in both). That started pyright in each: ours' under `~/.quicksilver/vendor/pyright/1.1.414`, today's under its own `vendor/pyright`. Then both stayed idle side by side from 22:48:15.
  - CPU used in the 60 s from 22:58:15: ours 0.79 s (1.32%), today's 1.33 s (2.22%).
  - Ours by process: the window 0.93%, the daemon 0.20%, the runner 0.17%, the language server 0.02%, the grammar host and the second runner 0.00%. Today's: the window 1.93%, the runner 0.13%, the daemon 0.13%, the language server 0.02%.
  - Against rerun 2 (19:45), ours' window fell from 5.4% to 0.93%, the runner from 1.9% to 0.17% and the daemon from 1.1% to 0.20%.

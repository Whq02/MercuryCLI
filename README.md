# Mercury 2.0 research preview

![Mercury 2.0 in a terminal: a syntax search and an edit](report/media/mercury-2.0-preview.gif)

This branch is a research preview of Mercury 2.0. Mercury 2.0 uses a new foundation named Quicksilver. Quicksilver is a programming language that agents write. It has its own compiler and runtime. This repository contains all of Quicksilver.

Over five days, I managed ~2,000 agents. Those agents made more than 9,600 commits.

I measured Mercury 2.0 and Mercury 1.1 on the same machine:

- First screen: 27 ms for Mercury 2.0, 960 ms for Mercury 1.1.
- Memory with five additional active agents, at most: 37.5 MB for Mercury 2.0, 903 MB for Mercury 1.1.

The report in this branch gives the method and data for each value: [report/report.md](report/report.md). This branch is a preview. Install Mercury 1.1 for your work.

## Install the preview

1. Get this branch: `git clone --depth 1 --branch research-preview https://github.com/Whq02/MercuryCLI.git`
2. Go into the folder: `cd MercuryCLI`
3. Build Mercury 2.0. On macOS and Linux, use `./build`. On Windows, use `build.cmd`.
4. Start Mercury 2.0. On macOS and Linux, use `.mercury/bin/quicksilver`. On Windows, use `.mercury\bin\quicksilver.exe`.

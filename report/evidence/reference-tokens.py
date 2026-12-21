#!/usr/bin/env python3
"""reference-tokens.py COMMIT: the size of the language reference in tokens (tiktoken, o200k_base).
Run it in a clone of the repository."""
import subprocess, sys
import tiktoken

commit = sys.argv[1] if len(sys.argv) > 1 else "61c4abfa3"
table = tiktoken.get_encoding("o200k_base")
total = 0
for name in ("LANGUAGE.md", "LIBRARY.md"):
    text = subprocess.run(["git", "show", commit + ":" + name], capture_output=True, text=True, check=True).stdout
    tokens = len(table.encode(text))
    total += tokens
    print("%s at %s: %d bytes, %d tokens" % (name, commit, len(text.encode()), tokens))
print("the reference: %d tokens" % total)

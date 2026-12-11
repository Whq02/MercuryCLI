import os
import sys


def skip_on_windows(proof, reason):
    if sys.platform == "win32":
        line = "%s (%s): %s" % (proof, sys.platform, " ".join(reason.split()))
        print("__SUITE_SKIPPED " + line, flush=True)
        note = os.environ.get("MERCURY_SUITE_SKIP_NOTE")
        if note:
            with open(note, "a", encoding="utf-8", newline="\n") as out:
                out.write("whole\t%s\n" % line)
        sys.exit(0)

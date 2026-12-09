import sys


def skip_on_windows(proof, reason):
    if sys.platform == "win32":
        print("__SUITE_SKIPPED %s (%s): %s" % (proof, sys.platform, reason), flush=True)
        sys.exit(0)

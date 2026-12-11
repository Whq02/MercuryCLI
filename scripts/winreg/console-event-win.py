import ctypes
import sys
import threading

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
HANDLER_ROUTINE = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_uint)
pid, event = int(sys.argv[1]), int(sys.argv[2])
heard = threading.Event()


def hear(raised):
    if raised == event:
        heard.set()
    return 1


handler = HANDLER_ROUTINE(hear)
kernel32.FreeConsole()
if not kernel32.AttachConsole(pid):
    sys.exit("AttachConsole(%d) failed with Windows error %d" % (pid, ctypes.get_last_error()))
if not kernel32.SetConsoleCtrlHandler(handler, True):
    sys.exit("SetConsoleCtrlHandler failed with Windows error %d" % ctypes.get_last_error())
if not kernel32.GenerateConsoleCtrlEvent(event, 0):
    sys.exit("GenerateConsoleCtrlEvent(%d) failed with Windows error %d" % (event, ctypes.get_last_error()))
if not heard.wait(5):
    sys.exit("event %d was raised on the console of pid %d but never reached its own sender there" % (event, pid))

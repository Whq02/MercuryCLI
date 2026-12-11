import asyncio
import json
import sys
from mercury_cli_sdk import MercuryExitError, connect, run, run_sync

CASES = json.load(sys.stdin)
failures = []


def check(name, body):
    try:
        body()
        print('PASS Python', name, flush=True)
    except Exception as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


def fake(line):
    return [sys.executable, '-c', f'import sys\nsys.stderr.write({line + chr(10)!r})\nsys.exit(127)']


async def said(start):
    try: await start()
    except MercuryExitError as error:
        assert error.exit is not None and error.exit.code == 127, error.exit
        return str(error)
    raise AssertionError('a command that exits 127 raised nothing')


def the_words():
    async def outcome_of(mercury):
        task = await run('x', mercury=mercury)
        await task.outcome
    async def main():
        for case in CASES:
            for door, start in (('run', lambda: outcome_of(fake(case['line']))), ('runner', lambda: connect(mercury=fake(case['line'])))):
                words = await said(start)
                assert words == case[door], f'{door}: {words}'
    asyncio.run(main())
    try: run_sync('x', mercury=fake(CASES[0]['line']))
    except MercuryExitError as error: assert str(error) == CASES[0]['run'], error
    else: raise AssertionError('run_sync returned from a command that exits 127')


check('a start that fails for want of the libatomic library names the package to install, on run, connect and run_sync, and another loader line is left as it came', the_words)
if failures: sys.exit(1)

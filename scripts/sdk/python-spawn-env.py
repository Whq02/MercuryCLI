import asyncio
import os
import sys
from mercury_cli_sdk import MercurySpawnError, connect, run, run_sync

ABSENT = 'mercury-sdk-no-such-binary-proof'
INSTALL = 'install Mercury CLI from https://mercury-cli.ai'
NO_PATH = f"the env option replaces the child's environment and the one given has no PATH to find {ABSENT} on: merge the host's, env={{**os.environ, 'MY_VAR': '1'}}"
failures = []


def check(name, body):
    try:
        body()
        print('PASS Python', name, flush=True)
    except Exception as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


def words_of(start):
    async def main():
        try: await start()
        except MercurySpawnError as error: return str(error)
        raise AssertionError('the start of a command that does not exist raised nothing')
    return asyncio.run(main())


def an_env_with_no_path():
    for start in (lambda: run('x', mercury=ABSENT, env={'MY_VAR': '1'}), lambda: connect(mercury=ABSENT, env={'MY_VAR': '1'}), lambda: run('x', mercury=ABSENT, env={'MY_VAR': '1', 'PATH': ''})):
        words = words_of(start)
        assert NO_PATH in words and INSTALL not in words, words
    try: run_sync('x', mercury=ABSENT, env={'MY_VAR': '1'})
    except MercurySpawnError as error: assert NO_PATH in str(error), error
    else: raise AssertionError('run_sync started a command that does not exist')


def an_env_with_a_path_or_none_given():
    for start in (lambda: run('x', mercury=ABSENT), lambda: run('x', mercury=ABSENT, env={**os.environ, 'MY_VAR': '1'}), lambda: connect(mercury=ABSENT, env={**os.environ, 'MY_VAR': '1'}), lambda: run('x', mercury=os.path.join(os.getcwd(), ABSENT), env={'MY_VAR': '1'})):
        words = words_of(start)
        assert INSTALL in words and 'env option' not in words, words


check('a command that is not found under an env with no PATH is reported as that: the env option and how to keep the host\'s', an_env_with_no_path)
check('a command that is not found with no env given, with the host\'s PATH kept, or named by its path is reported as not installed', an_env_with_a_path_or_none_given)
if failures: sys.exit(1)

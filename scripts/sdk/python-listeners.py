import asyncio
import json
import logging
import sys
import warnings
from mercury_cli_sdk import MercuryError, MercuryExitError, connect, run
from mercury_cli_sdk.testing import fixture_outcome_row, fixture_session_row, start_fixture_server

ENVELOPE = {'seq': 2, 'timestamp': '2000-01-01T00:00:00.000Z', 'session_id': 'fixture-session'}
TEXT = {**ENVELOPE, 'type': 'text', 'message_id': 'fixture-message', 'block': 0, 'text': 'A whole text row.'}
INIT = {'protocol': 1, 'runner': {'version': 'fixture', 'pid': 1}, 'session_id': 's'}
failures = []
logged = []


class Logged(logging.Handler):
    def emit(self, record): logged.append(f'{record.getMessage()}{": " + str(record.exc_info[1]) if record.exc_info else ""}')


logging.getLogger('mercury_cli_sdk').addHandler(Logged())
logging.getLogger('mercury_cli_sdk').propagate = False


def check(name, body):
    logged.clear()
    try:
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter('always')
            asyncio.run(asyncio.wait_for(body(), 8))
        never = [str(warning.message) for warning in caught if 'never awaited' in str(warning.message)]
        assert never == [], f'a coroutine a listener returned was never awaited: {never}'
        print('PASS Python', name, flush=True)
    except (Exception, asyncio.CancelledError) as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


async def settled(awaitable):
    try: return await awaitable
    except Exception as error: return error


def slowly(lines, then_after, last):
    return [sys.executable, '-u', '-c', f'import time\nfor line in {[json.dumps(line) for line in lines]!r}: print(line, flush=True)\ntime.sleep({then_after})\nprint({json.dumps(last)!r}, flush=True)']


async def later(_):
    await asyncio.sleep(0)
    raise ValueError('boom')


async def an_async_listener_on_a_run():
    ran = []
    async def calm(row):
        await asyncio.sleep(0)
        ran.append(row['type'])
    task = await run('x', mercury=slowly([fixture_session_row(), TEXT], 0.05, fixture_outcome_row(answer='ok')))
    task.on('text', calm)
    assert (await task.outcome).get('status') == 'completed'
    assert ran == ['text'], f'the body of the async listener ran {len(ran)} times'
    task = await run('x', mercury=slowly([fixture_session_row(), TEXT], 2, fixture_outcome_row(answer='ok')))
    task.on('text', later)
    error = await settled(task.outcome)
    assert type(error) is MercuryError and str(error) == 'a listener for text raised ValueError: boom', repr(error)
    assert isinstance(error.__cause__, ValueError) and task.error is error
    await task.exit


async def an_async_listener_on_a_session():
    turn = {**ENVELOPE, 'type': 'turn', 'state': 'started', 'turn_id': fixture_outcome_row()['turn_id']}
    methods = {'initialize': [{'result': INIT}], 'queue/add': [{'result': {'accepted': True}, 'after': [{'jsonrpc': '2.0', 'method': 'row', 'params': turn}, {'jsonrpc': '2.0', 'method': 'row', 'params': TEXT}]}]}
    async with await start_fixture_server({'methods': methods}) as fixture:
        session = await connect(mercury=fixture.mercury)
        seen = []
        session.on('text', later)
        session.on('error', seen.append)
        error = await settled(session.prompt('x', timeout=5))
        assert type(error) is MercuryError and str(error) == 'a listener for text raised ValueError: boom' and isinstance(error.__cause__, ValueError), repr(error)
        assert seen == [error], seen
        assert await settled(session.facts()) is error
        await session.close()


async def an_async_listener_beside_the_rows():
    async def late(_):
        await asyncio.sleep(0.15)
        raise ValueError('late')
    rows = f'import sys\nsys.stderr.write("a warning line\\n")\nprint({json.dumps(fixture_session_row())!r})\nprint({json.dumps(fixture_outcome_row(answer="ok"))!r})'
    task = await run('x', mercury=[sys.executable, '-c', rows], on_stderr=later)
    task.on('stderr', later)
    task.on('end', later)
    task.on('outcome', late)
    assert (await task.outcome).get('status') == 'completed'
    assert (await task.exit).code == 0
    broken = await run('x', mercury=[sys.executable, '-c', 'raise SystemExit(3)'])
    broken.on('error', later)
    assert isinstance(await settled(broken.outcome), MercuryExitError)
    await asyncio.sleep(0.25)
    for words in ('a listener for stderr raised: boom', 'a listener for end raised: boom', 'a listener for error raised: boom', 'a listener for outcome raised ValueError: late'):
        assert words in logged, f'nothing logged reads "{words}": {logged}'
    assert logged.count('a listener for stderr raised: boom') == 2, logged


check('an async def row listener is run, and one that raises ends that run with the MercuryError a plain listener gives', an_async_listener_on_a_run)
check('an async def row listener that raises ends that session: the prompt, the error event and the next request carry the same MercuryError', an_async_listener_on_a_session)
check('an async def stderr, end or error listener that raises, and one that raises after its run has ended, is logged', an_async_listener_beside_the_rows)
if failures: sys.exit(1)

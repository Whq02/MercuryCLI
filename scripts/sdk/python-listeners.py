import asyncio
import json
import logging
import sys
import warnings
from mercury_cli_sdk import MercuryError, MercuryExitError, client, connect, connect_sync, run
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
            started = body()
            if asyncio.iscoroutine(started): asyncio.run(asyncio.wait_for(started, 8))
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


class Awaited:
    def __init__(self, ran, fails=False):
        self.ran, self.fails = ran, fails

    def __await__(self):
        yield from asyncio.sleep(0).__await__()
        self.ran.append('awaited')
        if self.fails: raise ValueError('boom')


async def an_awaitable_that_is_no_coroutine():
    ran = []
    task = await run('x', mercury=slowly([fixture_session_row(), TEXT], 0.05, fixture_outcome_row(answer='ok')))
    task.on('text', lambda row: Awaited(ran))
    assert (await task.outcome).get('status') == 'completed'
    assert ran == ['awaited'], f'an object with __await__ that a listener returned was run {len(ran)} times'
    task = await run('x', mercury=slowly([fixture_session_row(), TEXT], 2, fixture_outcome_row(answer='ok')))
    task.on('text', lambda row: Awaited(ran, fails=True))
    error = await settled(task.outcome)
    assert type(error) is MercuryError and str(error) == 'a listener for text raised ValueError: boom', repr(error)
    await task.exit


async def a_task_the_listener_started_itself():
    saved = []
    async def save(row):
        await asyncio.sleep(0)
        raise ValueError('the save failed')
    task = await run('x', mercury=slowly([fixture_session_row(), TEXT], 0.2, fixture_outcome_row(answer='ok')))
    task.on('text', lambda row: saved.append(asyncio.ensure_future(save(row))) or saved[-1])
    assert (await task.outcome).get('status') == 'completed', 'a task the listener started and returned ended the run'
    assert len(saved) == 1 and isinstance(saved[0].exception(), ValueError)
    await task.exit


async def a_listener_still_running_at_the_end():
    finished = []
    async def slow(row):
        await asyncio.sleep(0.4)
        finished.append(row['type'])
    rows = f'print({json.dumps(fixture_session_row())!r})\nprint({json.dumps(fixture_outcome_row(answer="ok"))!r})'
    async with await run('x', mercury=[sys.executable, '-c', rows]) as task:
        task.on('outcome', slow)
        assert (await task.outcome).get('status') == 'completed'
    assert finished == ['outcome'], f'close() did not wait for the async listener: it finished {len(finished)} times'
    assert logged == [], logged


async def a_listener_that_never_ends():
    async def endless(_):
        await asyncio.sleep(600)
    closes = []
    rows = f'print({json.dumps(fixture_session_row())!r})\nprint({json.dumps(fixture_outcome_row(answer="ok"))!r})'
    grace, client.LISTENER_GRACE = client.LISTENER_GRACE, 0.2
    try:
        task = await run('x', mercury=[sys.executable, '-c', rows])
        task.on('session', endless)
        task.on('outcome', lambda row: closes.append(asyncio.ensure_future(task.close())) or None)
        assert (await task.outcome).get('status') == 'completed'
        started = asyncio.get_running_loop().time()
        await task.close()
        assert asyncio.get_running_loop().time() - started < 2, 'close() waited on a listener that never ends'
        await asyncio.wait_for(closes[0], 2)
        def calls(mercury):
            with connect_sync(mercury=mercury) as session:
                session.on('row', endless)
                session.send_prompt('x')
        async with await start_fixture_server({'methods': {'initialize': [{'result': INIT}], 'queue/add': [{'result': {'accepted': True}, 'after': [{'jsonrpc': '2.0', 'method': 'row', 'params': TEXT}]}]}}) as fixture:
            began = asyncio.get_running_loop().time()
            await asyncio.to_thread(calls, fixture.mercury)
            assert asyncio.get_running_loop().time() - began < 4, 'closing a synchronous session waited on a listener that never ends'
    finally: client.LISTENER_GRACE = grace
    assert logged.count('a listener for session was cancelled before it finished') == 1 and logged.count('a listener for row was cancelled before it finished') == 1, logged


def a_listener_cut_by_the_end_of_the_loop():
    async def endless(_):
        await asyncio.sleep(60)
    async def main():
        rows = f'print({json.dumps(fixture_session_row())!r})\nprint({json.dumps(fixture_outcome_row(answer="ok"))!r})'
        task = await run('x', mercury=[sys.executable, '-c', rows])
        task.on('outcome', endless)
        assert (await task.outcome).get('status') == 'completed'
        await task.exit
    asyncio.run(asyncio.wait_for(main(), 8))
    assert logged == ['a listener for outcome was cancelled before it finished'], logged


check('an async def row listener is run, and one that raises ends that run with the MercuryError a plain listener gives', an_async_listener_on_a_run)
check('an awaitable a listener returns that is neither a coroutine nor a future is run, and one that raises ends the run', an_awaitable_that_is_no_coroutine)
check('a task a plain listener started and returned is the caller\'s own: its failure does not end the run', a_task_the_listener_started_itself)
check('close() waits for an async listener that is still running', a_listener_still_running_at_the_end)
check('a listener that never ends holds close() no longer than the grace, on a run, from a listener that closes its own run, and on a synchronous session, and is logged', a_listener_that_never_ends)
check('an async listener the end of the event loop cuts is logged', a_listener_cut_by_the_end_of_the_loop)
check('an async def row listener that raises ends that session: the prompt, the error event and the next request carry the same MercuryError', an_async_listener_on_a_session)
check('an async def stderr, end or error listener that raises, and one that raises after its run has ended, is logged', an_async_listener_beside_the_rows)
if failures: sys.exit(1)

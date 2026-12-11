import asyncio
import gc
import json
import logging
import os
import signal
import sys
import time
from unittest.mock import patch
from mercury_cli_sdk import METHODS, MercuryError, MercuryExitError, MercuryOutcomeError, MercuryTimeoutError, MercuryWireError, assert_completed, connect, connect_sync, prewarm, run, run_sync
from mercury_cli_sdk.testing import fixture_session_row, fixture_turn, start_fixture_server

WINDOWS = os.name == 'nt'
failures = []


def mercury(scenario):
    return ['node', sys.argv[1], scenario]


async def expect(awaitable, error_type):
    try:
        await awaitable
    except error_type as error:
        return error
    raise AssertionError(f'{error_type.__name__} expected')


def cut_exit(error, door):
    return isinstance(error, MercuryExitError) and error.door == door and str(error).endswith('the last stdout line was cut off') and (WINDOWS or error.exit.signal == 'SIGKILL')


def broken(_value):
    raise KeyError('txt')


async def check(name, body):
    try:
        await asyncio.wait_for(body(), 40)
        print('PASS Python', name, flush=True)
    except (Exception, asyncio.CancelledError) as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


async def cut_run():
    task = await run('x', mercury=mercury('cut-run'))
    rows = []
    async def read():
        async for row in task: rows.append(row['type'])
    error = await expect(read(), MercuryError)
    assert cut_exit(error, 'run'), repr(error)
    assert cut_exit(await expect(task.outcome, MercuryError), 'run')
    assert rows == ['session'], rows
    whole = await run('x', mercury=mercury('whole-run'))
    assert (await whole.outcome).get('answer') == 'ok'


async def cut_runner():
    async with await connect(mercury=mercury('cut-runner')) as session:
        error = await expect(session.facts(), MercuryError)
        assert cut_exit(error, 'runner'), repr(error)


async def cut_alive():
    task = await run('x', mercury=mercury('cut-alive-run'))
    try:
        error = await asyncio.wait_for(expect(task.outcome, MercuryError), 4)
        assert isinstance(error, MercuryExitError) and error.door == 'run' and error.exit.signal == 'SIGTERM' and str(error).endswith('the last stdout line was cut off'), repr(error)
        assert (await asyncio.wait_for(task.exit, 2)).signal == 'SIGTERM' and task.child.returncode is not None
    finally: task.kill()


async def after_outcome():
    task = await run('x', mercury=mercury('after-outcome-run'))
    assert (await asyncio.wait_for(task.outcome, 10)).get('answer') == 'ok'
    assert (await asyncio.wait_for(task.exit, 10)).code == 0


async def cancelled_waits():
    task = await run('x', mercury=mercury('late-run'))
    async def wait(name): return await getattr(task, name)
    waiters = [asyncio.create_task(wait(name)) for name in ('session', 'outcome', 'exit')]
    await asyncio.sleep(0.05)
    for waiter in waiters: waiter.cancel()
    assert all(isinstance(result, asyncio.CancelledError) for result in await asyncio.gather(*waiters, return_exceptions=True))
    await expect(asyncio.wait_for(task.outcome, 0.05), asyncio.TimeoutError)
    assert (await asyncio.wait_for(task.session, 10))['type'] == 'session'
    assert (await asyncio.wait_for(task.outcome, 10))['status'] == 'completed'
    assert (await asyncio.wait_for(task.exit, 10)).code == 0
    await asyncio.wait_for(task.close(), 3)
    assert [row['type'] async for row in task] == ['session', 'outcome']


async def shared_waits():
    names = ('session', 'outcome', 'exit')
    task = await run('x', mercury=mercury('late-run'))
    async def watch(handle, name): return await getattr(handle, name)
    watchers = [asyncio.create_task(watch(task, name)) for name in names]
    seen = []
    async def listen(): task.outcome.add_done_callback(lambda done: seen.append(done.result()['status']))
    await asyncio.create_task(listen())
    gc.collect()
    for name in names: await expect(asyncio.wait_for(getattr(task, name), 0), asyncio.TimeoutError)
    session, outcome, exit = await asyncio.wait_for(asyncio.gather(*watchers), 10)
    assert session['type'] == 'session' and outcome['status'] == 'completed' and exit.code == 0 and seen == ['completed'], (session, outcome, exit, seen)
    assert task.outcome is task.outcome and (await task.outcome)['status'] == 'completed'
    hosted = await connect(mercury=mercury('closing'))
    watching = asyncio.create_task(watch(hosted, 'exit'))
    await asyncio.sleep(0)
    await expect(asyncio.wait_for(hosted.exit, 0), asyncio.TimeoutError)
    await asyncio.wait_for(hosted.close(), 8)
    assert (await asyncio.wait_for(watching, 5)).code == 0


async def session_exit_wait():
    session = await connect(mercury=mercury('closing'))
    await expect(asyncio.wait_for(session.exit, 0.05), asyncio.TimeoutError)
    await asyncio.wait_for(session.close(), 8)
    assert (await asyncio.wait_for(session.exit, 5)).code == 0


async def ctrl_c():
    program = "import sys\nfrom mercury_cli_sdk import run_sync\ntry: run_sync('x', mercury=['node', sys.argv[1], 'hang-run'], on_stderr=lambda chunk: print('READY', flush=True))\nexcept KeyboardInterrupt: print('INTERRUPTED', flush=True)\n"
    child = await asyncio.create_subprocess_exec(sys.executable, '-c', program, sys.argv[1], stdout=asyncio.subprocess.PIPE, start_new_session=True)
    assert child.stdout is not None
    try:
        assert (await asyncio.wait_for(child.stdout.readline(), 15)).strip() == b'READY'
        os.killpg(child.pid, signal.SIGINT)
        assert b'INTERRUPTED' in await asyncio.wait_for(child.stdout.read(), 8)
        await asyncio.wait_for(child.wait(), 5)
    finally:
        if child.returncode is None: os.killpg(child.pid, signal.SIGKILL)


async def listener_errors():
    task = await run('x', mercury=mercury('text-run'))
    task.on('text', broken)
    error = await expect(task.outcome, MercuryError)
    assert not isinstance(error, MercuryWireError) and isinstance(error.__cause__, KeyError) and 'a listener for text raised KeyError' in str(error), repr(error)
    async with await connect(mercury=mercury('row-runner')) as session:
        session.on('outcome', broken)
        error = await expect(session.prompt('x', timeout=10), MercuryError)
        assert not isinstance(error, MercuryWireError) and isinstance(error.__cause__, KeyError) and 'a listener for outcome raised KeyError' in str(error), repr(error)


async def typed_listener_errors():
    task = await run('x', mercury=mercury('failed-run'))
    task.on('outcome', assert_completed)
    error = await expect(task.outcome, MercuryError)
    assert type(error) is MercuryOutcomeError and error.outcome['status'] == 'failed' and error.__cause__ is None, repr(error)
    async with await connect(mercury=mercury('row-runner')) as session:
        def typed(row): raise MercuryOutcomeError(row)
        session.on('outcome', typed)
        error = await expect(session.prompt('x', timeout=10), MercuryError)
        assert type(error) is MercuryOutcomeError and error.outcome['status'] == 'completed' and error.__cause__ is None, repr(error)


async def side_channel_errors():
    records = []
    class Capture(logging.Handler):
        def emit(self, record): records.append(record)
    logger = logging.getLogger('mercury_cli_sdk')
    handler = Capture()
    logger.addHandler(handler)
    logger.propagate = False
    try:
        task = await run('x', mercury=mercury('stderr-run'), on_stderr=broken)
        task.on('stderr', broken)
        task.on('end', broken)
        outcome = await asyncio.wait_for(asyncio.shield(task.outcome), 5)
        assert outcome['status'] == 'completed' and 'a warning line' in task.stderr
        assert (await asyncio.wait_for(task.exit, 5)).code == 0
        failed = await run('x', mercury=mercury('cut-run'))
        failed.on('error', broken)
        await expect(asyncio.wait_for(asyncio.shield(failed.outcome), 5), MercuryError)
        assert (await asyncio.wait_for(failed.exit, 5)).code != 0
        logged = [record for record in records if record.exc_info and isinstance(record.exc_info[1], KeyError)]
        assert len(logged) == 4, [record.getMessage() for record in records]
    finally:
        logger.removeHandler(handler)
        logger.propagate = True


async def shared_iteration():
    task = await run('x', mercury=mercury('text-run'))
    async def read(): return [row['type'] async for row in task]
    first, second = await asyncio.wait_for(asyncio.gather(read(), read()), 8)
    assert sorted(first + second) == ['outcome', 'session', 'text'], (first, second)
    assert [row['type'] async for row in task] == []
    failed = await run('x', mercury=mercury('cut-run'))
    async def fail(): return await expect(read_all(failed), MercuryExitError)
    async def read_all(handle): return [row['type'] async for row in handle]
    assert all(isinstance(error, MercuryExitError) for error in await asyncio.wait_for(asyncio.gather(fail(), fail()), 8))


async def calls_while(wait):
    calls = 0
    def count(_frame, event, _arg):
        nonlocal calls
        if event in ('call', 'c_call'): calls += 1
    sys.setprofile(count)
    try: await wait()
    finally: sys.setprofile(None)
    return calls


async def unread_rows():
    session_row = fixture_session_row(seq=1)
    deltas = [{'type': 'text_delta', 'seq': seq, 'timestamp': '2000-01-01T00:00:00.000Z', 'session_id': session_row['session_id'], 'message_id': 'm1', 'block': 0, 'text': 'd'} for seq in range(2, 402)]
    rows = [session_row, *deltas, fixture_turn({'seq': 402})[1]]
    kept = {None: list(range(1, 403)), 200: [1, *range(204, 403)]}
    sent = [{'jsonrpc': '2.0', 'method': 'row', 'params': row} for row in rows]
    init = {'result': {'protocol': 1, 'runner': {'version': 'fixture', 'pid': 1}, 'session_id': 's'}}
    async with await start_fixture_server({'rows': rows, 'methods': {'initialize': [init, init], 'queue/add': [{'result': {'accepted': True}, 'after': sent}] * 2}}) as fixture:
        calls = {}
        for max_rows, newest in kept.items():
            task = await run('x', mercury=fixture.mercury, max_rows=max_rows)
            calls['run', max_rows] = await calls_while(lambda: task.outcome)
            unread = [row['seq'] async for row in task]
            assert unread == newest, f'a run with max_rows={max_rows} hands a reader {unread}'
            async with await connect(mercury=fixture.mercury, max_rows=max_rows) as session:
                calls['session', max_rows] = await calls_while(lambda: session.prompt('x'))
                unread = [(await anext(session))['seq'] for _ in newest]
                assert unread == newest, f'a session with max_rows={max_rows} hands a reader {unread}'
        for road in ('run', 'session'):
            assert 2 * calls[road, 200] <= 3 * calls[road, None], f'402 rows of a {road} that nobody read took {calls[road, 200]} calls of the interpreter with max_rows=200 and {calls[road, None]} with no limit'


async def unready_interrupt():
    silent = [sys.executable, '-c', 'import time\ntime.sleep(3)']
    deaf = [sys.executable, '-c', f'import signal, time\nsignal.signal(signal.SIGINT, signal.SIG_IGN)\nprint({json.dumps(fixture_session_row())!r}, flush=True)\ntime.sleep(3)']
    def ended_by_the_package(error, road):
        assert isinstance(error, MercuryExitError) and error.exit.signal == 'SIGTERM', f'{road}: the process was left to end on its own: {error!r}'
    with patch('mercury_cli_sdk.client.INTERRUPT_GRACE', 0.1, create=True):
        task = await run('x', mercury=silent)
        task.interrupt()
        ended_by_the_package(await expect(task.outcome, MercuryError), 'interrupt() before the session row')
        for road, mercury in (('run_sync told to interrupt at its time limit, before the session row', silent), *(() if WINDOWS else (('run_sync told to interrupt at its time limit, with a process that ignores the signal', deaf),))):
            error = await expect(asyncio.to_thread(lambda: run_sync('x', mercury=mercury, timeout=0.05, interrupt_on_timeout=True)), MercuryError)
            assert isinstance(error, MercuryTimeoutError) and str(error).startswith('run: no answer within 0.05 seconds'), f'{road}: {error!r}'
            ended_by_the_package(error.__cause__, road)


async def deaf_runner():
    started = time.monotonic()
    error = await expect(connect(mercury=mercury('deaf-runner'), timeout=0.1), MercuryTimeoutError)
    assert error.method == 'initialize' and time.monotonic() - started < 3, time.monotonic() - started


async def bounded_connect():
    deadline = METHODS['initialize']['deadlineMs']
    assert deadline is not None, 'the wire table gives initialize no deadline'
    real_wait, real_exec = asyncio.wait_for, asyncio.create_subprocess_exec
    started = []
    async def passing(awaitable, timeout=None):
        return await real_wait(awaitable, 0.025 if timeout is not None and timeout * 1000 == deadline else timeout)
    async def spying(*args, **kwargs):
        child = await real_exec(*args, **kwargs)
        started.append(child)
        return child
    asyncio.wait_for, asyncio.create_subprocess_exec = passing, spying
    try:
        for name, call in (('connect', lambda: connect(mercury=mercury('deaf-runner'))), ('prewarm', lambda: prewarm(mercury=mercury('deaf-runner'))), ('connect_sync', lambda: asyncio.to_thread(connect_sync, mercury=mercury('deaf-runner')))):
            task = asyncio.ensure_future(call())
            done, _ = await asyncio.wait([task], timeout=3)
            if not done:
                task.cancel()
                raise AssertionError(f'{name} with no timeout is still waiting for initialize after the wire deadline passed')
            error = await expect(task, MercuryTimeoutError)
            assert error.method == 'initialize' and error.timeout * 1000 == deadline, (name, error)
            assert len(started) == 1 and started.pop().returncode is not None, f'{name} left its runner running'
        task = asyncio.ensure_future(connect(mercury=mercury('deaf-runner'), timeout=None))
        done, _ = await asyncio.wait([task], timeout=0.5)
        assert not done, task.exception()
        task.cancel()
        await expect(task, asyncio.CancelledError)
        assert started.pop().returncode is not None, 'the cancelled connect left its runner running'
    finally:
        asyncio.wait_for, asyncio.create_subprocess_exec = real_wait, real_exec
        for child in started:
            if child.returncode is None: child.kill()


async def main():
    await check('run: a process killed mid-row raises its exit, not a wire error, and a whole last row without a newline is still read', cut_run)
    await check('session: a runner killed mid-row fails its requests with the exit, not a wire error', cut_runner)
    if not WINDOWS: await check('run: a child that closes its output mid-row and stays alive is ended and raises its exit, not left waiting', cut_alive)
    await check('run: a fragment after a whole outcome row is ignored and the run resolves with the outcome it read', after_outcome)
    await check('run: a cancelled or timed-out wait on session, outcome or exit leaves the handle whole, and close returns', cancelled_waits)
    await check('a wait that is cancelled or times out leaves another task\'s wait on the same run or session whole', shared_waits)
    await check('session: a timed-out wait on exit does not make close raise CancelledError', session_exit_wait)
    if not WINDOWS: await check('run_sync: Ctrl-C reaches the program as KeyboardInterrupt instead of hanging', ctrl_c)
    await check('a row listener that raises ends the run or session with that error as the cause, not a wire error', listener_errors)
    await check('a row listener that raises one of the package\'s own errors ends the run or session with that error unchanged', typed_listener_errors)
    await check('a stderr, end or error listener that raises is logged and the run still settles', side_channel_errors)
    await check('run: two tasks iterating one run both end, with the run error when it failed', shared_iteration)
    await check('with max_rows the rows nobody has read are the session row and the newest, on a run and on a session, and keeping them takes no more than half as many calls of the interpreter again as keeping every row', unread_rows)
    await check('an interrupt asked of a run that has written no session row ends the process when the grace has passed, with the exit error of a terminated run, and a run_sync told to interrupt at its time limit then raises MercuryTimeoutError with that error as its cause' + ('' if WINDOWS else ', as it does when the process ignores the signal'), unready_interrupt)
    await check('connect with a timeout raises within the bound when the runner neither answers nor ends with its input', deaf_runner)
    await check("connect, prewarm and connect_sync with no timeout give up at the wire's own deadline for initialize and leave no runner process, and timeout=None waits", bounded_connect)


asyncio.run(asyncio.wait_for(main(), 240))
sys.exit(1 if failures else 0)

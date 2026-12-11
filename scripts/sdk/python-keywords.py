import asyncio
import logging
import sys
import traceback
from mercury_cli_sdk import MercuryError, MercuryExitError, MercuryTimeoutError, MercuryWireError, connect, connect_sync, run, run_sync
from mercury_cli_sdk.testing import fixture_outcome_row, fixture_session_row, start_fixture_server

INIT = {'protocol': 1, 'runner': {'version': 'fixture', 'pid': 1}, 'session_id': 's'}
ACCEPTED = {'result': {'accepted': True}}
SENT_AT = '2026-12-10T00:00:00.000Z'
failures = []


def check(name, body):
    try:
        body()
        print('PASS Python', name, flush=True)
    except Exception as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


def sent(fixture, method):
    return [message['params'] for message in fixture.received if message.get('method') == method]


def a_failed_run_sync_shows_one_error():
    try: run_sync('x', mercury=[sys.executable, '-c', 'raise SystemExit(3)'])
    except MercuryExitError as error:
        shown = ''.join(traceback.format_exception(error))
        assert error.__context__ is None, f'the error of the run carries another error: {error.__context__!r}'
        assert 'no running event loop' not in shown and 'During handling of the above exception' not in shown, shown
    else: raise AssertionError('run_sync returned from a run that exited 3 with no outcome')


def a_run_sync_that_gives_up_is_quiet():
    said = []
    class Said(logging.Handler):
        def emit(self, record): said.append(record.getMessage())
    listening = Said()
    logging.getLogger('asyncio').addHandler(listening)
    try:
        try: run_sync('x', mercury=[sys.executable, '-c', 'import time\ntime.sleep(30)'], timeout=0.3)
        except MercuryTimeoutError as error: assert str(error).startswith('run: no answer within 0.3 seconds'), error
        else: raise AssertionError('run_sync returned from a run that never answered')
    finally: logging.getLogger('asyncio').removeHandler(listening)
    assert said == [], f'the event loop was left an error nobody read: {said}'


def keywords_reach_the_runner():
    async def main():
        async with await start_fixture_server({'methods': {'initialize': [{'result': INIT}], 'queue/add': [ACCEPTED] * 5, 'turn/interrupt': [{'result': {'interrupted': True}}]}}) as fixture:
            session = await connect(mercury=fixture.mercury)
            await session.send_prompt('x', priority='now', id='p1', schema={'type': 'object'}, sent_at=SENT_AT, origin={'kind': 'human'})
            await session.send_shell('ls', priority='later', id='s1')
            await session.send_note('reviewer', 'hi', id='n1')
            await session.steer('faster', id='p2')
            await session.follow_up('then this', id='p3', schema={'type': 'object'})
            await session.interrupt(hard=True, turn_id='t1')
            assert sent(fixture, 'queue/add') == [
                {'type': 'prompt', 'content': 'x', 'priority': 'now', 'id': 'p1', 'schema': {'type': 'object'}, 'sent_at': SENT_AT, 'origin': {'kind': 'human'}},
                {'type': 'shell', 'command': 'ls', 'priority': 'later', 'id': 's1'},
                {'type': 'note', 'to': 'reviewer', 'content': 'hi', 'id': 'n1'},
                {'type': 'prompt', 'content': 'faster', 'priority': 'now', 'id': 'p2'},
                {'type': 'prompt', 'content': 'then this', 'priority': 'later', 'id': 'p3', 'schema': {'type': 'object'}},
            ], sent(fixture, 'queue/add')
            assert sent(fixture, 'turn/interrupt') == [{'hard': True, 'turn_id': 't1'}], sent(fixture, 'turn/interrupt')
            await session.close()
    asyncio.run(main())


def keywords_reach_the_run():
    async def rows():
        return
        yield
    async def main():
        async with await start_fixture_server({'rows': [fixture_session_row(), fixture_outcome_row(answer='ok')], 'inputCount': 3}) as fixture:
            task = await run(rows(), mercury=fixture.mercury)
            await task.send_prompt('x', priority='next', id='p1')
            await task.send_shell('ls', id='s1')
            await task.send_note('reviewer', 'hi', id='n1')
            assert (await task.outcome).get('answer') == 'ok'
            assert fixture.received == [{'type': 'prompt', 'content': 'x', 'priority': 'next', 'id': 'p1'}, {'type': 'shell', 'command': 'ls', 'id': 's1'}, {'type': 'note', 'to': 'reviewer', 'content': 'hi', 'id': 'n1'}], fixture.received
    asyncio.run(main())


def keywords_reach_the_runner_from_synchronous_code():
    def calls(mercury):
        with connect_sync(mercury=mercury) as session:
            session.send_prompt('x', priority='now', id='p1')
            session.send_shell('ls', priority='later', id='s1')
            session.send_note('reviewer', 'hi', id='n1')
            session.interrupt(hard=True)
    async def main():
        async with await start_fixture_server({'methods': {'initialize': [{'result': INIT}], 'queue/add': [ACCEPTED] * 3, 'turn/interrupt': [{'result': {'interrupted': True}}]}}) as fixture:
            await asyncio.to_thread(calls, fixture.mercury)
            assert sent(fixture, 'queue/add') == [{'type': 'prompt', 'content': 'x', 'priority': 'now', 'id': 'p1'}, {'type': 'shell', 'command': 'ls', 'priority': 'later', 'id': 's1'}, {'type': 'note', 'to': 'reviewer', 'content': 'hi', 'id': 'n1'}], sent(fixture, 'queue/add')
            assert sent(fixture, 'turn/interrupt') == [{'hard': True}], sent(fixture, 'turn/interrupt')
    asyncio.run(main())


def a_keyword_a_method_does_not_take_is_a_type_error():
    def words(error):
        assert type(error) is TypeError, f'{type(error).__name__}: {error}'
        return str(error)
    async def raised(call):
        try: await call()
        except Exception as error: return words(error)
        raise AssertionError('a keyword the method does not take was taken')
    def calls(mercury):
        with connect_sync(mercury=mercury) as session:
            for call, said in ((lambda: session.send_prompt('x', **{'priorty': 'now'}), "send_prompt() got an unexpected keyword argument 'priorty'. Did you mean 'priority'?"), (lambda: session.interrupt(**{'reason': 'x'}), "interrupt() got an unexpected keyword argument 'reason'")):
                try: call()
                except Exception as error: assert words(error) == said, error
                else: raise AssertionError('the synchronous session took a keyword the method does not take')
    async def rows():
        return
        yield
    async def main():
        async with await start_fixture_server({'methods': {'initialize': [{'result': INIT}] * 2}}) as fixture:
            session = await connect(mercury=fixture.mercury)
            assert await raised(lambda: session.send_prompt('x', **{'priorty': 'now'})) == "send_prompt() got an unexpected keyword argument 'priorty'. Did you mean 'priority'?"
            assert await raised(lambda: session.send_shell('ls', **{'schema': {}})) == "send_shell() got an unexpected keyword argument 'schema'"
            assert await raised(lambda: session.send_note('reviewer', 'hi', **{'priority': 'now'})) == "send_note() got an unexpected keyword argument 'priority'"
            assert await raised(lambda: session.interrupt(**{'hard': True, 'reason': 'x'})) == "interrupt() got an unexpected keyword argument 'reason'"
            await session.close()
            await asyncio.to_thread(calls, fixture.mercury)
            assert [message.get('method') for message in fixture.received] == ['initialize', 'initialize'], fixture.received
        async with await start_fixture_server({'rows': [fixture_session_row(), fixture_outcome_row(answer='ok')], 'inputCount': 1}) as fixture:
            task = await run(rows(), mercury=fixture.mercury)
            assert await raised(lambda: task.send_prompt('x', **{'priorty': 'now'})) == "send_prompt() got an unexpected keyword argument 'priorty'. Did you mean 'priority'?"
            assert await raised(lambda: task.send_shell('ls', **{'sent': 'now'})) == "send_shell() got an unexpected keyword argument 'sent'. Did you mean 'sent_at'?"
            assert await raised(lambda: task.send_note('reviewer', 'hi', **{'origin': {'kind': 'human'}})) == "send_note() got an unexpected keyword argument 'origin'"
            await task.send_prompt('x')
            assert (await task.outcome).get('answer') == 'ok'
            assert fixture.received == [{'type': 'prompt', 'content': 'x'}], fixture.received
    asyncio.run(main())


def a_value_a_keyword_does_not_take_is_refused_unsent():
    async def main():
        async with await start_fixture_server({'methods': {'initialize': [{'result': INIT}]}}) as fixture:
            session = await connect(mercury=fixture.mercury)
            for send, path in ((lambda: session.send_prompt('x', **{'priority': 'soon'}), 'priority'), (lambda: session.send_shell('ls', **{'id': 5}), 'id'), (lambda: session.interrupt(**{'hard': 'yes'}), 'hard')):
                try: await send()
                except MercuryWireError as error: assert [issue.path for issue in error.issues] == [path], error
                else: raise AssertionError(f'a value {path} does not take was sent')
            assert [message.get('method') for message in fixture.received] == ['initialize'], fixture.received
            await session.close()
    asyncio.run(main())


def a_method_the_wire_does_not_have_is_refused_unsent():
    def calls(mercury):
        with connect_sync(mercury=mercury) as session:
            try: getattr(session, 'request')('no/such/method')
            except MercuryError as error: assert str(error) == 'not a host request: no/such/method', error
            else: raise AssertionError('the synchronous session sent a method the wire does not have')
    async def main():
        async with await start_fixture_server({'methods': {'initialize': [{'result': INIT}] * 2}}) as fixture:
            session = await connect(mercury=fixture.mercury)
            for method in ('no/such/method', 'permission/request', 'row'):
                try: await getattr(session, 'request')(method)
                except MercuryError as error: assert str(error) == f'not a host request: {method}', error
                else: raise AssertionError(f'{method} was sent as a request')
            await session.close()
            await asyncio.to_thread(calls, fixture.mercury)
            assert [message.get('method') for message in fixture.received] == ['initialize', 'initialize'], fixture.received
    asyncio.run(main())


check('a run_sync that fails raises the error of the run alone, with no other error shown beside it', a_failed_run_sync_shows_one_error)
check('a run_sync that gives up at its time limit raises MercuryTimeoutError and leaves the event loop no error nobody read', a_run_sync_that_gives_up_is_quiet)
check('the keywords of send_prompt, send_shell, send_note, steer, follow_up and interrupt reach the runner as the fields they name', keywords_reach_the_runner)
check('the keywords of a run\'s send_prompt, send_shell and send_note reach its input as the fields they name', keywords_reach_the_run)
check('the keywords of the synchronous session reach the runner as the fields they name', keywords_reach_the_runner_from_synchronous_code)
check('a keyword a send method or interrupt does not take raises TypeError with nothing sent, on the session, the synchronous session and the run', a_keyword_a_method_does_not_take_is_a_type_error)
check('a value a keyword does not take is refused before anything is sent, with the keyword as the place', a_value_a_keyword_does_not_take_is_refused_unsent)
check('a method the wire does not have is refused before anything is sent, in the async and the synchronous session', a_method_the_wire_does_not_have_is_refused_unsent)
if failures: sys.exit(1)

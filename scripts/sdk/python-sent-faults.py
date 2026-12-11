import asyncio
import json
import sys
from mercury_cli_sdk import MercuryWireError, connect, define_agent, run, schema_problem, validate
from mercury_cli_sdk.testing import fixture_outcome_row, fixture_session_row, start_fixture_server

EXPECTED = json.load(sys.stdin)
INIT = {'protocol': 1, 'runner': {'version': 'fixture', 'pid': 1}, 'session_id': 's'}
failures = []


def check(name, body):
    try:
        asyncio.run(asyncio.wait_for(body(), 8))
        print('PASS Python', name, flush=True)
    except (Exception, asyncio.CancelledError) as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


async def refused(awaitable, words, place):
    try: await awaitable
    except MercuryWireError as error:
        assert str(error) == words, error
        assert error.sent is True and error.row_type == place[0] and [issue.path for issue in error.issues] == place[1], (error.row_type, error.issues)
    else: raise AssertionError(f'nothing was refused where "{words}" was expected')


async def what_a_session_sends():
    async with await start_fixture_server({'methods': {'initialize': [{'result': INIT}]}}) as fixture:
        async with await connect(mercury=fixture.mercury) as session:
            await refused(session.interrupt(**{'hard': 'yes'}), EXPECTED['interrupt'], ('turn/interrupt', ['hard']))
            await refused(getattr(session, 'request')('mcp/action', {'name': 'docs', 'action': 'explode'}), EXPECTED['action'], ('mcp/action', ['action']))
            await refused(getattr(session, 'notify')('$/cancel_request', {'request_id': 'seven'}), EXPECTED['notify'], ('$/cancel_request', ['request_id']))
            await refused(session.send({'type': 'prompt', 'content': 'x', 'priority': 'urgent'}), EXPECTED['priority'], ('prompt', ['priority']))
            await refused(session.send({'type': 'note', 'to': '', 'content': 'hi'}), EXPECTED['note'], ('note', ['']))
            await refused(session.send({'type': 'bogus'}), EXPECTED['bogus'], ('bogus', []))
            await refused(session.send('x'), EXPECTED['text'], (None, []))
            await refused(session.send(None), EXPECTED['text'], (None, []))
            assert [message.get('method') for message in fixture.received] == ['initialize'], fixture.received


async def what_a_run_sends():
    async def rows():
        return
        yield
    async with await start_fixture_server({'rows': [fixture_session_row(), fixture_outcome_row(answer='ok')], 'inputCount': 1}) as fixture:
        task = await run(rows(), mercury=fixture.mercury)
        await refused(task.send({'type': 'prompt', 'content': 'x', 'priority': 'urgent'}), EXPECTED['priority'], ('prompt', ['priority']))
        await refused(task.send({'type': 'bogus'}), EXPECTED['bogus'], ('bogus', []))
        await task.send_prompt('x')
        assert (await task.outcome).get('answer') == 'ok'
        assert fixture.received == [{'type': 'prompt', 'content': 'x'}], fixture.received


async def what_is_received_keeps_its_words():
    broken = {'jsonrpc': '2.0', 'method': 'row', 'params': {'seq': 2, 'timestamp': '2000-01-01T00:00:00.000Z', 'session_id': 's', 'type': 'wait', 'state': 5}}
    async with await start_fixture_server({'validate': False, 'methods': {'initialize': [{'result': INIT}], 'session/facts': [{'result': {}, 'after': [broken]}]}}) as fixture:
        session = await connect(mercury=fixture.mercury)
        failed = []
        session.on('error', failed.append)
        await session.facts()
        await session.exit
        assert len(failed) == 1 and isinstance(failed[0], MercuryWireError) and failed[0].sent is False and str(failed[0]) == EXPECTED['received'], failed


async def every_quoted_value_is_cut():
    long = 'v' * 300
    cut = '"' + 'v' * 56 + '…'
    async def rows():
        return
        yield
    def raised(call):
        try: call()
        except Exception as error: return str(error)
        return ''
    task = await run(rows(), mercury=[sys.executable, '-c', 'pass'])
    try: await task.send({'type': long})
    except MercuryWireError as error: unknown = str(error)
    else: unknown = ''
    await task.close()
    union = {'oneOf': [{'type': 'object', 'properties': {'type': {'const': 'a'}}, 'required': ['type']}, {'type': 'object', 'properties': {'type': {'const': 'b'}}, 'required': ['type']}]}
    quoting = [validate({'type': 'integer'}, long)[0].message, validate({'const': 'a'}, long)[0].message, validate({'enum': ['a', 'b']}, long)[0].message, validate(union, {'type': long})[0].message, schema_problem({'type': long}), raised(lambda: define_agent({long: 1})), unknown]
    for words in quoting: assert '…' in words and 'v' * 58 not in words, words
    for words in quoting[:3]: assert words.endswith(f'found {cut}') or words.endswith(f'found string {cut}'), words


check('what a session sends that the wire does not take is refused unsent with its own words: the method or the row, the place and the value', what_a_session_sends)
check('every value an issue quotes is cut at 60 characters: a type, a constant and a list that do not match, a row type, a schema type, the keys of a definition', every_quoted_value_is_cut)
check('what a run sends that the wire does not take is refused the same way, and the run goes on', what_a_run_sends)
check('what is received keeps the words of a line the package does not know', what_is_received_keeps_its_words)
if failures: sys.exit(1)

import asyncio
import json
import sys
from mercury_cli_sdk import MercuryOutcomeError, MercuryRefusal, MercuryWireError, assert_completed, connect, is_retryable_outcome, outcome_failed, parse_row, row_of, run, validate
from mercury_cli_sdk.testing import fixture_outcome_row, fixture_session_row, start_fixture_server

ENVELOPE = {'seq': 2, 'timestamp': '2000-01-01T00:00:00.000Z', 'session_id': 'fixture-session'}
INIT = {'protocol': 1, 'runner': {'version': 'fixture', 'pid': 1}, 'session_id': 's'}
failures = []


def words(value):
    return f'{type(value).__name__}: {value}' if isinstance(value, BaseException) else json.dumps(value)


async def settle(awaitable):
    try: return await awaitable
    except Exception as error: return error


async def check(name, body):
    try:
        await asyncio.wait_for(body(), 8)
        print('PASS Python', name, flush=True)
    except (Exception, asyncio.CancelledError) as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


async def rows_of(extra):
    async with await start_fixture_server({'validate': False, 'rows': [fixture_session_row(), extra, fixture_outcome_row(answer='ok')]}) as fixture:
        task = await run('x', mercury=fixture.mercury)
        settled = await settle(task.outcome)
        await task.exit
        return task.rows, settled


async def outcome_of(outcome):
    async with await start_fixture_server({'validate': False, 'rows': [fixture_session_row(), outcome]}) as fixture:
        task = await run('x', mercury=fixture.mercury)
        return await settle(task.outcome)


async def unknown_type():
    rows, settled = await rows_of({**ENVELOPE, 'type': 'plan_update', 'entries': []})
    assert [row['type'] for row in rows] == ['session', 'unknown_row', 'outcome'], words(settled)


async def older_close_row():
    rows, settled = await rows_of({**ENVELOPE, 'type': 'close', 'state': 'stored', 'note_chars': 1649})
    assert [row['type'] for row in rows] == ['session', 'unknown_row', 'outcome'], words(settled)
    assert rows[1]['original_type'] == 'close'


async def leave_answers():
    answers = [{'ledger': 'closed', 'note': 'none'}, {'note': 'stored', 'ledger': 'closed', 'noteChars': 1649}]
    async with await start_fixture_server({'validate': False, 'methods': {'initialize': [{'result': INIT}], 'session/leave': [{'result': answer} for answer in answers]}}) as fixture:
        async with await connect(mercury=fixture.mercury) as session:
            for answer in answers:
                assert await session.leave() == answer


async def new_field():
    rows, settled = await rows_of({**ENVELOPE, 'type': 'wait', 'state': 'retry', 'warmth': 3})
    assert [row['type'] for row in rows] == ['session', 'wait', 'outcome'], words(settled)
    assert rows[1].get('warmth') == 3


async def new_member():
    for extra in ({**ENVELOPE, 'type': 'wait', 'state': 'warming'}, {**ENVELOPE, 'type': 'tool_result', 'call_id': 'c1', 'status': 'deferred', 'output': ''}, {**ENVELOPE, 'type': 'tool_update', 'call_id': 'c1', 'tick': 1, 'source': 'probe'}):
        rows, settled = await rows_of(extra)
        assert [row['type'] for row in rows] == ['session', extra['type'], 'outcome'], f'{json.dumps(extra)} ended the run: {words(settled)}'
        assert rows[1] == extra
        assert row_of(extra).ok, f'row_of refuses {json.dumps(extra)}'
        assert parse_row(json.dumps(extra)).ok, f'parse_row refuses {json.dumps(extra)}'


async def new_outcome_words():
    deferred = await outcome_of(fixture_outcome_row(status='deferred'))
    assert not isinstance(deferred, BaseException) and deferred['status'] == 'deferred', words(deferred)
    try: assert_completed(deferred)
    except MercuryOutcomeError: pass
    else: raise AssertionError('assert_completed took an outcome whose status is not completed')
    assert outcome_failed(deferred) is True
    refused = await outcome_of(fixture_outcome_row(status='refused', error={'message': 'Unknown command', 'class': 'command'}))
    assert isinstance(refused, MercuryRefusal), words(refused)
    quota = await outcome_of(fixture_outcome_row(status='failed', error={'message': 'Quota exhausted', 'class': 'quota'}))
    assert not isinstance(quota, BaseException) and quota['error']['class'] == 'quota', words(quota)
    assert is_retryable_outcome(quota) is False
    stopped = await outcome_of(fixture_outcome_row(answer='ok', stop='guardrail'))
    assert not isinstance(stopped, BaseException) and stopped.get('stop') == 'guardrail', words(stopped)


async def session_stays_open():
    outcome = fixture_outcome_row(answer='first')
    turn = {**ENVELOPE, 'type': 'turn', 'state': 'started', 'turn_id': outcome['turn_id']}
    def rows(*params): return [{'jsonrpc': '2.0', 'method': 'row', 'params': one} for one in params]
    first = rows({**ENVELOPE, 'type': 'wait', 'state': 'warming'}, turn, outcome)
    second = rows({**turn, 'turn_id': 'fixture-turn-2'}, fixture_outcome_row(status='deferred', turn_id='fixture-turn-2'))
    async with await start_fixture_server({'validate': False, 'methods': {'initialize': [{'result': INIT}], 'queue/add': [{'result': {'accepted': True}, 'after': first}, {'result': {'accepted': True}, 'after': second}], 'session/facts': [{'result': {}}]}}) as fixture:
        async with await connect(mercury=fixture.mercury) as session:
            settled = await settle(session.prompt('hello', timeout=5))
            assert not isinstance(settled, BaseException) and settled.get('answer') == 'first', words(settled)
            assert await session.facts() == {}
            deferred = await settle(session.prompt('again', timeout=5))
            assert not isinstance(deferred, BaseException) and deferred['status'] == 'deferred', words(deferred)


async def answers_with_new_members():
    boot = {**INIT, 'file_checkpoints': {'capture': True, 'source': 'policy'}}
    async with await start_fixture_server({'validate': False, 'methods': {'initialize': [{'result': boot}], 'session/set_mode': [{'result': {'mode': 'orbit'}}]}}) as fixture:
        session = await settle(connect(mercury=fixture.mercury))
        assert not isinstance(session, BaseException), f'connect refused the initialize answer: {words(session)}'
        async with session:
            assert (session.file_checkpoints or {}).get('source') == 'policy'
            mode = await settle(session.set_mode('default'))
            assert mode == {'mode': 'orbit'}, words(mode)


async def asks_with_new_members():
    def ask(id, **params):
        return {'jsonrpc': '2.0', 'id': id, 'method': 'permission/request', 'params': {'kind': 'tool', 'tool_use_id': f't{id}', 'tool_name': 'Write', 'input': {}, **params}}
    asks = [ask(7, mode='orbit'), ask(8, suggestions=[{'type': 'addDirectories', 'directories': ['/work'], 'destination': 'session'}]), ask(9, suggestions=[{'type': 'setMode', 'destination': 'session'}])]
    seen = []
    def handler(request, context):
        seen.append((request['tool_use_id'], request.get('mode'), (request.get('suggestions') or [{}])[0].get('type')))
        return {'outcome': 'deny', 'message': 'no'}
    async with await start_fixture_server({'validate': False, 'methods': {'initialize': [{'result': INIT}], 'session/facts': [{'result': {}, 'after': asks}]}}) as fixture:
        async with await connect(on_permission_request=handler, mercury=fixture.mercury) as session:
            await session.facts()
            def answers(): return {message['id']: message for message in fixture.received if 'method' not in message and message.get('id') in (7, 8, 9)}
            for _ in range(200):
                if len(answers()) == 3: break
                await asyncio.sleep(0.01)
            got = answers()
            assert got.get(7, {}).get('result') == {'outcome': 'deny', 'message': 'no'}, f'the ask in mode "orbit" was answered {json.dumps(got.get(7))}'
            assert got.get(8, {}).get('result') == {'outcome': 'deny', 'message': 'no'}, f'the ask with an "addDirectories" suggestion was answered {json.dumps(got.get(8))}'
            assert got.get(9, {}).get('error', {}).get('code') == -32602, f'the setMode suggestion without a mode was answered {json.dumps(got.get(9))}'
            assert seen == [('t7', 'orbit', None), ('t8', None, 'addDirectories')], seen


async def broken_shape():
    _, settled = await rows_of({**ENVELOPE, 'type': 'wait'})
    assert isinstance(settled, MercuryWireError) and any(issue.path == 'state' for issue in settled.issues), words(settled)
    mistyped = await outcome_of({**fixture_outcome_row(), 'status': 5})
    assert isinstance(mistyped, MercuryWireError) and any(issue.path == 'status' for issue in mistyped.issues), words(mistyped)
    assert not row_of({**ENVELOPE, 'type': 'wait'}).ok


async def sending_stays_strict():
    ask = {'jsonrpc': '2.0', 'id': 7, 'method': 'permission/request', 'params': {'kind': 'tool', 'tool_use_id': 't7', 'tool_name': 'Write', 'input': {}}}
    async with await start_fixture_server({'methods': {'initialize': [{'result': INIT}], 'session/facts': [{'result': {}, 'after': [ask]}]}}) as fixture:
        async with await connect(on_permission_request=lambda request, context: {'outcome': 'maybe'}, mercury=fixture.mercury) as session:
            assert isinstance(await settle(session.request('mcp/action', {'name': 'docs', 'action': 'explode'})), MercuryWireError)
            assert isinstance(await settle(session.send({'type': 'prompt', 'content': 'x', 'priority': 'urgent'})), MercuryWireError)
            await session.facts()
            def answer(): return next((message for message in fixture.received if 'method' not in message and message.get('id') == 7), None)
            for _ in range(200):
                if answer() is not None: break
                await asyncio.sleep(0.01)
            assert (answer() or {}).get('error', {}).get('code') == -32603, f'the answer {{"outcome": "maybe"}} was sent as {json.dumps(answer())}'
            assert [message for message in fixture.received if message.get('method') in ('mcp/action', 'queue/add')] == []


async def fixtures_stay_strict():
    for fixture in ({'rows': [fixture_session_row(), {**ENVELOPE, 'type': 'wait', 'state': 'warming'}]}, {'methods': {'session/set_mode': [{'result': {'mode': 'orbit'}}]}}):
        refused = await settle(start_fixture_server(fixture))
        assert isinstance(refused, ValueError), f'a fixture outside the lists was served: {json.dumps(fixture)}'


async def same_words():
    with open(sys.argv[1], encoding='utf-8') as file: faults = json.load(file)
    for fault in faults:
        issues = [{'path': issue.path, 'message': issue.message} for issue in validate(fault['schema'], fault['value'])]
        assert issues == fault['issues'], f"{json.dumps(fault['schema'])} read {json.dumps(fault['value'])} as {json.dumps(issues)}; TypeScript says {json.dumps(fault['issues'])}"


async def main():
    await check('a row type the package does not know is delivered as unknown_row and the run completes', unknown_type)
    await check('the close row an older Mercury sends at its end, which this package no longer names, is delivered as unknown_row and the run completes', older_close_row)
    await check('leave() reads the answer of this Mercury, whose note is always none, and the answer of an older Mercury, which may name a stored note and its length', leave_answers)
    await check('a known row with a field the package does not know is delivered whole', new_field)
    await check('a known row whose kind has a member the package does not list is delivered and the run completes', new_member)
    await check('an outcome whose status, error class or stop word the package does not list settles the run with that outcome: not completed, not retryable, and refused alone still raises a refusal', new_outcome_words)
    await check('a hosted session reads a member it does not list, stays open, and settles a prompt with a status it does not list', session_stays_open)
    await check('connect and a request read an answer with a member the package does not list', answers_with_new_members)
    await check('an ask in a mode, or with a suggestion, the package does not list reaches the handler; a known suggestion with a broken shape is still refused', asks_with_new_members)
    await check('a row whose shape is broken still ends the run with the path of the fault', broken_shape)
    await check('what the host sends is still held to the lists: a request, an input row and an answer to an ask', sending_stays_strict)
    await check('a fixture is still held to the lists before it listens', fixtures_stay_strict)
    await check('a value that does not fit its schema is named with the words TypeScript uses, the value found included', same_words)


asyncio.run(main())
if failures: sys.exit(1)

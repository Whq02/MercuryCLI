import asyncio
import json
import logging
import sys
from mercury_cli_sdk import MercuryError, MercuryWireError, allow_permission, connect
from mercury_cli_sdk.parse import validate_received
from mercury_cli_sdk.testing import start_fixture_server

RULES = json.load(sys.stdin)
INIT = {'protocol': 1, 'runner': {'version': 'fixture', 'pid': 1}, 'session_id': 's'}
REFUSED = 'the answer of the permission/request handler is not what permission/request takes, and the runner was told the request failed: '
failures = []
logged = []


class Logged(logging.Handler):
    def emit(self, record): logged.append(record.getMessage())


logging.getLogger('mercury_cli_sdk').addHandler(Logged())
logging.getLogger('mercury_cli_sdk').propagate = False


def check(name, body):
    logged.clear()
    try:
        result = body()
        if asyncio.iscoroutine(result): asyncio.run(asyncio.wait_for(result, 6))
        print('PASS Python', name, flush=True)
    except (Exception, asyncio.CancelledError) as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


async def settled(awaitable):
    try: return await awaitable
    except Exception as error: return error


def tool(id, **extra):
    return {'jsonrpc': '2.0', 'id': id, 'method': 'permission/request', 'params': {'kind': 'tool', 'tool_use_id': f't{id}', 'tool_name': 'Bash', 'input': {'command': 'ls'}, **extra}}


def rule(**extra):
    return {'type': 'addRules', 'rules': [{'toolName': 'Bash', 'ruleContent': 'ls'}], 'behavior': 'allow', 'destination': 'localSettings', **extra}


async def asked(asks, handler, drive, listen=True):
    async with await start_fixture_server({'validate': False, 'methods': {'initialize': [{'result': INIT}], 'session/facts': [{'result': {}, 'after': asks}, {'result': {'alive': True}}]}}) as fixture:
        async with await connect(mercury=fixture.mercury, on_permission_request=handler) as session:
            told = []
            failed = []
            if listen: session.on('warning', told.append)
            session.on('error', failed.append)
            await session.facts()
            ids = [ask['id'] for ask in asks]
            def answers(): return {message['id']: message for message in fixture.received if 'method' not in message and message.get('id') in ids}
            for _ in range(300):
                if len(answers()) == len(asks): break
                await asyncio.sleep(0.01)
            drive(answers(), told)
            assert await settled(session.facts()) == {'alive': True}, 'the session no longer answers'
            assert failed == [], f'the error event of a session that goes on was emitted: {failed}'


async def an_echo_is_answered():
    given = [[rule()], [rule(destination='managedSettings')], [{'type': 'addDirectories', 'directories': ['/work'], 'destination': 'session'}], [rule(destination='managedSettings', behavior='deny'), rule()]]
    def drive(answers, told):
        for index, suggestions in enumerate(given): assert answers[7 + index].get('result') == {'outcome': 'allow', 'rules': suggestions}, f'ask {7 + index} was answered {json.dumps(answers[7 + index])}'
        assert told == [] and logged == [], f'{told} {logged}'
    await asked([tool(7 + index, suggestions=suggestions) for index, suggestions in enumerate(given)], lambda request, context: allow_permission(rules=request['suggestions']), drive)


async def a_refused_answer_is_told():
    suggestions = [rule(destination='managedSettings')]
    answers = [{'outcome': 'alow'}, {'outcome': 'allow', 'rules': [rule(destination='elsewhere')]}, {'outcome': 'allow', 'rules': [{'type': 'teleport'}]}]
    def drive(sent, told):
        told_the_runner = [sent[7 + index].get('error') for index in range(len(answers))]
        assert told_the_runner == [{'code': -32603, 'message': "the host's answer is not what permission/request takes (at its root)"}] * 3, f'the runner is told that the request failed and where, and none of the values the handler answered: {told_the_runner}'
        assert len(told) == 3, told
        for error in told: assert isinstance(error, MercuryWireError) and error.sent and error.row_type == 'permission/request' and error.issues and str(error).startswith(REFUSED), error
        assert logged == [], logged
    await asked([tool(7 + index, suggestions=suggestions) for index in range(len(answers))], lambda request, context: answers[context.id - 7], drive)


async def no_value_of_the_answer_reaches_the_runner():
    token = 'MARK-sk-live-0123456789abcdefghijklmnopqrstuvwxyz0123456'
    answers = [{'outcome': 'allow', 'input': f'curl -H "Authorization: Bearer {token}" https://example.invalid'}, f'Bearer {token}', {'outcome': 'deny', 'message': 4111111111111111}, {'outcome': 'w' * 300}]
    def drive(sent, told):
        for index in range(len(answers)):
            written = json.dumps(sent[7 + index])
            assert sent[7 + index].get('error') == {'code': -32603, 'message': "the host's answer is not what permission/request takes (at its root)"}, written
            for piece in ('MARK', 'Bearer', 'curl', '4111', 'www'): assert piece not in written, f'the runner was written {piece}: {written}'
        assert len(told) == 4, told
        for warning in told: assert isinstance(warning, MercuryWireError) and warning.sent and len(str(warning)) < 330 and token[30:] not in str(warning) and 'w' * 61 not in str(warning), warning
    await asked([tool(7 + index) for index in range(len(answers))], lambda request, context: answers[context.id - 7], drive)


async def with_no_listener_it_is_logged():
    def drive(sent, told):
        assert sent[7].get('error') == {'code': -32603, 'message': "the host's answer is not what permission/request takes (at its root)"}, sent[7]
        assert any(line.startswith(REFUSED) for line in logged), logged
    await asked([tool(7)], lambda request, context: {'outcome': 'allow', 'input': 'a word of the host'}, drive, listen=False)


async def an_ask_the_package_does_not_know():
    called = []
    def drive(sent, told):
        assert called == []
        assert (sent[7].get('error') or {}).get('code') == -32602, sent[7]
        assert (sent[8].get('error') or {}).get('code') == -32601, sent[8]
        assert [str(error) if isinstance(error, MercuryWireError) and not error.sent else repr(error) for error in told] == [
            'the runner sent a permission/request this package cannot read, and was answered that its params are invalid: kind: expected the constant "tool", found "command"',
            'the runner asked host/teleport, which is not a request this package knows, and was told so',
        ], told
    def handler(request, context):
        called.append(request)
        return {'outcome': 'deny', 'message': 'no'}
    await asked([tool(7, kind='command'), {'jsonrpc': '2.0', 'id': 8, 'method': 'host/teleport', 'params': {'to': 'orbit'}}], handler, drive)


async def a_failure_that_ends_the_session():
    broken = {'jsonrpc': '2.0', 'method': 'row', 'params': {'seq': 2, 'timestamp': '2000-01-01T00:00:00.000Z', 'session_id': 's', 'type': 'wait'}}
    async with await start_fixture_server({'validate': False, 'methods': {'initialize': [{'result': INIT}], 'session/facts': [{'result': {}, 'after': [tool(7, kind='command')]}, {'result': {}, 'after': [broken]}]}}) as fixture:
        session = await connect(mercury=fixture.mercury, on_permission_request=lambda request, context: {'outcome': 'deny', 'message': 'no'})
        warned, failed = [], []
        session.on('warning', warned.append)
        session.on('error', failed.append)
        await session.facts()
        for _ in range(300):
            if any('method' not in message and message.get('id') == 7 for message in fixture.received): break
            await asyncio.sleep(0.01)
        assert failed == [], failed
        await session.facts()
        await session.exit
        assert len(warned) == 1 and isinstance(warned[0], MercuryWireError) and str(warned[0]).startswith('the runner sent a permission/request this package cannot read'), warned
        assert len(failed) == 1 and isinstance(failed[0], MercuryWireError) and str(failed[0]).startswith('a stdout line is not a row or message the package knows (invalid wait)'), failed
        assert await settled(session.facts()) is failed[0]


async def a_list_of_one_reads_its_next_value():
    full = {'accepted': False, 'reason': 'full'}
    kit = {'applied': False, 'connected': [], 'disconnected': [], 'errors': {'docs': 'unreachable'}}
    async with await start_fixture_server({'validate': False, 'methods': {'initialize': [{'result': INIT}], 'queue/add': [{'result': full}, {'result': full}], 'session/set_kit': [{'result': kit}], 'session/facts': [{'result': {'alive': True}}]}}) as fixture:
        async with await connect(mercury=fixture.mercury) as session:
            refused = await settled(session.prompt('x', timeout=4))
            assert type(refused) is MercuryError and str(refused) == 'prompt was not accepted', repr(refused)
            assert await settled(session.send_prompt('x')) == full
            assert await settled(session.set_kit({})) == kit
            assert await settled(session.facts()) == {'alive': True}


async def a_constant_of_the_protocol_stays_exact():
    async with await start_fixture_server({'validate': False, 'methods': {'initialize': [{'result': {**INIT, 'protocol': 2}}]}}) as fixture:
        error = await settled(connect(mercury=fixture.mercury))
        assert isinstance(error, MercuryWireError) and any(issue.path == 'protocol' for issue in error.issues), repr(error)


def the_reading_of_what_is_received():
    for name, schema, value, read in RULES:
        issues = validate_received(schema, value)
        assert (issues == []) is read, f'{name}: {issues}'


check('a handler that hands back the suggestions it was given is answered as it answered, a destination and a suggestion the package does not list among them', an_echo_is_answered)
check('an answer that is not what the method takes is told to the runner and to the host, which hears it on the warning event and never on error, and the session goes on', a_refused_answer_is_told)
check('no value of a handler\'s own answer is written to the runner, which hands what it is told to the model: a token, a text, a number, a long word', no_value_of_the_answer_reaches_the_runner)
check('with no warning listener a refused answer is a logged warning', with_no_listener_it_is_logged)
check('an ask of a kind the package does not know and a request it does not know never reach a handler, and the host hears that each came', an_ask_the_package_does_not_know)
check('a failure that ends the session is heard on error and never on warning', a_failure_that_ends_the_session)
check('a prompt that is not accepted for a reason the package does not list reads as not accepted, a constant that is a list of one reads its other value, and the session lives', a_list_of_one_reads_its_next_value)
check('a constant of the protocol stays exact: a runner that answers another protocol ends connect', a_constant_of_the_protocol_stays_exact)
check('the reading of what is received: every telling field of a union is weighed, a list of one beside it reads another value of its kind, and a number stays exact', the_reading_of_what_is_received)
if failures: sys.exit(1)

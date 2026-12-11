import asyncio
import json
import os
import sys
import tempfile
import threading
from mercury_cli_sdk import MercuryError, RunOptions, argv_of, connect, define_agent, define_tool, run

CASES = json.load(sys.stdin)
BASE = {'description': 'Reads', 'prompt': 'Read and report.'}
failures = []


def check(name, body):
    try:
        body()
        print('PASS Python', name, flush=True)
    except Exception as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


def said(agent_defs):
    try: args = argv_of(RunOptions(prompt='x', mercury='mercury-not-installed-proof', agent_defs=agent_defs))
    except MercuryError as error: return str(error)
    return json.loads(args[args.index('--agent-defs') + 1])


def the_table():
    for case in CASES:
        answer = said({'probe': case['definition']})
        if 'at' not in case: assert answer == {'probe': case['definition']}, f"{case['name']}: {answer}"
        else: assert isinstance(answer, str) and answer.startswith(f"an agent definition is not valid: agent_defs.probe{case['at']}: "), f"{case['name']}: {answer}"


def what_the_package_alone_refuses():
    for agent_defs, words in (
        *(({'probe': {**BASE, key: ['Bash']}}, f'an agent definition is not valid: agent_defs.probe.{key}: the key is {right}') for key, right in (('disallowed_tools', 'disallowedTools'), ('max_turns', 'maxTurns'), ('permission_mode', 'permissionMode'), ('output-schema', 'outputSchema'), ('maxturns', 'maxTurns'), ('Tools', 'tools'), ('MODEL', 'model'))),
        ('{"probe": {}}', 'an agent definition is not valid: agent_defs: expected object, found string "{\\"probe\\": {}}"'),
        ([BASE], 'an agent definition is not valid: agent_defs: expected object, found array'),
        ({'reader': {'descripton': 'Reads', 'prompt': 'x'}, 'writer': {**BASE, 'maxTurns': 'three'}}, 'an agent definition is not valid: agent_defs.reader.description: required (the definition has the keys descripton, prompt); agent_defs.writer.maxTurns: expected integer, found string "three"'),
    ):
        answer = said(agent_defs)
        assert answer == words, f'{json.dumps(agent_defs)}: {answer}'
    for key in ('_model', 'model_', '__tools__', '-skills', 'max_turns_'):
        assert said({'probe': {**BASE, key: 'kept aside'}}) == {'probe': {**BASE, key: 'kept aside'}}, f'{key} is a key set aside, not another spelling'
    unwritten = said({'probe': {**BASE, 'tools': {'Read'}}})
    assert isinstance(unwritten, str) and unwritten.startswith('an agent definition is not valid: agent_defs.probe: cannot be written as JSON ('), unwritten
    def engine(work):
        try: work()
        except (TypeError, ValueError) as error: return str(error)
        return ''
    texts = ('{nope', '{"type": anIdentifierWhereTextIsMeantThatRunsOnWellPastSixtyCharactersOfItsOwn}')
    assert any(len(engine(lambda: json.loads(text))) > 60 for text in texts), 'neither text gives words of the JSON engine longer than the cut'
    for text in texts:
        answer = said({'probe': {**BASE, 'outputSchema': text}})
        assert answer == f'an agent definition is not valid: agent_defs.probe.outputSchema: expected a JSON Schema object or one written as JSON text, and the text given does not parse ({engine(lambda: json.loads(text))})', answer
    class AValueOfTheCallersOwnMakingThatTheJsonEncoderDoesNotWrite: pass
    held = AValueOfTheCallersOwnMakingThatTheJsonEncoderDoesNotWrite()
    answer = said({'probe': {**BASE, 'tools': held}})
    assert len(engine(lambda: json.dumps(held))) > 60 and answer == f'an agent definition is not valid: agent_defs.probe: cannot be written as JSON ({engine(lambda: json.dumps(held))})', answer


def a_whole_number_written_as_a_float():
    args = argv_of(RunOptions(prompt='x', mercury='mercury-not-installed-proof', agent_defs={'probe': {**BASE, 'maxTurns': 3.0, 'effort': 2.0}}))
    sent = args[args.index('--agent-defs') + 1]
    assert '"maxTurns": 3.0' in sent and '"effort": 2.0' in sent, sent
    assert define_agent({**BASE, 'maxTurns': 3.0})['maxTurns'] == 3
    assert said({'probe': {**BASE, 'maxTurns': 2.5}}) == 'an agent definition is not valid: agent_defs.probe.maxTurns: expected integer, found number 2.5'
    print(json.dumps({'sent': sent}), flush=True)


def any_sequence_is_a_list():
    given = {'probe': {**BASE, 'tools': ('Read',), 'disallowedTools': ('Bash',), 'skills': ('review',), 'mcpServers': ('github',)}}
    assert said(given) == {'probe': {**BASE, 'tools': ['Read'], 'disallowedTools': ['Bash'], 'skills': ['review'], 'mcpServers': ['github']}}, said(given)
    assert define_agent(given['probe']) == given['probe']
    echo = define_tool('echo', 'Echo the text', {'type': 'object', 'properties': {'text': {'type': 'string'}}}, lambda arguments: 'ok')
    async def main():
        task = await run('x', mercury=[sys.executable, '-c', 'pass'], tools=[echo], agent_defs=given)
        try: return task.options.agent_defs
        finally: await task.close()
    assert asyncio.run(main())['probe']['tools'] == ['Read', 'mcp__sdk-tools__echo']


def define_agent_says_its_own_words():
    for definition, words in (({'descripton': 'Reads', 'prompt': 'x'}, 'an agent definition is not valid: description: required (the definition has the keys descripton, prompt)'), ({}, 'an agent definition is not valid: description: required (the definition has no keys); prompt: required (the definition has no keys)'), ({**BASE, 'prompt': ''}, 'an agent definition is not valid: prompt: expected text, found an empty string'), ({**BASE, 'max_turns': 3}, 'an agent definition is not valid: max_turns: the key is maxTurns'), ('Reads', 'an agent definition is not valid: the definition: expected object, found string "Reads"'), ({**BASE, 'maxTurns': 0}, 'an agent definition is not valid: maxTurns: expected at least 1, found 0')):
        try: define_agent(definition)
        except ValueError as error: assert str(error) == words, error
        else: raise AssertionError(f'define_agent took {definition}')
    given = {**BASE, 'colour': 'blue', 'outputSchema': {'type': 'object'}, 'schemaMode': 'strict'}
    made = define_agent(given)
    assert made == given and made is not given


def refused_before_anything_starts():
    def serving(): return sum(thread.daemon for thread in threading.enumerate())
    async def main():
        with tempfile.TemporaryDirectory() as scratch:
            marker = os.path.join(scratch, 'started')
            mercury = [sys.executable, '-c', f'open({marker!r}, "w").close()']
            echo = define_tool('echo', 'Echo the text', {'type': 'object', 'properties': {'text': {'type': 'string'}}}, lambda arguments: 'ok')
            for start in (lambda: run('x', mercury=mercury, agent_defs={'reader': {'descripton': 'Reads', 'prompt': 'x'}}), lambda: connect(mercury=mercury, agent_defs={'reader': {'descripton': 'Reads', 'prompt': 'x'}}), lambda: run('x', mercury=mercury, tools=[echo], agent_defs={'reader': {**BASE, 'tools': 'Read'}}), lambda: connect(mercury=mercury, tools=[echo], auto_allow_tools=False, agent_defs={'reader': {**BASE, 'tools': 'Read'}})):
                try: await start()
                except MercuryError as error: assert str(error).startswith('an agent definition is not valid: agent_defs.reader.'), error
                else: raise AssertionError('a definition that is not valid started Mercury')
            await asyncio.sleep(0.1)
            assert not os.path.exists(marker), 'the process was started'
            assert serving() == 0, 'a tool server was left running'
    asyncio.run(main())


def tool_names_join_a_definition():
    echo = define_tool('echo', 'Echo the text', {'type': 'object', 'properties': {'text': {'type': 'string'}}}, lambda arguments: 'ok')
    given = {'reader': {**BASE, 'tools': ['Read']}, 'writer': dict(BASE)}
    async def main():
        task = await run('x', mercury=[sys.executable, '-c', 'pass'], tools=[echo], agent_defs=given)
        try: return task.options.agent_defs
        finally: await task.close()
    assert asyncio.run(main()) == {'reader': {**BASE, 'tools': ['Read', 'mcp__sdk-tools__echo']}, 'writer': BASE}
    assert given == {'reader': {**BASE, 'tools': ['Read']}, 'writer': BASE}


check('every definition of the table is passed on as it came or refused at the key the table names', the_table)
check('a known key in another spelling, a value that cannot be written as JSON and a text that does not parse with the words of the JSON engine whole, a value that is not a mapping of definitions, and two faults at once are refused with the place of each', what_the_package_alone_refuses)
check('a tuple where a list is meant is taken and sent as a list', any_sequence_is_a_list)
check('a whole number written as a float is taken', a_whole_number_written_as_a_float)
check('define_agent says which key is missing or wrong and returns a copy with the keys it does not know', define_agent_says_its_own_words)
check('a definition that is not valid ends run and connect before the process or a tool server starts', refused_before_anything_starts)
check('the names of inline tools join the tools of a definition that lists tools, and the caller\'s definitions are not changed', tool_names_join_a_definition)
if failures: sys.exit(1)

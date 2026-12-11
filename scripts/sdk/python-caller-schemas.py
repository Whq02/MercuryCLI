import asyncio
import json
import sys
from mercury_cli_sdk import MercurySchemaError, RunOptions, argv_of, connect, run, schema_problem, validate, validate_outcome
from mercury_cli_sdk.testing import fixture_outcome_row, start_fixture_server

CASES = json.load(sys.stdin)
failures = []


def check(name, body):
    try:
        body()
        print('PASS Python', name, flush=True)
    except Exception as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


TUPLE = {'type': 'object', 'properties': {'pair': {'type': 'array', 'items': [{'type': 'string'}, {'type': 'integer'}]}}, 'required': ['pair']}
BOOLEAN = {'type': 'object', 'properties': {'anything': True, 'nothing': False}, 'additionalProperties': True}
DESCRIBED = {'$defs': {'step': {'type': 'object', 'properties': {'title': {'type': 'string', 'description': 'A short title', 'default': 'Step'}}}}, 'type': 'object', 'description': 'Steps', 'properties': {'steps': {'type': 'array', 'items': {'$ref': '#/$defs/step'}}, 'rating': {'type': 'integer', 'enum': [1, 2, 3]}}}


def schemas_are_read():
    for schema in (TUPLE, BOOLEAN, DESCRIBED):
        assert schema_problem(schema) is None, schema_problem(schema)
        assert validate(schema, {'pair': ['a', 1], 'anything': 3, 'rating': 2}) == []
        assert validate_outcome(fixture_outcome_row(structured={'pair': ['a', 1], 'rating': 2}), schema)['structured'] == {'pair': ['a', 1], 'rating': 2}
        args = argv_of(RunOptions(prompt='x', schema=schema, mercury='mercury-not-installed-proof'))
        assert '--schema' in args
    assert [issue.path for issue in validate(TUPLE, {'pair': ['a', 'b']})] == ['pair[1]']
    assert [issue.path for issue in validate(DESCRIBED, {'rating': 9})] == ['rating']


def not_a_schema():
    for schema, at in ((5, 'schema must be an object'), ({'type': 'strng'}, 'schema.type'), ({'properties': 5}, 'schema.properties'), ({'required': 'title'}, 'schema.required'), ({'properties': {'title': {'type': 'text'}}}, 'schema.properties.title.type'), ({'items': 5}, 'schema.items'), ({'items': [{'type': 'text'}]}, 'schema.items[0].type')):
        problem = schema_problem(schema)
        assert problem is not None and at in problem, f'{schema}: {problem}'
        try: argv_of(RunOptions(prompt='x', schema=schema, mercury='mercury-not-installed-proof'))
        except MercurySchemaError: pass
        else: raise AssertionError(f'{schema} reached the command line')


def compared_by_value():
    schema = {'type': 'object', 'properties': {'unit': {'enum': [{'unit': 'c'}, {'unit': 'f'}]}, 'pair': {'const': [1, 2]}}, 'required': ['unit']}
    listed = validate(schema, {'unit': {'unit': 'c'}, 'pair': [1, 2]})
    assert listed == [], f'a listed object and list are refused: {listed}'
    unlisted = [issue.path for issue in validate(schema, {'unit': {'unit': 'k'}, 'pair': [2, 1]})]
    assert unlisted == ['unit', 'pair'], f'issues at {unlisted}'
    assert validate_outcome(fixture_outcome_row(structured={'unit': {'unit': 'f'}}), schema)['structured'] == {'unit': {'unit': 'f'}}


def keywords_that_change_another():
    patterned = validate({'type': 'object', 'patternProperties': {'^x-': {'type': 'string'}}, 'additionalProperties': False}, {'x-a': 'b'})
    assert patterned == [], f'a key that a pattern declares is refused: {patterned}'
    tuple_schema = {'type': 'array', 'prefixItems': [{'type': 'string'}, {'type': 'integer'}], 'items': {'type': 'boolean'}}
    whole = validate(tuple_schema, ['a', 1, True, False])
    assert whole == [], f'a tuple with the rest of its items is refused: {whole}'
    wrong = [issue.path for issue in validate(tuple_schema, ['a', 'b', 3])]
    assert wrong == ['[1]', '[2]'], f'issues at {wrong}'


def empty_lists():
    empty = (({'anyOf': []}, 'schema.anyOf'), ({'properties': {'a': {'oneOf': []}}}, 'schema.properties.a.oneOf'), ({'enum': []}, 'schema.enum'), ({'type': []}, 'schema.type'))
    async def main():
        for schema, at in empty:
            problem = schema_problem(schema)
            assert problem is not None and f'{at} must hold at least one' in problem, f'{json.dumps(schema)}: {problem}'
            try: await run('x', schema=schema, mercury='mercury-not-installed-proof')
            except MercurySchemaError: pass
            else: raise AssertionError(f'{json.dumps(schema)} started a run')
        async with await start_fixture_server({'methods': {'initialize': [{'result': {'protocol': 1, 'runner': {'version': 'fixture', 'pid': 1}, 'session_id': 's'}}]}}) as fixture:
            async with await connect(mercury=fixture.mercury) as session:
                for schema, _ in empty:
                    try: await session.prompt('x', schema=schema, timeout=5)
                    except MercurySchemaError: pass
                    else: raise AssertionError(f'{json.dumps(schema)} was sent with a prompt')
                assert [message.get('method') for message in fixture.received] == ['initialize'], fixture.received
    asyncio.run(main())
    assert validate({'anyOf': []}, 5) == []
    assert validate({'properties': {'a': {'oneOf': []}}}, {'a': 5}) == []


def the_table():
    differences = []
    for case in CASES:
        for values, taken in ((case['valid'], True), (case['invalid'], False)):
            for value in values:
                issues = validate(case['schema'], value)
                unread = f" for {case['unread']}, which the package does not read" if 'unread' in case else ''
                if (not issues) != (taken or 'unread' in case): differences.append(f"{case['name']}: the engine {'takes' if taken else 'refuses'} {json.dumps(value)}{unread}, and the package says {[issue.message for issue in issues]}")
    assert not differences, '\n  '.join(differences)


check('a tuple schema, a schema with boolean members and a described schema with references are schemas, are read past, and reach the command line', schemas_are_read)
check('what is not a schema is still refused before anything is sent, with the place of the fault', not_a_schema)
check('an object or a list under enum or const is compared by its value', compared_by_value)
check('patternProperties beside additionalProperties false refuses no key, and prefixItems are read by position with items for the rest', keywords_that_change_another)
check('an empty union, an empty enum and an empty list of types are refused as schemas before anything is sent, by run and by a prompt, and the reader steps over an empty union', empty_lists)
check(f"the {sum(len(case['valid']) + len(case['invalid']) for case in CASES)} values of the {len(CASES)} schemas of the table are taken or refused as the engine of the command line takes or refuses them, and a value only a keyword the package does not read refuses is taken", the_table)
if failures: sys.exit(1)

import sys
from mercury_cli_sdk import MercurySchemaError, RunOptions, argv_of, schema_problem, validate, validate_outcome
from mercury_cli_sdk.testing import fixture_outcome_row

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


check('a tuple schema, a schema with boolean members and a described schema with references are schemas, are read past, and reach the command line', schemas_are_read)
check('what is not a schema is still refused before anything is sent, with the place of the fault', not_a_schema)
if failures: sys.exit(1)

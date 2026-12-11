import dataclasses
import json
import sys
from mercury_cli_sdk import RUN_OPTIONS, RunOptions, argv_of

FROM_TYPESCRIPT = json.load(sys.stdin)
OF_THEIR_OWN_KIND = {'schema': {'type': 'object'}, 'agent_defs': {'reader': {'description': 'Reads', 'prompt': 'Read and report.'}}, 'config': {'theme': 'dark'}, 'config_layers': ['user'], 'extensions': ['x'], 'max_turns': 3, 'budget_usd': 1.5}
failures = []


def check(name, body):
    try:
        body()
        print('PASS Python', name, flush=True)
    except Exception as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


def snake(name):
    return 'continue_' if name == 'continue' else ''.join('_' + letter.lower() if letter.isupper() else letter for letter in name)


def value_for(option):
    if option['field'] in OF_THEIR_OWN_KIND: return OF_THEIR_OWN_KIND[option['field']]
    if option['value'] in ('none', 'optional'): return True
    return ['x'] if option['value'] == 'variadic' else option.get('choices', ['x'])[0]


def the_same_table():
    theirs = [{**option, **({'field': snake(option['field'])} if 'field' in option else {})} for option in FROM_TYPESCRIPT]
    assert RUN_OPTIONS == theirs, 'RUN_OPTIONS differs between the two packages'
    for option in RUN_OPTIONS: assert option['help'].strip() == option['help'] != '' and '\n' not in option['help'], option


def every_field_reaches_its_flag():
    fields = {field.name for field in dataclasses.fields(RunOptions)}
    driven = 0
    for option in RUN_OPTIONS:
        if 'field' not in option: continue
        assert option['field'] in fields, f"RunOptions has no field {option['field']} for {option['flag']}"
        args = argv_of(RunOptions(mercury='mercury-not-installed-proof', **{option['field']: value_for(option)}))
        at = next((index for index, arg in enumerate(args) if arg == option['flag'] or arg.startswith(option['flag'] + '=')), None)
        assert at is not None, f"{option['field']} does not reach {option['flag']}: {args}"
        assert (at < args.index('run')) is (option['flag'] == '--project'), f"{option['flag']} stands on the wrong side of the command word: {args}"
        driven += 1
    assert driven == sum('field' in option for option in RUN_OPTIONS) > 40, driven
    flags = {option['flag'] for option in RUN_OPTIONS}
    for field in sorted(fields - {option.get('field') for option in RUN_OPTIONS}):
        assert '--' + field.rstrip('_').replace('_', '-') not in flags, f'{field} spells a flag of the table and is not named there'


def code_mode_reaches_its_flag():
    for door in ('run', 'runner'):
        args = argv_of(RunOptions(mercury='mercury-not-installed-proof', code_mode=True), door)
        assert '--code-mode' in args and args.index('--code-mode') > args.index(door), f'{door}: {args}'


check('RUN_OPTIONS is the same table in both packages, each option with its help line', the_same_table)
check('every field the table names is a field of RunOptions and reaches the flag the table gives it, and no other field spells a flag', every_field_reaches_its_flag)
check('code_mode starts a run and a hosted session in code mode: the field reaches --code-mode after the command word of each door', code_mode_reaches_its_flag)
if failures: sys.exit(1)

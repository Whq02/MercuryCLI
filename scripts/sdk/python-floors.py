import asyncio
import json
import sys
from typing import get_args, get_type_hints
import mercury_cli_sdk as sdk
from mercury_cli_sdk import MercuryError, connect, generated, support
from mercury_cli_sdk.testing import start_fixture_server

EXPECTED = json.load(sys.stdin)
README = EXPECTED['readme']
failures = []


def check(name, body):
    try:
        result = body()
        if asyncio.iscoroutine(result): asyncio.run(asyncio.wait_for(result, 8))
        print('PASS Python', name, flush=True)
    except (Exception, asyncio.CancelledError) as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


def one_source():
    floors = generated.FEATURE_FLOORS
    assert sdk.FEATURE_FLOORS is floors and support.FEATURE_FLOORS is floors, 'the package holds another table of floors beside the generated one'
    assert floors == EXPECTED['floors'], f'{floors} is not {EXPECTED["floors"]}'
    assert set(get_args(sdk.RunnerFeature)) == set(floors) == set(get_type_hints(sdk.RunnerSupport)), 'RunnerFeature, RunnerSupport and FEATURE_FLOORS name different features'
    for feature, floor in floors.items():
        words = str(support.unsupported_feature(feature, '0.9.0'))
        assert f'needs Mercury {floor} or newer; this runner is 0.9.0' in words, words


def the_table_of_the_readme():
    rows = [line for line in README.split('<!-- floors:start -->')[1].split('<!-- floors:end -->')[0].strip().split('\n')[2:]]
    told = {cells[3].strip('` '): cells[2].strip() for cells in (row.split('|') for row in rows)}
    assert told == generated.FEATURE_FLOORS, f'the table of sdk-py/README.md says {told}'


async def below_and_at_a_floor():
    for version, honoured in (('1.0.0-beta.40', False), ('1.0.0-beta.41', True), ('1.1.6', True), ('a build of its own', True)):
        methods = {'initialize': [{'result': {'protocol': 1, 'runner': {'version': version, 'pid': 1}, 'session_id': 's'}}], 'queue/add': [{'result': {'accepted': True}}]}
        async with await start_fixture_server({'methods': methods}) as fixture:
            async with await connect(mercury=fixture.mercury) as session:
                assert session.supports == {feature: honoured for feature in generated.FEATURE_FLOORS}, f'{version}: {session.supports}'
                try: receipt = await session.send_prompt('x', schema={'type': 'object'})
                except MercuryError as error:
                    assert not honoured and str(error) == f'per-turn schema needs Mercury 1.0.0-beta.41 or newer; this runner is {version} — run `mercury update`', error
                    assert [message.get('method') for message in fixture.received] == ['initialize'], fixture.received
                else: assert honoured and receipt == {'accepted': True}, f'{version}: {receipt}'


check('the floors are the generated table alone, the same in RunnerFeature, RunnerSupport and the words of a refusal', one_source)
check('the table of the README names each floor as the package holds it', the_table_of_the_readme)
check('initialize refuses nothing below a floor: the session opens, supports says what the runner honours, and a schema on one prompt is refused unsent below its floor', below_and_at_a_floor)
if failures: sys.exit(1)

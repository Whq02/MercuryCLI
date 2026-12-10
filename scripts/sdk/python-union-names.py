import asyncio
import re
import sys
import types
from typing import Literal, NotRequired, Union, get_args, get_origin, get_type_hints, is_typeddict
import mercury_cli_sdk as sdk
from mercury_cli_sdk import generated
from mercury_cli_sdk.testing import fixture_outcome_row, fixture_session_row, start_fixture_server

failures = []


def check(name, body):
    try:
        body()
        print('PASS Python', name, flush=True)
    except Exception as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


def pascal(words):
    return ''.join(word[0].upper() + word[1:] for word in re.split(r'[^A-Za-z0-9]+', words) if word)


def literals(hint):
    if get_origin(hint) is Literal: return list(get_args(hint))
    if get_origin(hint) in (Union, types.UnionType):
        parts = [literals(part) for part in get_args(hint)]
        if all(part is not None for part in parts): return [value for part in parts for value in part]
    return None


def label(member):
    hints = get_type_hints(member, include_extras=True)
    listed = [(key, literals(hint)) for key, hint in hints.items() if get_origin(hint) is not NotRequired]
    constants = [pascal(values[0]) for _, values in listed if values is not None and len(values) == 1 and isinstance(values[0], str)]
    if constants: return ''.join(constants)
    for key, values in listed:
        if values is not None and len(values) == 1 and isinstance(values[0], bool): return ('' if values[0] else 'Not') + pascal(key)
    for _, values in listed:
        if values is not None and isinstance(values[0], str): return pascal(values[0])
    return ''.join(pascal(key) for key, _ in listed)


def unions_in(hint):
    if get_origin(hint) in (Union, types.UnionType):
        members = [part for part in get_args(hint) if is_typeddict(part)]
        if len(members) > 1: yield members
        for part in get_args(hint): yield from unions_in(part)
    elif get_origin(hint) in (list, dict):
        for part in get_args(hint): yield from unions_in(part)


def every_union():
    for value in vars(generated).values():
        if is_typeddict(value):
            for hint in get_type_hints(value).values(): yield from unions_in(hint)
        else: yield from unions_in(value)


def no_place_in_a_name():
    numbered = [name for name in generated.__all__ if re.search(r'Choice\d', name)]
    assert numbered == [], f'{len(numbered)} names carry a place: {numbered[:5]}'


def named_from_its_own_literals():
    seen = 0
    for members in every_union():
        seen += 1
        places = set()
        for member in members:
            own = label(member)
            if member.__name__ == own + 'Row': continue
            assert own and member.__name__.endswith(own), f'{member.__name__} is not named from what it holds ({own or "nothing"})'
            places.add(member.__name__[:-len(own)])
        assert len(places) <= 1, f'the members of one union are named for different places: {sorted(places)}'
        assert len({member.__name__ for member in members}) == len(members)
    assert seen >= 20, f'only {seen} unions of shapes were found in the generated types'


def names_a_caller_writes():
    assert get_args(sdk.InputBlock) == (sdk.InputBlockText, sdk.InputBlockImage)
    assert get_args(sdk.PermissionRequestResult) == (sdk.PermissionRequestResultAllow, sdk.PermissionRequestResultDeny)
    assert get_args(sdk.QueueAddResult) == (sdk.QueueAddResultAccepted, sdk.QueueAddResultDuplicate)
    assert get_args(sdk.HookEnding) == (sdk.HookEndingOk, sdk.HookEndingFailed)
    for alone in ('SessionFactsResultBoxLock', 'SessionFactsResultMission_card', 'SessionFactsResultUsageLimit_warning', 'TerminalOutputResultExit_status'):
        assert is_typeddict(getattr(generated, alone)), f'{alone}, the only object of its union, carries the plain name of its place'
    for helper, member in ((sdk.text_block, sdk.InputBlockText), (sdk.image_block, sdk.InputBlockImage), (sdk.allow_permission, sdk.PermissionRequestResultAllow), (sdk.deny_permission, sdk.PermissionRequestResultDeny)):
        assert get_type_hints(helper)['return'] is member, f'{helper.__name__} returns {get_type_hints(helper)["return"]}'


def blocks_in_any_sequence():
    async def main():
        async with await start_fixture_server({'rows': [fixture_session_row(), fixture_outcome_row(answer='ok')], 'inputCount': 1}) as fixture:
            task = await sdk.run((sdk.text_block('hi'),), mercury=fixture.mercury)
            assert (await task.outcome).get('answer') == 'ok'
            assert fixture.received == [{'type': 'prompt', 'content': [{'type': 'text', 'text': 'hi'}]}], fixture.received
    asyncio.run(main())


check('no generated name carries the place of a union member', no_place_in_a_name)
check('every member of a union of shapes is named for its place and from its own literals, a row for its type', named_from_its_own_literals)
check('the names a caller writes: the members of InputBlock, PermissionRequestResult, QueueAddResult and HookEnding, the plain name of a lone object, and what the helpers return', names_a_caller_writes)
check('a prompt of blocks may be any sequence, a tuple included', blocks_in_any_sequence)
if failures: sys.exit(1)

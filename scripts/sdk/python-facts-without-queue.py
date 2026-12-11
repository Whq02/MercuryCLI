import asyncio
import sys
import time
from mercury_cli_sdk import MercuryError, MercuryTimeoutError, connect
from mercury_cli_sdk.testing import fixture_outcome_row, start_fixture_server

ENVELOPE = {'seq': 2, 'timestamp': '2000-01-01T00:00:00.000Z', 'session_id': 'fixture-session'}
INIT = {'protocol': 1, 'runner': {'version': 'fixture', 'pid': 1}, 'session_id': 's'}


async def main():
    outcome = fixture_outcome_row(answer='the answer to another prompt')
    turn = {**ENVELOPE, 'type': 'turn', 'state': 'started', 'turn_id': outcome['turn_id'], 'message_ids': ['another-prompt']}
    rows = [{'jsonrpc': '2.0', 'method': 'row', 'params': turn}, {'jsonrpc': '2.0', 'method': 'row', 'params': outcome}]
    unretrieved = []
    asyncio.get_running_loop().set_exception_handler(lambda loop, context: unretrieved.append(context.get('message')))
    async with await start_fixture_server({'validate': False, 'methods': {'initialize': [{'result': INIT}], 'queue/add': [{'result': {'accepted': True}, 'after': rows}], 'session/facts': [{'result': {}}]}}) as fixture:
        async with await connect(mercury=fixture.mercury) as session:
            started = time.monotonic()
            try: await session.prompt('x', timeout=9)
            except MercuryTimeoutError as error: raise AssertionError(f'the prompt was still waiting after 9 s: {error}')
            except MercuryError as error: assert 'neither queued nor in a turn' in str(error), error
            else: raise AssertionError('the prompt was settled by the turn of another prompt')
            assert time.monotonic() - started < 8, 'the prompt settled only at its own time limit'
    assert unretrieved == [], unretrieved


try:
    asyncio.run(asyncio.wait_for(main(), 20))
    print('PASS Python a prompt the runner no longer holds is settled when session/facts answers with no queue', flush=True)
except (Exception, asyncio.CancelledError) as error:
    print('FAIL Python a prompt the runner no longer holds is settled when session/facts answers with no queue', '\n ', type(error).__name__ + ':', error, flush=True)
    sys.exit(1)

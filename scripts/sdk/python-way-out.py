import copy
import sys
from mercury_cli_sdk import ERROR_CLASSES, MercuryOutcomeError, assert_completed
from mercury_cli_sdk.testing import fixture_outcome_row

BLOCKED = {'message': 'Blocked on the operator: Write asked for an answer nobody could give, so the run could not do what was asked', 'class': 'blocked', 'detail': ['resume when: the ask can be answered — pre-approve a tool at launch with --allowed-tools Write, start in a permission mode that does not stop there with --mode, or run under a host that answers asks (mercury runner)']}
SIGNED_OUT = {'message': 'choose a model · /model, or run a local model — /localsetup sets one up (Ollama, LM Studio, vLLM, llama.cpp)', 'class': 'auth'}
failures = []


def check(name, body):
    try:
        body()
        print('PASS Python', name, flush=True)
    except Exception as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


def raised(row):
    kept = copy.deepcopy(row)
    try: assert_completed(row)
    except MercuryOutcomeError as error:
        assert error.outcome is row and row == kept, 'the outcome row was rewritten'
        assert error.detail == row.get('error', {}).get('detail', []), error.detail
        return str(error).split('\n')
    raise AssertionError('assert_completed took a turn that did not complete')


def denied(*tools):
    return [{'tool': tool, 'call_id': f'call-{index}', 'input': {}} for index, tool in enumerate(tools)]


QUESTION = {'message': 'Blocked on the operator: the run asked «Which database should the project use?» and nobody could answer', 'class': 'blocked', 'detail': ['resume when: the question is answered — put the answer in the prompt and run again, or run under a host that answers asks (mercury runner)']}
ASKED = 'from this package: answer the question yourself with connect(on_permission_request=...), allowing the ask of AskUserQuestion with input.answers, or put the answer in the prompt'


def approve(tools):
    return f'from this package: pre-approve with allowed_tools={tools!r}, choose a mode that does not stop there, or answer each ask yourself with connect(on_permission_request=...)'


def a_blocked_turn():
    lines = raised({**fixture_outcome_row(), 'status': 'blocked', 'error': BLOCKED, 'denials': denied('Bash', 'Write')})
    assert lines == [BLOCKED['message'], *BLOCKED['detail'], approve(['Write'])], f'a tool the turn refused by a rule is not one to pre-approve: {lines}'
    two = {**BLOCKED, 'detail': [BLOCKED['detail'][0].replace('--allowed-tools Write', '--allowed-tools Write,mcp__docs__search')]}
    assert raised({**fixture_outcome_row(), 'status': 'blocked', 'error': two, 'denials': denied('mcp__docs__search', 'Write')})[-1] == approve(['Write', 'mcp__docs__search'])


def a_line_worded_another_way():
    unnamed = 'from this package: choose a mode that does not stop there, or answer each ask yourself with connect(on_permission_request=...)'
    for words in ('pre-approve with --allowed-tools "Write" or a mode', 'use --allowed-tools or --mode', 'pre-approve with --allowed-tools <tool>', 'pass --allowed-tools Write. Or a mode', 'pass --allowed-tools=Write'):
        lines = raised({**fixture_outcome_row(), 'status': 'blocked', 'error': {'message': 'Blocked', 'class': 'blocked', 'detail': [words]}, 'denials': denied('Write')})
        assert lines[-1] == unnamed, f'{words}: {lines[-1]}'
    assert raised({**fixture_outcome_row(), 'status': 'blocked', 'error': BLOCKED, 'denials': denied('Bash')})[-1] == unnamed


def a_question_nobody_answered():
    lines = raised({**fixture_outcome_row(), 'status': 'blocked', 'error': QUESTION, 'denials': denied('AskUserQuestion')})
    assert lines == [QUESTION['message'], *QUESTION['detail'], ASKED], lines
    both = {'message': 'Blocked on the operator', 'class': 'blocked', 'detail': [*QUESTION['detail'], *BLOCKED['detail']]}
    assert raised({**fixture_outcome_row(), 'status': 'blocked', 'error': both, 'denials': denied('AskUserQuestion', 'Write')})[-2:] == [ASKED, approve(['Write'])]
    assert raised({**fixture_outcome_row(), 'status': 'blocked', 'error': {'message': 'Blocked', 'class': 'blocked'}, 'denials': denied('Write')}) == ['Blocked', 'from this package: choose a mode that does not stop there, or answer each ask yourself with connect(on_permission_request=...)']


def a_signed_out_turn():
    lines = raised({**fixture_outcome_row(), 'status': 'failed', 'error': SIGNED_OUT})
    assert lines == [SIGNED_OUT['message'], 'from this package: sign in once in a terminal with `mercury auth login`; `mercury auth status` shows what Mercury holds, and `mercury models` lists the ids the model option takes'], lines


def every_other_class():
    for error_class in ERROR_CLASSES:
        if error_class in ('blocked', 'auth'): continue
        assert raised({**fixture_outcome_row(), 'status': 'failed', 'error': {'message': 'The turn failed', 'class': error_class}}) == ['The turn failed'], error_class
    assert raised({**fixture_outcome_row(), 'status': 'turn_limit'}) == ['turn ended with status turn_limit']


check('a blocked turn ends assert_completed with Mercury\'s words and then the way out in this package\'s names, naming the tools Mercury names and no other', a_blocked_turn)
check('a line about pre-approval worded another way names no tool that the turn did not refuse', a_line_worded_another_way)
check('a question nobody answered gets the words for answering it, and no tool to pre-approve', a_question_nobody_answered)
check('a turn that failed for want of a sign-in ends with the command that signs in', a_signed_out_turn)
check('a turn that did not complete for any other reason carries Mercury\'s words alone, and the outcome row is never rewritten', every_other_class)
if failures: sys.exit(1)

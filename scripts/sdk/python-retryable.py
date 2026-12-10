import sys
from mercury_cli_sdk import ERROR_CLASSES, OUTCOME_STATUSES, is_retryable_outcome
from mercury_cli_sdk.testing import fixture_outcome_row

TRANSIENT = ['rate_limit', 'server', 'idle_timeout', 'cut']
failures = []


def check(name, body):
    try:
        body()
        print('PASS Python', name, flush=True)
    except Exception as error:
        failures.append(name)
        print('FAIL Python', name, '\n ', type(error).__name__ + ':', error, flush=True)


def ended(status, error_class):
    return {**fixture_outcome_row(), 'status': status, 'error': {'message': 'x', 'class': error_class}}


def the_transient_classes_alone():
    answered = [name for name in ERROR_CLASSES if is_retryable_outcome(ended('failed', name))]
    assert answered == TRANSIENT, f'retryable for {answered}'


def the_catch_all_class():
    assert is_retryable_outcome(ended('failed', 'model')) is False, 'a failed outcome of the class model is called retryable'


def an_outcome_that_did_not_fail():
    answered = [status for status in OUTCOME_STATUSES if status != 'failed' and is_retryable_outcome(ended(status, 'server'))]
    assert answered == [], f'retryable for the statuses {answered}'
    assert is_retryable_outcome({**fixture_outcome_row(), 'status': 'failed'}) is False, 'a failed outcome with no error is called retryable'


def a_class_the_package_does_not_list():
    assert is_retryable_outcome(ended('failed', 'quota')) is False, 'a failed outcome of a class the package does not list is called retryable'


check('a failed outcome is retryable for rate_limit, server, idle_timeout and cut, and for no other class the package lists', the_transient_classes_alone)
check('the class model, given to a failure of the model call that has no class of its own, is not retryable', the_catch_all_class)
check('an outcome that did not fail, or failed with no error, is not retryable', an_outcome_that_did_not_fail)
check('a class the package does not list is not retryable', a_class_the_package_does_not_list)
if failures: sys.exit(1)

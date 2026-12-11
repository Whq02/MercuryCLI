from __future__ import annotations
import json
import re
import sys
from dataclasses import dataclass
from typing import Any, Literal, Mapping
from .generated import INPUT_ROW_TYPES, ErrorClass, OutcomeRow
from .parse import Issue, quoted

Door = Literal['run', 'runner']


@dataclass(frozen=True)
class RunExit:
    """How the mercury process ended: its exit code or the signal that ended it, and everything it wrote to stderr."""
    code: int | None
    signal: str | None
    stderr: str


def _stderr_lines(exit: RunExit) -> list[str]:
    return [line.strip() for line in exit.stderr.split('\n') if line.strip()]


class MercuryError(Exception):
    """The base of every error the package raises; RPC errors carry the runner's code and data."""
    def __init__(self, message: str, exit: RunExit | None = None, *, code: int | None = None, data: Any = None):
        super().__init__(message)
        self.exit = exit
        self.code = code
        self.data = data


class MercuryTimeoutError(MercuryError):
    def __init__(self, method: str, timeout: float):
        super().__init__(f'{method}: no answer within {timeout} seconds; check the runner before retrying or increase the timeout')
        self.method = method
        self.timeout = timeout


class MercuryConnectionError(MercuryError):
    pass

def _way_out(outcome: OutcomeRow) -> list[str]:
    error = outcome.get('error', {})
    if error.get('class') == 'auth': return ['from this package: sign in once in a terminal with `mercury auth login`; `mercury auth status` shows what Mercury holds, and `mercury models` lists the ids the model option takes']
    if error.get('class') != 'blocked': return []
    said = '\n'.join(error.get('detail', []))
    named = re.search(r'--allowed-tools (\S+)', said)
    denied = {denial.get('tool') for denial in outcome.get('denials', [])}
    tools = [tool for tool in (named.group(1) if named else '').split(',') if tool in denied]
    lines = ['from this package: answer the question yourself with connect(on_permission_request=...), allowing the ask of AskUserQuestion with input.answers, or put the answer in the prompt'] if 'the question is answered' in said else []
    if tools: lines.append(f'from this package: pre-approve with allowed_tools={tools!r}, choose a mode that does not stop there, or answer each ask yourself with connect(on_permission_request=...)')
    return lines or ['from this package: choose a mode that does not stop there, or answer each ask yourself with connect(on_permission_request=...)']


class MercuryOutcomeError(MercuryError):
    """A turn that did not complete; ``outcome`` is the row as it came, and for a blocked or signed-out turn the message ends with the way out in this package's own names."""
    def __init__(self, outcome: OutcomeRow):
        error = outcome.get('error')
        detail = list(error.get('detail', [])) if error is not None else []
        super().__init__('\n'.join([error['message'] if error is not None else f"turn ended with status {outcome['status']}", *detail, *_way_out(outcome)]))
        self.outcome = outcome
        self.error_class: ErrorClass | None = error['class'] if error is not None else None
        self.detail = detail


class MercuryRefusal(MercuryError):
    """Mercury refused the request: a refused outcome row (``outcome`` set) or an RPC refusal (``outcome`` is None)."""
    def __init__(self, outcome: OutcomeRow | None, exit: RunExit | None = None, *, rpc: Mapping[str, Any] | None = None):
        error: Mapping[str, Any] = rpc or (outcome.get('error', {}) if outcome is not None else {})
        super().__init__(error.get('message', 'The request was refused'), exit, code=error.get('code'), data=error.get('data'))
        self.outcome = outcome
        self.error_class: ErrorClass | str = error.get('class', 'option')
        self.detail: list[str] = list(error.get('detail', []))


class MercuryUsageError(MercuryError):
    """The command line was refused (exit 2) before any row or answer; the message is the CLI's own first stderr line."""
    def __init__(self, exit: RunExit, door: Door = 'run'):
        lines = _stderr_lines(exit)
        super().__init__(lines[0] if lines else f'mercury {door} refused the command line (exit 2) and wrote no reason', exit)
        self.door = door


class MercuryExitError(MercuryError):
    """The process ended before a run produced its outcome row or before a session was closed; the last stderr line is quoted."""
    def __init__(self, exit: RunExit, door: Door = 'run', fallback: str | None = None):
        why = f'ended by {exit.signal}' if exit.signal is not None else f'exited {exit.code if exit.code is not None else "without a code"}'
        lines = _stderr_lines(exit)
        reason = lines[-1] if lines else fallback
        tail = f': {reason}' if reason else ''
        library = ' (Mercury needs the libatomic library: install the package libatomic1 on Debian and Ubuntu with `apt-get install libatomic1`, libatomic on Fedora and RHEL)' if re.search(r'error while loading shared libraries: libatomic\.so\.1\b', reason or '') else ''
        super().__init__(f'mercury {door} {why} before {"an outcome row" if door == "run" else "the session was closed"}{tail}{library}', exit)
        self.door = door


def _searched_on_no_path(command: str, env: Mapping[str, str] | None) -> bool:
    return env is not None and '/' not in command and '\\' not in command and not any((key.upper() if sys.platform == 'win32' else key) == 'PATH' and value for key, value in env.items())


class MercurySpawnError(MercuryError):
    """The mercury process could not be started: no such executable, or no such working directory."""
    def __init__(self, command: str, cause: Exception | str, env: Mapping[str, str] | None = None):
        hint = ''
        if isinstance(cause, FileNotFoundError):
            hint = f" (the env option replaces the child's environment and the one given has no PATH to find {command} on: merge the host's, env={{**os.environ, 'MY_VAR': '1'}})" if _searched_on_no_path(command, env) else ' (install Mercury CLI from https://mercury-cli.ai or pass the executable path in the mercury option)'
        super().__init__(f'could not start {command!r}: {cause}{hint}')
        self.command = command
        if isinstance(cause, Exception): self.__cause__ = cause


class MercuryWireError(MercuryError):
    """A message on the wire was not one the package knows; ``line``, ``reason`` and ``issues`` say what was wrong, and ``sent`` is true when the message at fault is one the host was about to send."""
    def __init__(self, line: str, reason: str, row_type: str | None = None, issues: list[Issue] | None = None, exit: RunExit | None = None, *, words: str | None = None, sent: bool = False):
        detail = '; '.join(f'{issue.path}: {issue.message}' if issue.path else f'row: {issue.message}' if words is None else issue.message for issue in (issues or [])[:3])
        opening = words if words is not None else f'a stdout line is not a row or message the package knows ({reason}{f" {row_type}" if row_type else ""})'
        super().__init__(f'{opening}{f": {detail}" if detail else ""}', exit)
        self.line = line
        self.reason = reason
        self.row_type = row_type
        self.issues: list[Issue] = issues or []
        self.sent = sent


def params_error(method: str, params: Any, issues: list[Issue]) -> MercuryWireError:
    return MercuryWireError(json.dumps(params, default=repr), 'invalid', method, issues, words=f'{method}: the params are not what the method takes', sent=True)


def input_row_error(row: Any, reason: str, type: str | None, issues: list[Issue]) -> MercuryWireError:
    types = ', '.join(INPUT_ROW_TYPES)
    words = f'the {type} row is not what Mercury takes' if reason == 'invalid' else f'{quoted(type)} is not a type of input row ({types})' if reason == 'unknown_type' else f'an input row is an object with a type ({types})'
    return MercuryWireError(json.dumps(row, default=repr), reason, type, issues, words=words, sent=True)

from __future__ import annotations
import asyncio
import atexit
import codecs
import inspect
from datetime import datetime, timezone
import json
import logging
import os
import signal
import time
import weakref
from dataclasses import dataclass, field, replace
from difflib import get_close_matches
from typing import TYPE_CHECKING, Any, Callable, AsyncIterable, AsyncIterator, Literal, Generic, Mapping, Sequence, TypedDict, TypeVar, Unpack, cast, overload
from .errors import MercuryError, MercuryExitError, MercuryRefusal, MercurySpawnError, MercuryUsageError, MercuryWireError, RunExit, input_row_error
from .generated import InputRow, OutcomeRow, SessionRow, TypedOutcome, MAX_LINE_BYTES, PermissionMode, EffortLevel, InputBlock, PromptRowOptions, ShellRowOptions, NoteRowOptions
from .framing import CUT_GRACE, CUT_LINE, read_lines
from .executable import executable_of
from .structured import StructuredSchema, schema_object, validate_outcome
from .helpers import AgentDefinition, ToolDefinition, ToolServer, read_agent_defs, serve_tools
from .parse import Issue, PromptContent, PromptInput, StreamRow, Unread, cap_rows, parse_row, input_row_of

Listener = Callable[[Any], object]
SIDE_EVENTS = ('stderr', 'error', 'end', 'warning')
logger = logging.getLogger(__name__)


def refuse_unknown_keywords(method: str, known: type, given: Mapping[str, Any]) -> None:
    """Raise the TypeError Python raises for a keyword a function does not take: ``known`` is the TypedDict of the keywords ``method`` takes."""
    for key in given:
        if key in known.__annotations__: continue
        near = get_close_matches(key, known.__annotations__, 1)
        raise TypeError(f"{method}() got an unexpected keyword argument '{key}'" + (f". Did you mean '{near[0]}'?" if near else ''))


LISTENER_GRACE = 5.0
INTERRUPT_GRACE = 5.0


def _listener_error(type: str, error: BaseException) -> MercuryError:
    if isinstance(error, MercuryError): return error
    raised = MercuryError(f'a listener for {type} raised {error.__class__.__name__}: {error}')
    raised.__cause__ = error
    return raised


def call_listeners(listeners: dict[str, list[Listener]], type: str, value: Any, started: set[asyncio.Future[Any]], later: Callable[[MercuryError], None] | None = None) -> None:
    """Call each listener of ``type``. What one raises, or what an awaitable it returns raises once the package has run it, ends the run or session unless ``type`` is a side event, which is logged; a task or future a listener returns is the caller's own and is left alone."""
    def settled(awaited: asyncio.Future[Any]) -> None:
        started.discard(awaited)
        if awaited.cancelled():
            logger.warning('a listener for %s was cancelled before it finished', type)
            return
        error = awaited.exception()
        if error is None: return
        if type in SIDE_EVENTS or later is None: logger.error('a listener for %s raised', type, exc_info=error)
        else: later(_listener_error(type, error))
    for listener in tuple(listeners.get(type, [])):
        try:
            returned = listener(value)
            if inspect.isawaitable(returned) and not asyncio.isfuture(returned):
                awaited = asyncio.ensure_future(returned)
                started.add(awaited)
                awaited.add_done_callback(settled)
        except Exception as error:
            if type in SIDE_EVENTS: logger.exception('a listener for %s raised', type)
            elif isinstance(error, MercuryError): raise
            else: raise _listener_error(type, error)


async def settle_listeners(started: set[asyncio.Future[Any]]) -> None:
    """Wait up to ``LISTENER_GRACE`` seconds for the coroutines listeners returned, then cancel the ones still running."""
    running = {awaited for awaited in started if not awaited.done() and awaited is not asyncio.current_task()}
    if not running: return
    _, late = await asyncio.wait(running, timeout=LISTENER_GRACE)
    for awaited in late: awaited.cancel()


@dataclass
class RunOptions:
    """Everything ``run()`` and ``connect()`` accept; each field is one ``mercury run`` option (``continue_`` is ``--continue``)."""
    worktree: bool | str = False
    reasoning_mode: Literal['enabled', 'adaptive', 'disabled'] | None = None
    brief_file: str | None = None
    brief_add_file: str | None = None
    debug: bool | str = False
    replay_to: str | None = None
    restore_files: str | None = None
    tools: list[ToolDefinition] = field(default_factory=list)
    auto_allow_tools: bool = True
    prompt: PromptInput | None = None
    cancel: asyncio.Event | None = None
    mercury: str | list[str] | None = None
    cwd: str | None = None
    env: dict[str, str] | None = None
    input: Literal['rows'] | None = None
    stdin: str | None = None
    project: str | None = None
    model: str | None = None
    effort: EffortLevel | None = None
    mode: PermissionMode | None = None
    agent: str | None = None
    agent_defs: dict[str, AgentDefinition] | None = None
    backup_model: str | None = None
    sovereign: bool = False
    allow_sovereign: bool = False
    allowed_tools: list[str] = field(default_factory=list)
    block_tools: list[str] = field(default_factory=list)
    toolset: list[str] = field(default_factory=list)
    mcp: list[str] = field(default_factory=list)
    only_mcp: bool = False
    brief: str | None = None
    default_brief: bool = False
    brief_add: str | None = None
    schema: str | dict[str, Any] | StructuredSchema[Any] | None = None
    max_turns: int | None = None
    max_rows: int | None = None
    max_time: str | None = None
    budget_usd: float | None = None
    partial: bool = False
    config: str | dict[str, Any] | None = None
    config_layers: list[str] | None = None
    extensions: list[str] = field(default_factory=list)
    session_id: str | None = None
    title: str | None = None
    resume: str | None = None
    continue_: bool = False
    fork: bool = False
    ephemeral: bool = False
    lean: bool = False
    advise: bool = False
    code_mode: bool = False
    no_commands: bool = False
    provider_preview: list[str] = field(default_factory=list)
    log_file: str | None = None
    extra_args: list[str] = field(default_factory=list)
    on_stderr: Callable[[str], object] | None = None


class ConnectKwargs(TypedDict, total=False):
    """The ``RunOptions`` fields ``connect``, ``connect_sync`` and ``prewarm`` accept as keywords; ``schema`` is a named parameter."""
    worktree: bool | str
    reasoning_mode: Literal['enabled', 'adaptive', 'disabled'] | None
    brief_file: str | None
    brief_add_file: str | None
    debug: bool | str
    replay_to: str | None
    restore_files: str | None
    tools: list[ToolDefinition]
    auto_allow_tools: bool
    mercury: str | list[str] | None
    cwd: str | None
    env: dict[str, str] | None
    project: str | None
    model: str | None
    effort: EffortLevel | None
    mode: PermissionMode | None
    agent: str | None
    agent_defs: dict[str, AgentDefinition] | None
    backup_model: str | None
    sovereign: bool
    allow_sovereign: bool
    allowed_tools: list[str]
    block_tools: list[str]
    toolset: list[str]
    mcp: list[str]
    only_mcp: bool
    brief: str | None
    default_brief: bool
    brief_add: str | None
    max_turns: int | None
    max_rows: int | None
    max_time: str | None
    budget_usd: float | None
    partial: bool
    config: str | dict[str, Any] | None
    config_layers: list[str] | None
    extensions: list[str]
    session_id: str | None
    title: str | None
    resume: str | None
    continue_: bool
    fork: bool
    ephemeral: bool
    lean: bool
    advise: bool
    code_mode: bool
    no_commands: bool
    provider_preview: list[str]
    log_file: str | None
    extra_args: list[str]
    on_stderr: Callable[[str], object] | None


class RunKwargs(ConnectKwargs, total=False):
    """The ``RunOptions`` fields ``run`` and ``run_sync`` accept as keywords beside ``prompt`` and ``schema``."""
    cancel: asyncio.Event | None
    input: Literal['rows'] | None
    stdin: str | None


def argv_of(options: RunOptions, door: Literal['run', 'runner'] = 'run') -> list[str]:
    """The exact command line ``run()`` would start for these options."""
    if options.prompt is not None and not isinstance(options.prompt, str): options = replace(options, input='rows')
    args = executable_of(options.mercury, options.env, options.cwd)
    if options.project is not None: args += ['--project', options.project]
    args += ['run', '--format', 'rows'] if door == 'run' else ['runner']
    values = ['model', 'effort', 'mode', 'agent', 'backup_model', 'brief', 'brief_add', 'max_turns', 'max_time', 'session_id', 'title', 'resume', 'log_file', 'input', 'replay_to', 'restore_files', 'reasoning_mode', 'brief_file', 'brief_add_file']
    for name in values:
        value = getattr(options, name)
        if value is not None: args += ['--' + name.replace('_', '-'), str(value)]
    if options.budget_usd is not None: args += ['--budget', str(options.budget_usd)]
    for name in ['sovereign', 'allow_sovereign', 'only_mcp', 'default_brief', 'partial', 'continue_', 'fork', 'ephemeral', 'lean', 'advise', 'code_mode', 'no_commands']:
        if getattr(options, name): args.append('--' + name.rstrip('_').replace('_', '-'))
    for name in ['allowed_tools', 'block_tools', 'toolset', 'mcp', 'provider_preview']:
        flag = '--' + name.replace('_', '-')
        for value in getattr(options, name):
            if value.startswith('-'): raise MercuryError(f"error: option '{flag}' argument '{value}' is invalid.")
            args.append(f'{flag}={value}')
    if options.schema is not None: args += ['--schema', json.dumps(schema_object(options.schema, options.cwd))]
    if options.config is not None: args += ['--config', options.config if isinstance(options.config, str) else json.dumps(options.config)]
    if options.agent_defs is not None: args += ['--agent-defs', json.dumps(read_agent_defs(options.agent_defs))]
    if options.config_layers is not None: args += ['--config-layers', ','.join(options.config_layers)]
    for extension in options.extensions: args += ['--extension', extension]
    for name in ['worktree', 'debug']:
        value = getattr(options, name)
        if value is True: args.append('--' + name)
        elif isinstance(value, str): args += ['--' + name, value]
    args += options.extra_args
    if isinstance(options.prompt, str): args += ['--', options.prompt]
    return args


_live: dict[int, asyncio.subprocess.Process] = {}
_sent: dict[int, str] = {}
_owner_pid = os.getpid()
WINDOWS = os.name == 'nt'


def _reset_after_fork() -> None:
    global _owner_pid
    _owner_pid = os.getpid()
    _live.clear()
    _sent.clear()


def _end_live_children() -> None:
    if os.getpid() != _owner_pid: return
    for pid, child in list(_live.items()):
        if child.returncode is None:
            try: os.kill(pid, signal.SIGTERM)
            except OSError: pass


atexit.register(_end_live_children)
_register_at_fork = getattr(os, 'register_at_fork', None)
if _register_at_fork is not None: _register_at_fork(after_in_child=_reset_after_fork)


def track(child: asyncio.subprocess.Process) -> None:
    if child.pid is not None:
        _live[child.pid] = child
        _sent.pop(child.pid, None)


def untrack(child: asyncio.subprocess.Process) -> None:
    _live.pop(child.pid, None)


def send_signal(child: asyncio.subprocess.Process, name: Literal['SIGINT', 'SIGTERM', 'SIGKILL']) -> None:
    """Send the named signal; on Windows, which delivers none, end the process as Node's child_process does and report the name in the exit receipt."""
    if child.returncode is not None: return
    try:
        if not WINDOWS: child.send_signal(getattr(signal, name))
        elif name == 'SIGKILL': child.kill()
        else: child.terminate()
    except ProcessLookupError: return
    if child.pid is not None: _sent[child.pid] = name


def exit_of(child: asyncio.subprocess.Process, code: int, stderr: str) -> RunExit:
    """The exit receipt: the signal that ended the child, or its code; on Windows a child the package ended reports the signal it sent."""
    sent = _sent.pop(child.pid, None) if child.pid is not None else None
    if code < 0 and not WINDOWS:
        try: name = signal.Signals(-code).name
        except ValueError: name = f'SIG{-code}'
        return RunExit(None, name, stderr)
    if WINDOWS and sent is not None and code == 1: return RunExit(None, sent, stderr)
    return RunExit(code, None, stderr)


_USAGE_KEYS = ('input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens')


def interrupted_outcome(rows: list[StreamRow], started_at: float, now: float | None = None) -> OutcomeRow:
    """The outcome row of a turn the package interrupted when the child ended by the signal before writing its own."""
    at = time.time() if now is None else now
    opened = [row for row in rows if row['type'] == 'turn' and row.get('state') == 'started' and 'parent_call_id' not in row]
    turn = opened[-1] if opened else None
    steps = [row for row in rows if row['type'] == 'step' and 'parent_call_id' not in row and (turn is None or row.get('seq', 0) > turn.get('seq', 0))]
    usage: dict[str, int] = dict.fromkeys(_USAGE_KEYS, 0)
    models: dict[str, dict[str, int]] = {}
    for step in steps:
        model = models.setdefault(str(step.get('model')), {**dict.fromkeys(_USAGE_KEYS, 0), 'web_searches': 0})
        for key in _USAGE_KEYS:
            usage[key] += int(step['usage'][key])
            model[key] += int(step['usage'][key])
        if 'reasoning_output_tokens' in step['usage']:
            reasoning = int(step['usage']['reasoning_output_tokens'])
            usage['reasoning_output_tokens'] = usage.get('reasoning_output_tokens', 0) + reasoning
            model['reasoning_output_tokens'] = model.get('reasoning_output_tokens', 0) + reasoning
    last = rows[-1] if rows else None
    started = datetime.fromisoformat(str(turn['timestamp']).replace('Z', '+00:00')).timestamp() if turn else started_at
    row = {'type': 'outcome', 'seq': int(last.get('seq', 0) if last else 0) + 1, 'timestamp': datetime.fromtimestamp(at, timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z'), 'session_id': str(last.get('session_id', '')) if last else '', 'turn': int(turn.get('turn', max(1, len(opened)))) if turn else max(1, len(opened)), 'schema': 1, 'turn_id': str(turn['turn_id']) if turn else '', 'status': 'interrupted', 'error': {'message': 'Interrupted', 'class': 'interrupt'}, 'steps': len(steps), 'wall_ms': max(0, int((at - started) * 1000)), 'usage': usage, 'models': models, 'denials': []}
    return cast(OutcomeRow, row)


async def end_child(child: asyncio.subprocess.Process) -> int:
    """Terminate a child that must not go on, escalating to SIGKILL after a second, and return its exit code."""
    send_signal(child, 'SIGTERM')
    try: return await asyncio.wait_for(asyncio.shield(child.wait()), 1)
    except asyncio.TimeoutError:
        send_signal(child, 'SIGKILL')
        return await child.wait()


def child_env(env: dict[str, str] | None, platform: str | None = None) -> dict[str, str] | None:
    win = WINDOWS if platform is None else platform == 'win32'
    if env is None or not win or any(key.upper() == 'SYSTEMROOT' for key in env): return env
    root = os.environ.get('SystemRoot')
    return env if root is None else {**env, 'SystemRoot': root}


async def spawn(args: list[str], options: RunOptions) -> asyncio.subprocess.Process:
    if options.cwd is not None and not os.path.isdir(options.cwd): raise MercurySpawnError(args[0], f'the working directory does not exist: {options.cwd}')
    try:
        child = await asyncio.create_subprocess_exec(*args, cwd=options.cwd, env=child_env(options.env), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, limit=MAX_LINE_BYTES)
    except OSError as error:
        raise MercurySpawnError(args[0], error, options.env) from error
    track(child)
    return child


async def read_stderr(handle: Any) -> None:
    """Append the child's standard error to ``handle.stderr`` as it arrives, emitting each decoded chunk as ``'stderr'`` and to ``on_stderr``."""
    decoder = codecs.getincrementaldecoder('utf-8')(errors='replace')
    pending = ''
    def deliver(text: str, final: bool = False) -> None:
        nonlocal pending
        joined = pending + text
        pending = '' if final or not joined.endswith('\r') else '\r'
        delivered = joined[:len(joined) - len(pending)].replace('\r\n', '\n')
        if not delivered: return
        handle.stderr += delivered
        handle._emit('stderr', delivered)
        if handle.options.on_stderr is not None: call_listeners({'stderr': [handle.options.on_stderr]}, 'stderr', delivered, handle._listening)
    while chunk := await handle._stderr.read(65536): deliver(decoder.decode(chunk))
    deliver(decoder.decode(b'', final=True), True)


def settle(future: asyncio.Future[Any], settled: tuple[bool, Any]) -> None:
    if settled[0]:
        future.set_exception(settled[1])
        future.exception()
    else: future.set_result(settled[1])


class Settles:
    _waits: tuple[str, ...] = ()
    _loop: asyncio.AbstractEventLoop
    _settled: dict[str, tuple[bool, Any]]
    _mine: dict[str, weakref.WeakKeyDictionary[Any, asyncio.Future[Any]]]
    _open: dict[str, list[asyncio.Future[Any]]]

    def _arm(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._settled = {}
        self._mine = {name: weakref.WeakKeyDictionary() for name in self._waits}
        self._open = {name: [] for name in self._waits}

    if not TYPE_CHECKING:
        def __getattr__(self, name):
            return self._waiter(name) if name in self._waits else object.__getattribute__(self, name)

    def _waiter(self, name: str) -> asyncio.Future[Any]:
        try: home = asyncio.get_running_loop() is self._loop
        except RuntimeError: home = False
        reader: Any = (asyncio.current_task() if home else None) or self
        future = self._mine[name].get(reader)
        if future is None or future.cancelled():
            future = self._mine[name][reader] = self._loop.create_future()
            if name in self._settled: settle(future, self._settled[name])
            else:
                if home: self._open[name][:] = [waiter for waiter in self._open[name] if not waiter.done()]
                self._open[name].append(future)
        return future

    def _settle(self, name: str, value: Any = None, error: BaseException | None = None) -> None:
        self._settled[name] = (error is not None, value if error is None else error)
        for future in self._open[name]:
            if not future.done(): settle(future, self._settled[name])
        del self._open[name][:]


class MercuryRun(Settles):
    """One ``mercury run`` process: an async iterator of its rows, with ``outcome``, ``session`` and ``exit`` awaitable."""
    _waits = ('outcome', 'session', 'exit')
    outcome: asyncio.Future[OutcomeRow]
    session: asyncio.Future[SessionRow]
    exit: asyncio.Future[RunExit]

    def __init__(self, child: asyncio.subprocess.Process, options: RunOptions, tools: ToolServer | None = None):
        self._tools = tools
        self.child = child
        assert child.stdin is not None and child.stdout is not None and child.stderr is not None
        self._stdin = child.stdin
        self._stdout = child.stdout
        self._stderr = child.stderr
        self.options = options
        self.rows: list[StreamRow] = []
        self.stderr = ''
        self.error: MercuryError | None = None
        self._arm()
        self._ended = asyncio.Event()
        self._listeners: dict[str, list[Listener]] = {}
        self._listening: set[asyncio.Future[Any]] = set()
        self._unread = Unread(options.max_rows)
        self._arrived = asyncio.Event()
        self._input_task: asyncio.Task[None] | None = None
        self._interrupt_requested = False
        self._interrupt_sent = False
        self._unready: asyncio.TimerHandle | None = None
        self._ending: asyncio.Future[int] | None = None
        self._started_at = time.time()
        self._sent = 0
        self._reader = asyncio.create_task(self._read())
        self._cancel_task = asyncio.create_task(self._watch_cancel(options.cancel)) if options.cancel is not None else None

    def on(self, type: str, listener: Listener) -> MercuryRun:
        """Listen for one row type, ``'row'`` (every row), ``'error'`` or ``'end'``."""
        self._listeners.setdefault(type, []).append(listener)
        return self

    def off(self, type: str, listener: Listener) -> MercuryRun:
        if listener in self._listeners.get(type, []): self._listeners[type].remove(listener)
        return self

    def _emit(self, type: str, value: Any) -> None:
        call_listeners(self._listeners, type, value, self._listening, self._listener_failed)

    def _listener_failed(self, error: MercuryError) -> None:
        if 'exit' in self._settled:
            logger.error('%s', error)
            return
        if self.error is not None: return
        self.error = error
        self._stdin.close()
        self._end()

    def _end(self) -> None:
        if self._ending is None: self._ending = asyncio.ensure_future(end_child(self.child))

    async def _watch_cancel(self, event: asyncio.Event) -> None:
        try:
            await event.wait()
            self.interrupt()
        except asyncio.CancelledError: pass

    async def _read(self) -> None:
        stderr = asyncio.create_task(read_stderr(self))
        last: OutcomeRow | None = None
        cut = False
        try:
            async for line, whole in read_lines(self._stdout):
                if not line.strip(): continue
                read = parse_row(line)
                if not read.ok:
                    if not whole and read.reason == 'not_json':
                        cut = True
                        continue
                    raise MercuryWireError(line, read.reason or 'invalid', read.type, read.issues)
                row = read.row
                assert row is not None
                self.rows.append(row)
                cap_rows(self.rows, self.options.max_rows)
                if row['type'] == 'session' and 'session' not in self._settled:
                    self._settle('session', row)
                    if self._interrupt_requested: self.interrupt()
                if row['type'] == 'outcome': last = row
                self._unread.add(row)
                self._arrived.set()
                self._emit('row', row)
                self._emit(row['type'], row)
        except Exception as error:
            self.error = error if isinstance(error, MercuryError) else MercuryWireError('', 'invalid', issues=[Issue('', str(error))])
            self._stdin.close()
            await end_child(self.child)
        if cut:
            try: await asyncio.wait_for(self.child.wait(), CUT_GRACE)
            except asyncio.TimeoutError:
                self._stdin.close()
                await end_child(self.child)
        code = await self.child.wait()
        untrack(self.child)
        if self._tools: await self._tools.close()
        await stderr
        exit = exit_of(self.child, code, self.stderr)
        if self.error is None and last is None and self._interrupt_sent and (exit.signal == 'SIGINT' or exit.code == 130):
            last = interrupted_outcome(self.rows, self._started_at)
            self.rows.append(last)
            self._unread.add(last)
            try:
                self._emit('row', last)
                self._emit('outcome', last)
            except MercuryError as error: self.error = error
        if self.error is None:
            if last and last['status'] == 'refused': self.error = MercuryRefusal(last, exit)
            elif last is None: self.error = MercuryUsageError(exit) if code == 2 else MercuryExitError(exit, 'run', 'no input row was sent before stdin was closed' if self.options.input == 'rows' and self._sent == 0 and not self.rows else CUT_LINE if cut else None)
        if self.error is None and last is not None:
            try: last = validate_outcome(last, self.options.schema, self.options.cwd)
            except Exception as error: self.error = error if isinstance(error, MercuryError) else MercuryError(str(error), exit)
        if self.error:
            self.error.exit = exit
            self._settle('outcome', error=self.error)
            if 'session' not in self._settled: self._settle('session', error=self.error)
            self._emit('error', self.error)
        else:
            assert last is not None
            self._settle('outcome', last)
            if 'session' not in self._settled: self._settle('session', error=MercuryExitError(exit))
        self._settle('exit', exit)
        self._ended.set()
        if self._cancel_task: self._cancel_task.cancel()
        if self._input_task: self._input_task.cancel()
        if self._unready: self._unready.cancel()
        self._arrived.set()
        self._emit('end', exit)

    async def _feed(self, prompt: Sequence[InputBlock] | AsyncIterable[str | InputRow]) -> None:
        try:
            if isinstance(prompt, Sequence): await self.send_prompt(prompt)
            else:
                async for row in prompt:
                    if 'exit' in self._settled: break
                    await self.send({'type': 'prompt', 'content': row} if isinstance(row, str) else row)
            self.close_input()
        except asyncio.CancelledError: raise
        except Exception as error:
            if 'exit' not in self._settled:
                self.error = error if isinstance(error, MercuryError) else MercuryError(str(error))
                await end_child(self.child)
        finally:
            close = getattr(prompt, 'aclose', None)
            if close is not None: await close()

    async def send(self, row: InputRow) -> None:
        """Write one input row to a run started with ``input='rows'``."""
        if 'exit' in self._settled or self.child.returncode is not None or self.options.input != 'rows' or self._stdin.is_closing(): raise MercuryError('input rows is not open')
        read = input_row_of(row)
        if not read.ok: raise input_row_error(row, read.reason or 'invalid', read.type, read.issues)
        try:
            self._stdin.write((json.dumps(row) + '\n').encode())
            await self._stdin.drain()
            self._sent += 1
        except OSError as error: raise MercuryError(str(error), self._settled['exit'][1] if 'exit' in self._settled else None) from error

    async def send_prompt(self, content: PromptContent, **options: Unpack[PromptRowOptions]) -> None:
        """Write a prompt row; the keywords are its optional fields (``id``, ``priority``, ``schema``, ``sent_at``, ``origin``)."""
        refuse_unknown_keywords('send_prompt', PromptRowOptions, options)
        await self.send(cast(InputRow, {**options, 'type': 'prompt', 'content': content if isinstance(content, str) else list(content)}))

    async def send_shell(self, command: str, **options: Unpack[ShellRowOptions]) -> None:
        """Write a shell row; the keywords are its optional fields (``id``, ``priority``, ``sent_at``, ``origin``)."""
        refuse_unknown_keywords('send_shell', ShellRowOptions, options)
        await self.send(cast(InputRow, {**options, 'type': 'shell', 'command': command}))

    async def send_note(self, to: str, content: str, **options: Unpack[NoteRowOptions]) -> None:
        """Write a note row to an agent of the run; the keyword is its optional ``id``."""
        refuse_unknown_keywords('send_note', NoteRowOptions, options)
        await self.send(cast(InputRow, {**options, 'type': 'note', 'to': to, 'content': content}))

    def close_input(self) -> None:
        """End stdin; the run finishes its queued work and exits."""
        self._stdin.close()

    def clear_rows(self) -> None:
        self.rows.clear()
        self._unread.clear()

    def interrupt(self) -> None:
        """End the running turn with SIGINT; before the session row arrives the signal waits for it, so the turn ends as ``interrupted`` rather than killing a booting CLI, and a process that has written no session row ``INTERRUPT_GRACE`` seconds later is ended as ``terminate`` ends it."""
        if self._tools: self._tools.cancel()
        if 'exit' in self._settled: return
        if 'session' not in self._settled:
            if not self._interrupt_requested:
                self._interrupt_requested = True
                if not self._loop.is_closed(): self._loop.call_soon_threadsafe(self._bound_unready)
            return
        if self.child.returncode is None:
            send_signal(self.child, 'SIGINT')
            self._interrupt_sent = True

    def _bound_unready(self) -> None:
        self._unready = self._loop.call_later(INTERRUPT_GRACE, self._end_unready)

    def _end_unready(self) -> None:
        if 'session' not in self._settled and 'exit' not in self._settled: self._end()

    async def _interrupt_bounded(self) -> None:
        """``interrupt()``, then end a process that still runs ``INTERRUPT_GRACE`` seconds later, whether or not the signal reached it."""
        self.interrupt()
        if not (await asyncio.wait({self.exit}, timeout=INTERRUPT_GRACE))[0]: self._end()

    def terminate(self) -> None:
        """End the process with SIGTERM (on Windows, terminate it); returns at once, the exit is awaited through ``exit``."""
        send_signal(self.child, 'SIGTERM')

    def kill(self) -> None:
        """End the process with SIGKILL (on Windows, terminate it); returns at once, the exit is awaited through ``exit``."""
        send_signal(self.child, 'SIGKILL')

    async def close(self) -> None:
        """End stdin and wait for the exit; SIGTERM after five seconds, SIGKILL after ten. Async listeners still running then have five seconds to finish before they are cancelled."""
        self.close_input()
        try: await asyncio.wait_for(self._ended.wait(), 5)
        except asyncio.TimeoutError:
            self.terminate()
            try: await asyncio.wait_for(self._ended.wait(), 5)
            except asyncio.TimeoutError:
                self.kill()
                await self._ended.wait()
        await settle_listeners(self._listening)

    async def __aenter__(self) -> MercuryRun:
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await self.close()

    def __aiter__(self) -> AsyncIterator[StreamRow]:
        return self

    async def __anext__(self) -> StreamRow:
        while not self._unread:
            if 'exit' in self._settled:
                if self.error: raise self.error
                raise StopAsyncIteration
            self._arrived.clear()
            await self._arrived.wait()
        return self._unread.take()


T = TypeVar('T')


class TypedRun(MercuryRun, Generic[T]):
    outcome: asyncio.Future[TypedOutcome[T]]

    async def __aenter__(self) -> TypedRun[T]: return self


@overload
async def run(prompt: PromptInput | None = None, *, schema: StructuredSchema[T], options: RunOptions | None = None, **kwargs: Unpack[RunKwargs]) -> TypedRun[T]: ...
@overload
async def run(prompt: PromptInput | None = None, *, schema: str | dict[str, Any] | None = None, options: RunOptions | None = None, **kwargs: Unpack[RunKwargs]) -> MercuryRun: ...
async def run(prompt: PromptInput | None = None, *, schema: StructuredSchema[Any] | str | dict[str, Any] | None = None, options: RunOptions | None = None, **kwargs: Unpack[RunKwargs]) -> MercuryRun:
    """Start ``mercury run`` for a prompt (or ``input='rows'`` for streamed input) and return its handle once the process has started."""
    overrides: dict[str, Any] = dict(kwargs)
    if prompt is not None: overrides['prompt'] = prompt
    if schema is not None: overrides['schema'] = schema
    opts = replace(options, **overrides) if options is not None else RunOptions(**overrides)
    if opts.prompt is not None and not isinstance(opts.prompt, str): opts = replace(opts, input='rows')
    if opts.input not in (None, 'rows'): raise MercuryError('input must be rows')
    if opts.input == 'rows' and opts.stdin is not None: raise MercuryError('stdin text cannot be combined with input rows')
    if opts.schema is not None and not isinstance(opts.schema, StructuredSchema): opts = replace(opts, schema=schema_object(opts.schema, opts.cwd))
    opts, tools = await prepare_tools(opts)
    try: child = await spawn(argv_of(opts), opts)
    except BaseException:
        if tools: await tools.close()
        raise
    assert child.stdin is not None
    handle = TypedRun[Any](child, opts, tools)
    if opts.stdin is not None:
        child.stdin.write(opts.stdin.encode())
        await child.stdin.drain()
    if opts.input != 'rows': child.stdin.close()
    if opts.prompt is not None and not isinstance(opts.prompt, str): handle._input_task = asyncio.create_task(handle._feed(opts.prompt))
    return handle


async def prepare_tools(options: RunOptions) -> tuple[RunOptions, ToolServer | None]:
    if not options.tools: return options, None
    names = [f'mcp__sdk-tools__{tool.name}' for tool in options.tools]
    agents = options.agent_defs
    if options.auto_allow_tools and agents is not None:
        agents = {name: cast(AgentDefinition, {**agent, 'tools': list(dict.fromkeys([*agent['tools'], *names]))}) if 'tools' in agent else agent for name, agent in read_agent_defs(agents).items()}
    server = await serve_tools(options.tools)
    return replace(options, mcp=[*options.mcp, server.mcp], allowed_tools=list(dict.fromkeys([*options.allowed_tools, *names])) if options.auto_allow_tools else list(options.allowed_tools), agent_defs=agents), server


def warm_options(options: RunOptions) -> RunOptions:
    return replace(options, env={**(options.env if options.env is not None else os.environ), 'MERCURY_CONCOURSE_WORKER': '1'})

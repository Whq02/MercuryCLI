from __future__ import annotations
import asyncio
import base64
from pathlib import Path
import hmac
import inspect
import json
import logging
import secrets
import threading
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Annotated, Any, Awaitable, Callable, Literal, Mapping, NotRequired, Required, TypedDict, Union, get_args, get_origin, get_type_hints, is_typeddict, cast
from types import UnionType
from .errors import MercuryError
from .parse import Issue, clipped, quoted, validate
from .generated import EFFORT_LEVELS, PERMISSION_MODES, InputBlockImage, InputBlockText, PermissionMode, EffortLevel, PermissionRequestResultAllow, PermissionRequestResultDeny
from .structured import schema_problem
from .version import __version__


class AgentDefinition(TypedDict):
    """An inline agent for ``agent_defs``: the same keys as an agent definition file."""
    description: str
    prompt: str
    model: NotRequired[str]
    effort: NotRequired[EffortLevel | int]
    tools: NotRequired[list[str]]
    disallowedTools: NotRequired[list[str]]
    permissionMode: NotRequired[PermissionMode]
    instructionProfile: NotRequired[Literal['auto', 'native']]
    mcpServers: NotRequired[list[Any]]
    hooks: NotRequired[Any]
    maxTurns: NotRequired[int]
    skills: NotRequired[list[str]]
    initialPrompt: NotRequired[str]
    standingRule: NotRequired[str]
    memory: NotRequired[Literal['user', 'project', 'local']]
    background: NotRequired[bool]
    isolation: NotRequired[Literal['worktree']]
    outputSchema: NotRequired[dict[str, Any] | str]
    schemaMode: NotRequired[Literal['permissive', 'strict']]


_AGENT_SCHEMA: dict[str, Any] = {
    'type': 'object',
    'properties': {
        'description': {'type': 'string'},
        'prompt': {'type': 'string'},
        'model': {'type': 'string'},
        'effort': {'type': ['string', 'integer']},
        'tools': {'type': 'array', 'items': {'type': 'string'}},
        'disallowedTools': {'type': 'array', 'items': {'type': 'string'}},
        'permissionMode': {'type': 'string', 'enum': PERMISSION_MODES},
        'instructionProfile': {'type': 'string', 'enum': ['auto', 'native']},
        'mcpServers': {'type': 'array', 'items': {'type': ['string', 'object']}},
        'maxTurns': {'type': 'integer', 'minimum': 1},
        'skills': {'type': 'array', 'items': {'type': 'string'}},
        'initialPrompt': {'type': 'string'},
        'standingRule': {'type': 'string'},
        'memory': {'type': 'string', 'enum': ['user', 'project', 'local']},
        'background': {'type': 'boolean'},
        'isolation': {'type': 'string', 'enum': ['worktree']},
        'outputSchema': {'type': ['object', 'string']},
        'schemaMode': {'type': 'string', 'enum': ['permissive', 'strict']},
        'hooks': {},
    },
}


def _spelt(key: str) -> str:
    return key.replace('_', '').replace('-', '').lower()


def _agent_problems(given: Any, at: str) -> list[Issue]:
    try: definition = json.loads(json.dumps(given), parse_float=lambda text: int(float(text)) if float(text).is_integer() else float(text))
    except (TypeError, ValueError) as error: return [Issue(at, f'cannot be written as JSON ({clipped(str(error))})')]
    issues = validate(_AGENT_SCHEMA, definition, at)
    if not isinstance(definition, dict): return issues
    agent = cast(dict[str, Any], definition)
    known = _AGENT_SCHEMA['properties']
    def place(key: str) -> str: return key if at == '' else f'{at}.{key}'
    for key in ('description', 'prompt'):
        if key not in agent: issues.append(Issue(place(key), f"required (the definition has {'the keys ' + clipped(', '.join(agent)) if agent else 'no keys'})"))
        elif agent[key] == '': issues.append(Issue(place(key), 'expected text, found an empty string'))
    if isinstance(agent.get('model'), str) and agent['model'].strip() == '': issues.append(Issue(place('model'), 'expected text, found a blank string'))
    for key in agent:
        right = None if key in known or key[:1] in '_-' or key[-1:] in '_-' else next((name for name in known if _spelt(name) == _spelt(key)), None)
        if right is not None: issues.append(Issue(place(key), f'the key is {right}'))
    effort = agent.get('effort')
    if isinstance(effort, str) and effort not in EFFORT_LEVELS: issues.append(Issue(place('effort'), f"expected one of {', '.join(json.dumps(level) for level in EFFORT_LEVELS)} or a whole number, found {quoted(effort)}"))
    output = agent.get('outputSchema')
    if isinstance(output, (str, dict)):
        schema: Any = output
        problem: str | None = None
        if isinstance(output, str):
            try: schema = json.loads(output)
            except ValueError as error: problem = f'expected a JSON Schema object or one written as JSON text, and the text given does not parse ({clipped(str(error))})'
        if problem is None: problem = schema_problem(schema)
        if problem is not None: issues.append(Issue(place('outputSchema'), problem))
    return issues


def _agent_refusal(issues: list[Issue]) -> str | None:
    if not issues: return None
    return 'an agent definition is not valid: ' + '; '.join(f'{issue.path or "the definition"}: {issue.message}' for issue in issues[:3]) + (f'; and {len(issues) - 3} more' if len(issues) > 3 else '')


def read_agent_defs(agent_defs: Any) -> dict[str, AgentDefinition]:
    """Return ``agent_defs`` when every definition in it is valid; raise ``MercuryError`` naming the definition and the key otherwise."""
    shape = validate({'type': 'object'}, agent_defs, 'agent_defs')
    words = _agent_refusal(shape or [issue for name, definition in cast(dict[str, Any], agent_defs).items() for issue in _agent_problems(definition, f'agent_defs.{name}')])
    if words is not None: raise MercuryError(words)
    return cast(dict[str, AgentDefinition], agent_defs)


def define_agent(definition: AgentDefinition) -> AgentDefinition:
    """Check an inline agent definition (a description, a prompt, and the types of the keys the package knows) and return a copy."""
    words = _agent_refusal(_agent_problems(definition, ''))
    if words is not None: raise ValueError(words)
    return definition.copy()


class ToolResult(TypedDict):
    """What an inline tool returns when it needs more than a string: MCP text content and an optional error flag."""
    content: list[dict[str, Any]]
    isError: NotRequired[bool]


@dataclass
class ToolContext:
    cancelled: asyncio.Event


ToolExecute = Callable[[dict[str, Any]], str | ToolResult | Awaitable[str | ToolResult]] | Callable[[dict[str, Any], ToolContext], str | ToolResult | Awaitable[str | ToolResult]]


def _schema(annotation: Any) -> dict[str, Any]:
    origin, args = get_origin(annotation), get_args(annotation)
    if origin in (Required, NotRequired): return _schema(args[0])
    if origin is Annotated:
        return {**_schema(args[0]), **({'description': next(x for x in args[1:] if isinstance(x, str))} if any(isinstance(x, str) for x in args[1:]) else {})}
    if annotation is Any: return {}
    primitives = {str: 'string', int: 'integer', float: 'number', bool: 'boolean', type(None): 'null'}
    if annotation in primitives: return {'type': primitives[annotation]}
    if origin in (Union, UnionType): return {'anyOf': [_schema(x) for x in args]}
    if origin is Literal: return {'enum': list(args)}
    if origin is list: return {'type': 'array', 'items': _schema(args[0])}
    if origin is dict and args[0] is str: return {'type': 'object', 'additionalProperties': _schema(args[1])}
    if is_typeddict(annotation):
        hints = get_type_hints(annotation, include_extras=True)
        def required(key: str, value: Any) -> bool:
            while get_origin(value) is Annotated: value = get_args(value)[0]
            if get_origin(value) is NotRequired: return False
            if get_origin(value) is Required: return True
            return key in annotation.__required_keys__
        return {'type': 'object', 'properties': {key: _schema(value) for key, value in hints.items()}, 'required': [key for key, value in hints.items() if required(key, value)], 'additionalProperties': False}
    raise ValueError(f'unsupported tool annotation: {annotation}')


def _not_required(value: Any) -> bool:
    while get_origin(value) is Annotated: value = get_args(value)[0]
    return get_origin(value) is NotRequired


def tool_schema(value: Mapping[str, Any] | type) -> dict[str, Any]:
    if isinstance(value, Mapping):
        if value and not all(isinstance(item, type) or get_origin(item) is not None or item is Any for item in value.values()): return dict(value)
        return {'type': 'object', 'properties': {key: _schema(item) for key, item in value.items()}, 'required': [key for key, item in value.items() if not _not_required(item)], 'additionalProperties': False}
    return _schema(value)


@dataclass(frozen=True)
class ToolDefinition:
    """An inline tool: its MCP name, description, JSON Schema for the input, and the function that runs it."""
    name: str
    description: str
    input_schema: dict[str, Any]
    execute: ToolExecute


def define_tool(name: str, description: str, input_schema: Mapping[str, Any] | type, execute: ToolExecute) -> ToolDefinition:
    """Build a ``ToolDefinition``; ``execute`` may be sync or async and return a string or a ``ToolResult``."""
    if not name.strip(): raise ValueError('a tool needs a name')
    return ToolDefinition(name, description, tool_schema(input_schema), execute)


@dataclass
class ToolServer:
    """A loopback MCP server for inline tools; pass ``mcp`` to ``run(mcp=[...])`` and ``close()`` it when done."""
    config: dict[str, Any]
    mcp: str
    _server: ThreadingHTTPServer
    _thread: threading.Thread
    _pending: dict[Any, ToolContext]
    _loop: asyncio.AbstractEventLoop | None = None
    _closed: bool = False

    def cancel(self) -> None:
        def _set() -> None:
            for context in list(self._pending.values()): context.cancelled.set()
        try: same_loop = asyncio.get_running_loop() is self._loop
        except RuntimeError: same_loop = False
        if not same_loop and self._loop is not None and self._loop.is_running(): self._loop.call_soon_threadsafe(_set)
        else: _set()

    async def close(self) -> None:
        if self._closed: return
        self._closed = True
        self.cancel()
        await asyncio.to_thread(self._server.shutdown)
        self._server.server_close()
        self._thread.join()

    async def __aenter__(self) -> ToolServer: return self
    async def __aexit__(self, *exc: Any) -> None: await self.close()


logger = logging.getLogger(__name__)


def _tool_server_error_text(error: Exception) -> str:
    if isinstance(error, MercuryError): return f'{type(error).__name__}: {error}'
    return f'{type(error).__name__}: see the server log'


async def serve_tools(tools: list[ToolDefinition], name: str = 'sdk-tools') -> ToolServer:
    """Serve inline tools over bearer-authenticated loopback MCP HTTP; the event loop must keep running while tools execute."""
    if len({t.name for t in tools}) != len(tools): raise ValueError('duplicate tool name')
    token = secrets.token_hex(32)
    loop = asyncio.get_running_loop()

    pending: dict[Any, ToolContext] = {}

    async def execute(tool: ToolDefinition, params: dict[str, Any], id: Any) -> Any:
        context = ToolContext(asyncio.Event())
        pending[id] = context
        try:
            try: inspect.signature(tool.execute).bind(params, context)
            except TypeError: value = cast(Callable[[dict[str, Any]], Any], tool.execute)(params)
            else: value = cast(Callable[[dict[str, Any], ToolContext], Any], tool.execute)(params, context)
            if inspect.isawaitable(value): value = await value
            return {'content': [{'type': 'text', 'text': value}]} if isinstance(value, str) else value
        except Exception as error:
            logger.exception('inline tool %s failed', tool.name)
            return {'content': [{'type': 'text', 'text': _tool_server_error_text(error)}], 'isError': True}
        finally: pending.pop(id, None)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None: pass
        def do_GET(self) -> None: self.send_error(405)
        def do_DELETE(self) -> None:
            if not hmac.compare_digest(self.headers.get('Authorization', ''), f'Bearer {token}') or self.headers.get('Origin'): self.send_error(403); return
            loop.call_soon_threadsafe(lambda: [context.cancelled.set() for context in list(pending.values())])
            self.send_response(200); self.end_headers()
        def do_POST(self) -> None:
            if not hmac.compare_digest(self.headers.get('Authorization', ''), f'Bearer {token}') or self.headers.get('Origin'): self.send_error(403); return
            id = None
            try:
                message = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))))
                id = message.get('id')
                if message.get('method') == 'notifications/cancelled':
                    request_id = message.get('params', {}).get('requestId')
                    loop.call_soon_threadsafe(lambda: context.cancelled.set() if (context := pending.get(request_id)) else None)
                if id is None:
                    self.send_response(202); self.end_headers(); return
                method, params = message['method'], message.get('params', {})
                if method == 'initialize': result = {'protocolVersion': params['protocolVersion'], 'capabilities': {'tools': {}}, 'serverInfo': {'name': name, 'version': __version__}}
                elif method == 'ping': result = {}
                elif method == 'tools/list': result = {'tools': [{'name': t.name, 'description': t.description, 'inputSchema': t.input_schema} for t in tools]}
                elif method == 'tools/call':
                    tool = next((t for t in tools if t.name == params.get('name')), None)
                    if tool is None: raise ValueError('unknown tool')
                    args = params.get('arguments')
                    if args is None: args = {}
                    issues = validate(tool.input_schema, args)
                    if issues: raise ValueError(str(issues))
                    result = asyncio.run_coroutine_threadsafe(execute(tool, args, id), loop).result()
                else:
                    self.reply({'jsonrpc': '2.0', 'id': id, 'error': {'code': -32601, 'message': 'unknown method'}}); return
                self.reply({'jsonrpc': '2.0', 'id': id, 'result': result})
            except Exception as error:
                logger.exception('inline tool request failed')
                self.reply({'jsonrpc': '2.0', 'id': id, 'error': {'code': -32602, 'message': _tool_server_error_text(error)}})
        def reply(self, value: Mapping[str, Any]) -> None:
            data = json.dumps(value).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    class Server(ThreadingHTTPServer):
        daemon_threads = True
        def handle_error(self, request: Any, client_address: Any) -> None: pass

    server = Server(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    config: dict[str, Any] = {'type': 'http', 'url': f'http://127.0.0.1:{server.server_port}', 'headers': {'Authorization': f'Bearer {token}'}}
    return ToolServer(config, json.dumps({'mcpServers': {name: config}}), server, thread, pending, loop)


def text_block(text: str) -> InputBlockText:
    return {'type': 'text', 'text': text}


def image_block(data: bytes | Path | str, media_type: str) -> InputBlockImage:
    return {'type': 'image', 'media_type': media_type, 'data': data if isinstance(data, str) else base64.b64encode(data.read_bytes() if isinstance(data, Path) else data).decode('ascii')}


def allow_permission(*, input: dict[str, Any] | None = None, rules: list[Any] | None = None) -> PermissionRequestResultAllow:
    result: PermissionRequestResultAllow = {'outcome': 'allow'}
    if input is not None: result['input'] = input
    if rules is not None: result['rules'] = rules
    return result


def deny_permission(message: str | None = None, *, stop: bool | None = None) -> PermissionRequestResultDeny:
    result: PermissionRequestResultDeny = {'outcome': 'deny'}
    if message is not None: result['message'] = message
    if stop is not None: result['stop'] = stop
    return result

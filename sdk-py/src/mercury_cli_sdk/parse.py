from __future__ import annotations
import json
import math
from collections import deque
from dataclasses import dataclass, field
from typing import Any, AsyncIterable, Callable, Generic, Literal, Mapping, NotRequired, Sequence, TypeAlias, TypedDict, TypeGuard, TypeVar, cast
from .generated import ROWS_SCHEMA, ROW_SCHEMAS, INPUT_ROW_SCHEMAS, ROW_TYPES, PARTIAL_ROW_TYPES, INPUT_ROW_TYPES, Row, InputRow, InputBlock, RowType, PartialRowType, InputRowType, OutcomeRow, SessionRow, TurnRow, StepRow, TypedOutcome

PromptContent: TypeAlias = str | Sequence[InputBlock]
PromptInput: TypeAlias = str | Sequence[InputBlock] | AsyncIterable[str | InputRow]


class UnknownRow(TypedDict):
    """A row whose type this package does not know; ``raw`` keeps the whole row and the envelope fields are copied beside it."""
    type: Literal['unknown_row']
    original_type: str
    raw: dict[str, Any]
    seq: NotRequired[int]
    timestamp: NotRequired[str]
    parent_call_id: NotRequired[str]
    session_id: NotRequired[str]
    turn: NotRequired[int]


StreamRow = Row | UnknownRow


@dataclass(frozen=True)
class Issue:
    """One validation failure: the JSON path and what was wrong there."""
    path: str
    message: str


T = TypeVar('T')


@dataclass(frozen=True)
class RowRead(Generic[T]):
    """The reading of one row: ``row`` when ``ok``, otherwise ``reason`` (and ``issues`` for an invalid known type)."""
    ok: bool
    row: T | None = None
    reason: str | None = None
    type: str | None = None
    issues: list[Issue] = field(default_factory=list)
    schema: Any = None


def _type_word(value: Any) -> str:
    if value is None: return 'null'
    if isinstance(value, bool): return 'boolean'
    if isinstance(value, (int, float)): return 'number'
    if isinstance(value, str): return 'string'
    if isinstance(value, list): return 'array'
    if isinstance(value, dict): return 'object'
    return type(value).__name__


def clipped(text: str) -> str:
    return text[:57] + '…' if len(text) > 60 else text


def quoted(value: Any) -> str:
    return clipped(_json(value))


def _found(value: Any) -> str:
    return f'{_type_word(value)} {quoted(value)}' if isinstance(value, (bool, int, float, str)) else _type_word(value)


def _json(value: Any) -> str:
    if isinstance(value, float) and value.is_integer() and abs(value) < 1e21: return str(int(value))
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False)


def _same(value: Any, other: Any) -> bool:
    if isinstance(value, bool) or isinstance(other, bool): return value is other
    if isinstance(value, list): return isinstance(other, list) and len(value) == len(other) and all(map(_same, value, other))
    if isinstance(value, dict): return isinstance(other, dict) and value.keys() == other.keys() and all(_same(item, other[key]) for key, item in value.items())
    return not isinstance(other, (list, dict)) and value == other


_TYPE_TESTS = {
    'object': lambda v: isinstance(v, dict), 'array': lambda v: isinstance(v, list),
    'string': lambda v: isinstance(v, str), 'boolean': lambda v: isinstance(v, bool),
    'number': lambda v: type(v) in (int, float) and math.isfinite(v),
    'integer': lambda v: type(v) is int,
    'null': lambda v: v is None,
}


def _parts_of(value: Any, parts: list[Any]) -> list[Any]:
    parts.append(value)
    if isinstance(value, list):
        for item in value: _parts_of(item, parts)
    elif isinstance(value, dict):
        for item in value.values(): _parts_of(item, parts)
    return parts


def _listed_in(option: Any, name: str) -> list[Any] | None:
    field = option.get('properties', {}).get(name) if isinstance(option, Mapping) else None
    if not isinstance(field, Mapping): return None
    return [field['const']] if 'const' in field else field.get('enum')


def _telling_fields(union: list[Mapping[str, Any]]) -> list[str]:
    fields: list[str] = []
    for name in (union[0].get('properties', {}) if isinstance(union[0], Mapping) else {}):
        lists = [_listed_in(option, name) for option in union]
        if all(listed is not None for listed in lists) and any(not _same(listed, lists[0]) for listed in lists): fields.append(name)
    return fields


@dataclass(frozen=True)
class _Reading:
    unlisted: Callable[[Any], bool]
    list_of_one: bool


_EXACT = _Reading(lambda value: False, False)
_RECEIVED = _Reading(lambda value: True, True)
_ASKED = _Reading(lambda value: True, False)


_HELD = frozenset(('type', 'nullable', 'const', 'enum', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'required', 'title', 'description', 'default', 'examples', '$comment'))
_HELD_WITHIN = frozenset(('items', 'prefixItems', 'anyOf', 'oneOf', 'additionalProperties', 'propertyNames'))


def _read_whole(schema: Any) -> bool:
    if isinstance(schema, bool): return True
    if not isinstance(schema, Mapping): return False
    def within(word: str, inner: Any) -> bool:
        if word == 'properties': return isinstance(inner, Mapping) and all(_read_whole(member) for member in inner.values())
        return word in _HELD_WITHIN and all(_read_whole(member) for member in (inner if isinstance(inner, list) else [inner]))
    return all(word in _HELD or within(word, inner) for word, inner in schema.items())


def _check_union(union: list[Any], one: bool, value: Any, path: str, reading: _Reading) -> list[Issue]:
    if not union: return []
    telling = _telling_fields(union)
    attempts = [_check(option, value, path, reading, telling) for option in union]
    if not all(attempts):
        matched = sum(1 for option, attempt in zip(union, attempts) if not attempt and _read_whole(option)) if one and reading is _EXACT else 0
        return [Issue(path, f'matches {matched} of {len(union)} shapes where exactly one may match')] if matched > 1 else []
    named = [isinstance(value, dict) and bool(telling) and all(any(_same(literal, value.get(name)) for literal in _listed_in(option, name) or []) for name in telling) for option in union]
    if isinstance(value, dict) and telling and not any(named) and reading.unlisted(value) and all(any(_type_word(literal) == _type_word(value.get(name)) for option in union for literal in _listed_in(option, name) or []) for name in telling): return []
    discriminator = value.get('type') if isinstance(value, dict) else None
    nearest = '; '.join(f'{issue.path or "value"}: {issue.message}' for issue in min((attempt for index, attempt in enumerate(attempts) if named[index] or not any(named)), key=len))
    return [Issue(path, f'matches none of {len(union)} shapes{f" (type {quoted(discriminator)})" if isinstance(discriminator, str) else ""}: {nearest}')]


def _check(schema: Any, value: Any, path: str, reading: _Reading, told: Sequence[str] = ()) -> list[Issue]:
    if schema is False: return [Issue(path, 'no value is allowed here')]
    if not isinstance(schema, Mapping): return []
    issues: list[Issue] = []
    if 'oneOf' in schema: issues.extend(_check_union(schema['oneOf'], True, value, path, reading))
    if 'anyOf' in schema: issues.extend(_check_union(schema['anyOf'], False, value, path, reading))
    if 'type' in schema:
        types = schema['type'] if isinstance(schema['type'], list) else [schema['type']]
        if not any(t in _TYPE_TESTS and _TYPE_TESTS[t](value) for t in types) and not (value is None and schema.get('nullable') is True):
            return [*issues, Issue(path, f'expected {" | ".join(types)}, found {_found(value)}')]
    if 'const' in schema and not _same(value, schema['const']) and not (reading.list_of_one and isinstance(schema['const'], (bool, str)) and type(value) is type(schema['const'])):
        return [*issues, Issue(path, f'expected the constant {_json(schema["const"])}, found {quoted(value)}')]
    if 'enum' in schema and not any(_same(value, member) for member in schema['enum']) and not (reading.unlisted(value) and all(_type_word(member) == _type_word(value) for member in schema['enum'])):
        return [*issues, Issue(path, f'expected one of {", ".join(_json(member) for member in schema["enum"])}, found {quoted(value)}')]
    if isinstance(value, str):
        if 'minLength' in schema and len(value) < schema['minLength']: issues.append(Issue(path, 'string too short'))
        if 'maxLength' in schema and len(value) > schema['maxLength']: issues.append(Issue(path, 'string too long'))
    if type(value) in (int, float):
        if 'exclusiveMinimum' in schema and value <= schema['exclusiveMinimum']: issues.append(Issue(path, 'number too small'))
        if 'exclusiveMaximum' in schema and value >= schema['exclusiveMaximum']: issues.append(Issue(path, 'number too large'))
        if 'minimum' in schema and value < schema['minimum']: issues.append(Issue(path, f'expected at least {_json(schema["minimum"])}, found {quoted(value)}'))
        if 'maximum' in schema and value > schema['maximum']: issues.append(Issue(path, f'expected at most {_json(schema["maximum"])}, found {quoted(value)}'))
    if isinstance(value, list) and ('items' in schema or 'prefixItems' in schema):
        items = schema.get('items')
        prefix = schema.get('prefixItems', items)
        first = prefix if isinstance(prefix, list) else []
        rest = None if isinstance(items, list) else items
        for index, item in enumerate(value): issues.extend(_check(first[index] if index < len(first) else rest, item, f'{path}[{index}]', reading))
    if isinstance(value, dict) and any(key in schema for key in ('properties', 'required', 'additionalProperties', 'propertyNames')):
        properties = schema.get('properties', {})
        def at(key: str) -> str: return f'{path}.{key}' if path else key
        if 'propertyNames' in schema:
            for key in value: issues.extend(_check(schema['propertyNames'], key, at(key), reading))
        for key in schema.get('required', []):
            if key not in value: issues.append(Issue(at(key), 'required'))
        for key, inner in properties.items():
            if key in value: issues.extend(_check(inner, value[key], at(key), _EXACT if key in told else reading))
        if 'additionalProperties' in schema and 'patternProperties' not in schema:
            extra = schema['additionalProperties']
            for key, item in value.items():
                if key in properties: continue
                if extra is False: issues.append(Issue(at(key), 'not a declared key'))
                elif extra is not True: issues.extend(_check(extra, item, at(key), reading))
    return issues


def validate(schema: Mapping[str, Any], value: Any, path: str = '') -> list[Issue]:
    """Check a value against one of the generated JSON Schemas and return every issue found."""
    return _check(schema, value, path, _EXACT)


def validate_received(schema: Mapping[str, Any], value: Any) -> list[Issue]:
    """Check what the CLI sent: the shape is held to the schema, while a member of a list, or a variant of a tagged union, that this package does not list passes as it came."""
    return _check(schema, value, '', _RECEIVED)


def validate_asked(schema: Mapping[str, Any], value: Any) -> list[Issue]:
    """Check a request the runner asks of the host: as ``validate_received``, but a constant that names the kind of the ask is held exactly."""
    return _check(schema, value, '', _ASKED)


def validate_answer(schema: Mapping[str, Any], value: Any, asked: Any) -> list[Issue]:
    """Check a handler's answer exactly, but for what it hands back of what the runner asked: a member the package does not list passes there as it came."""
    parts = _parts_of(asked, [])
    return _check(schema, value, '', _Reading(lambda candidate: any(_same(part, candidate) for part in parts), False))


def _read(value: Any, inputs: bool = False, held: bool = False) -> RowRead[StreamRow | InputRow]:
    if not isinstance(value, dict): return RowRead(False, reason='not_an_object')
    t = value.get('type')
    if not isinstance(t, str): return RowRead(False, reason='no_type')
    schemas = INPUT_ROW_SCHEMAS if inputs else ROW_SCHEMAS
    if t not in schemas:
        if inputs: return RowRead(False, reason='unknown_type', type=t)
        unknown = {'type': 'unknown_row', 'original_type': t, 'raw': value}
        for key in ('seq', 'turn'):
            if type(value.get(key)) is int: unknown[key] = value[key]
        for key in ('timestamp', 'parent_call_id', 'session_id'):
            if isinstance(value.get(key), str): unknown[key] = value[key]
        return RowRead(True, row=cast(UnknownRow, unknown))
    if not inputs and t in ('session', 'outcome') and (type(value.get('schema')) is not int or value.get('schema') != ROWS_SCHEMA):
        return RowRead(False, reason='schema_mismatch', type=t, schema=value.get('schema'))
    issues = validate(schemas[t], value) if inputs or held else validate_received(schemas[t], value)
    if inputs and not issues:
        if t == 'prompt' and value['content'] in ('', []): issues.append(Issue('content', 'a prompt row with no content'))
        if t == 'shell' and not value['command'].strip(): issues.append(Issue('command', 'a shell row with no command'))
        if t == 'note' and (value['to'] == '' or value['content'] == ''): issues.append(Issue('', 'a note row with no agent or no content'))
    return RowRead(not issues, row=cast(StreamRow | InputRow, value) if not issues else None, reason='invalid' if issues else None, type=t, issues=issues)


def row_of(value: Any) -> RowRead[StreamRow]:
    """Read a decoded row object; an unfamiliar type becomes an ``UnknownRow`` rather than a failure, and a member of a known kind this package does not list is read as it came."""
    return cast(RowRead[StreamRow], _read(value))


def strict_row_of(value: Any) -> RowRead[StreamRow]:
    """Read a decoded row object and hold every kind to the members this package lists, as a fixture is held."""
    return cast(RowRead[StreamRow], _read(value, held=True))


def input_row_of(value: Any) -> RowRead[InputRow]:
    """Read an input row (prompt, shell or note) with the wire's non-empty rules applied."""
    return cast(RowRead[InputRow], _read(value, True))


def is_main_thread(row: StreamRow) -> bool:
    """True for a row of the main conversation; a subagent's rows carry ``parent_call_id``."""
    return 'parent_call_id' not in row


_ROW_TYPE_SET: frozenset[str] = frozenset([*ROW_TYPES, *PARTIAL_ROW_TYPES])
_INPUT_TYPE_SET: frozenset[str] = frozenset(INPUT_ROW_TYPES)


def is_row_type(type: str) -> TypeGuard[RowType | PartialRowType]:
    return type in _ROW_TYPE_SET


def is_input_row_type(type: str) -> TypeGuard[InputRowType]:
    return type in _INPUT_TYPE_SET


def is_outcome(row: StreamRow | None) -> TypeGuard[OutcomeRow]:
    return row is not None and row['type'] == 'outcome'


def is_session_row(row: StreamRow | None) -> TypeGuard[SessionRow]:
    return row is not None and row['type'] == 'session'


def turn_opened(row: StreamRow | None) -> TypeGuard[TurnRow]:
    return row is not None and row['type'] == 'turn' and row.get('state') == 'started'


def turn_waiting(row: StreamRow | None) -> TypeGuard[TurnRow]:
    return row is not None and row['type'] == 'turn' and row.get('state') == 'waiting'


def main_thread_step(row: StreamRow | None) -> TypeGuard[StepRow]:
    return row is not None and row['type'] == 'step' and 'parent_call_id' not in row


def outcome_failed(row: OutcomeRow) -> bool:
    return row['status'] != 'completed'


def outcome_error_text(row: OutcomeRow) -> str | None:
    error = row.get('error')
    return error.get('message') if isinstance(error, Mapping) else None


_RETRYABLE_ERROR_CLASSES: frozenset[str] = frozenset({'rate_limit', 'server', 'idle_timeout', 'cut'})


def is_retryable_outcome(row: OutcomeRow) -> bool:
    """True when a failed outcome has a transient error class (rate_limit, server, idle_timeout or cut)."""
    error = row.get('error')
    return row['status'] == 'failed' and isinstance(error, Mapping) and error.get('class') in _RETRYABLE_ERROR_CLASSES


def assert_completed(row: TypedOutcome[T]) -> TypedOutcome[T]:
    from .errors import MercuryOutcomeError, MercuryRefusal
    if row['status'] == 'refused': raise MercuryRefusal(row)
    if row['status'] != 'completed':
        raise MercuryOutcomeError(row)
    return row


def parse_row(line: str) -> RowRead[StreamRow]:
    """Read one stdout line as a row."""
    try:
        return row_of(json.loads(line.lstrip('\ufeff')))
    except (ValueError, TypeError):
        return RowRead(False, reason='not_json')


def cap_rows(rows: list[StreamRow], max_rows: int | None) -> None:
    if max_rows is None: return
    if max_rows <= 0:
        rows.clear()
        return
    drop = 1 if len(rows) > 1 and rows[0]['type'] == 'session' and max_rows > 1 else 0
    while len(rows) > max_rows: del rows[drop]


class Unread:
    """The rows no reader has taken yet, oldest first. Past ``max_rows`` each arrival drops the oldest row, an unread session row staying at the head."""
    def __init__(self, max_rows: int | None):
        self._rows: deque[StreamRow] = deque()
        self._max = max_rows

    def __len__(self) -> int: return len(self._rows)

    def add(self, row: StreamRow) -> None:
        if self._max is not None and self._max <= 0: return
        self._rows.append(row)
        if self._max is None or len(self._rows) <= self._max: return
        if self._max > 1 and self._rows[0]['type'] == 'session': del self._rows[1]
        else: self._rows.popleft()

    def take(self) -> StreamRow: return self._rows.popleft()

    def clear(self) -> None: self._rows.clear()

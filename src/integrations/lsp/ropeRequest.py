import ast, difflib, io, json, keyword, pathlib, symtable, sys, tokenize

sys.path[:0] = sys.argv[1:]
try:
    from rope.base.project import Project
    from rope.base.change import ChangeSet, ChangeContents
    from rope.refactor.extract import ExtractMethod, ExtractVariable
    from rope.refactor.inline import create_inline
    from rope.refactor.move import MoveGlobal, create_move
    from rope.refactor.change_signature import ChangeSignature, ArgumentAdder, ArgumentRemover, ArgumentReorderer
except ImportError:
    print(json.dumps({'error': 'Rope is not available. Install in your Python environment: python3 -m pip install rope==1.16.0'}))
    sys.exit()

request = json.load(sys.stdin)
operation = request['operation']
name = request.get('name')

def position(lines, point):
    row = point['line']
    units = point['character']
    if row < 0 or row > len(lines) or units < 0 or (row == len(lines) and units):
        raise ValueError('select a range inside the file')
    if row == len(lines) and units == 0:
        return sum(map(len, lines))
    encoded = lines[row].rstrip('\n').encode('utf-16-le')
    if units * 2 > len(encoded):
        raise ValueError('the position is past the end of its line')
    return sum(map(len, lines[:row])) + len(encoded[:units * 2].decode('utf-16-le'))

def selected_function_name(text, lines, start):
    expect_name = False
    for token in tokenize.generate_tokens(io.StringIO(text).readline):
        if expect_name and token.type == tokenize.NAME:
            row, column = token.start
            begin = sum(map(len, lines[:row-1])) + column
            if begin <= start < begin + len(token.string):
                return True
        expect_name = token.type == tokenize.NAME and token.string == 'def'
    return False

def signature(project, resource, text, start):
    tree = ast.parse(text)
    lines = text.splitlines(True)
    def at(node):
        return sum(map(len, lines[:node.lineno-1])) + len(lines[node.lineno-1].encode()[:node.col_offset].decode())
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        header = text[at(fn):].split('(', 1)[0]
        begin = at(fn) + header.rindex(fn.name)
        args = fn.args.args
        selected = next((i for i, arg in enumerate(args) if at(arg) <= start < at(arg) + len(arg.arg)), None)
        if operation == 'addParameter':
            if not begin <= start < begin + len(fn.name):
                continue
        elif selected is None:
            continue
        if fn.args.posonlyargs or fn.args.kwonlyargs or fn.args.vararg or fn.args.kwarg or any(a.annotation for a in args):
            raise ValueError('use ChangeSet for annotated, variadic, positional-only or keyword-only parameters')
        if operation == 'addParameter':
            value = request.get('value', '').strip()
            expression = ast.parse(value, mode='eval').body
            if isinstance(expression, ast.Tuple) or '\n' in value or '\r' in value:
                raise ValueError('supply one argument expression on one line')
            changer = ArgumentAdder(len(args) - len(fn.args.defaults), name, value=value)
        else:
            if selected is None or args[selected].arg in ('self', 'cls'):
                raise ValueError('cannot change the receiver')
            if operation == 'removeParameter':
                if any(isinstance(node, ast.Name) and node.id == args[selected].arg for body in fn.body for node in ast.walk(body)):
                    raise ValueError('remove uses of the parameter first')
                changer = ArgumentRemover(selected)
            else:
                other = selected + (1 if operation == 'moveParameterRight' else -1)
                if not 0 <= other < len(args) or args[other].arg in ('self', 'cls'):
                    raise ValueError('there is no parameter in that direction')
                order = list(range(len(args)))
                order[selected], order[other] = other, selected
                changer = ArgumentReorderer(order)
        return ChangeSignature(project, resource, begin).get_changes([changer])
    raise ValueError('point at a parameter to move or remove it, or at the function name to add one')

def plan(project):
    resource = project.get_file(request['file'])
    text = resource.read()
    lines = text.splitlines(True)
    start = position(lines, request['range']['start'])
    if operation.startswith('extract') or operation == 'addParameter':
        if not name or not name.isidentifier() or keyword.iskeyword(name):
            raise ValueError('give a valid Python identifier in newName')
    if operation in ('extractFunction', 'extractMethod', 'extractVariable'):
        end = position(lines, request['range']['end'])
        if end <= start:
            raise ValueError('select an expression or complete statements')
        tree = ast.parse(text)
        if any((isinstance(node, ast.Name) and node.id == name) or (isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == name) for node in ast.walk(tree)):
            raise ValueError('choose a fresh identifier for extraction')
        if operation == 'extractMethod' and not any(isinstance(node, ast.ClassDef) and node.lineno <= request['range']['start']['line']+1 <= node.end_lineno for node in ast.walk(tree)):
            raise ValueError('select statements inside a class for extractMethod, or use extractFunction')
        cls = ExtractVariable if operation == 'extractVariable' else ExtractMethod
        return cls(project, resource, start, end).get_changes(name, global_=operation == 'extractFunction')
    if operation == 'inline':
        action = create_inline(project, resource, start)
        if action.get_kind() == 'parameter':
            raise ValueError('select a local variable or a call')
        if action.get_kind() == 'method' and not selected_function_name(text, lines, start):
            return action.get_changes(remove=False, only_current=True)
        return action.get_changes()
    if operation == 'moveSymbol':
        destination = project.get_file(request['target'])
        if not destination.exists():
            pathlib.Path(request['target']).touch(exist_ok=False)
        action = create_move(project, resource, start)
        if not isinstance(action, MoveGlobal) or action.source != resource:
            raise ValueError('point at a top-level declaration in the source module')
        bindings = symtable.symtable(destination.read(), destination.path, 'exec')
        if action.old_name in bindings.get_identifiers():
            existing = bindings.lookup(action.old_name)
            if existing.is_assigned() or existing.is_imported():
                raise ValueError(f'{destination.path} already defines {action.old_name}; choose a different target')
        return action.get_changes(destination)
    if operation not in ('moveParameterLeft', 'moveParameterRight', 'addParameter', 'removeParameter'):
        raise ValueError('choose a supported extraction, inline or parameter operation')
    return signature(project, resource, text, start)

def edits(change, result):
    if isinstance(change, ChangeSet):
        for child in change.changes:
            edits(child, result)
        return
    if not isinstance(change, ChangeContents) or change.resource.path in result:
        raise ValueError('expected one text edit set per file from Rope')
    old = change.resource.read()
    new = change.new_contents
    if old == new:
        return
    compile(new, change.resource.path, 'exec', dont_inherit=True)
    original = old.splitlines(True)
    updated = new.splitlines(True)
    def point(index):
        if index == len(original) and old and not old.endswith('\n'):
            return {'line': index-1, 'character': len(original[-1].encode('utf-16-le'))//2}
        return {'line': index, 'character': 0}
    result[change.resource.path] = [{'range': {'start': point(a), 'end': point(b)}, 'newText': ''.join(updated[c:d])} for tag,a,b,c,d in difflib.SequenceMatcher(None, original, updated).get_opcodes() if tag != 'equal']

try:
    project = Project('.', ropefolder=None, automatic_soa=False, save_objectdb=False, save_history=False)
    result = {}
    edits(plan(project), result)
    print(json.dumps({'changes': result}))
except Exception as exc:
    print(json.dumps({'error': str(exc) or type(exc).__name__}))

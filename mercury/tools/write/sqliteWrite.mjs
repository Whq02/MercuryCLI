import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
export function readSqliteRowState(db, hostPath, table, selector) {
    const object = db.prepare(`SELECT type, sql FROM sqlite_master WHERE name = ? AND type IN ('table', 'view')`).all(table)[0];
    if (object === undefined) throw new Error(`SQLite table "${table}" not found in ${hostPath}.`);
    if (object.type === 'view') throw new Error(`"${table}" is a view of ${hostPath}: a view has no writable rows.`);
    if (/^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(object.sql ?? '')) {
        throw new Error(`"${table}" is a virtual table of ${hostPath}: a virtual table has no writable rows.`);
    }
    const shape = sqliteTableShape(db, table);
    const { matchColumn, rows } = selectSqliteRows(db, table, shape, selector);
    if (rows.length > 1) throw new Error(sqliteRowAmbiguousMessage(table, matchColumn, selector.value));
    const row = rows[0] ?? null;
    const schema = JSON.stringify([
        object.sql,
        db.prepare('PRAGMA schema_version').all()
    ]);
    return {
        schema,
        identity: row === null ? null : sqliteRowIdentity(row, shape),
        shape,
        matchColumn,
        row,
        text: row === null ? '' : renderSqliteRow(row)
    };
}
function sqliteDeletionReach(db, table) {
    const objects = db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table', 'trigger')`).all();
    const edges = objects.filter((object)=>object.type === 'table').flatMap((object)=>db.prepare(`PRAGMA foreign_key_list("${object.name.replaceAll('"', '""')}")`).all().map((key)=>({
                child: object.name,
                parent: key.table.toLowerCase(),
                action: key.on_delete.toUpperCase()
            })));
    const tables = [], emptied = [
        table.toLowerCase()
    ];
    for(let at = 0; at < emptied.length; at++){
        for (const edge of edges){
            if (edge.parent !== emptied[at] || ![
                'CASCADE',
                'SET NULL',
                'SET DEFAULT'
            ].includes(edge.action)) continue;
            if (!tables.includes(edge.child)) tables.push(edge.child);
            if (edge.action === 'CASCADE' && !emptied.includes(edge.child.toLowerCase())) emptied.push(edge.child.toLowerCase());
        }
    }
    const triggers = objects.filter((object)=>object.type === 'trigger' && emptied.includes(object.tbl_name.toLowerCase()) && /\bDELETE\s+ON\b/i.test((object.sql ?? '').split(/\bBEGIN\b/i)[0])).map((object)=>object.name);
    const named = (names)=>names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
    const parts = [
        ...tables.length ? [
            `foreign keys in ${named(tables)}`
        ] : [],
        ...triggers.length ? [
            `${triggers.length === 1 ? 'trigger' : 'triggers'} ${named(triggers)}`
        ] : []
    ];
    return parts.length ? `Other rows may change with it: ${parts.join('; ')}.` : '';
}
function openSqliteForWrite(hostPath, readOnly = false) {
    if (!statSync(hostPath).isFile()) throw new Error(`Not a regular file: ${hostPath}`);
    const url = pathToFileURL(hostPath);
    const immutable = readOnly && (!existsSync(`${hostPath}-wal`) || statSync(`${hostPath}-wal`).size <= 32) && !existsSync(`${hostPath}-journal`);
    url.search = readOnly ? `?mode=ro${immutable ? '&immutable=1' : ''}` : '?mode=rw';
    const db = new DatabaseSync(url.href, {
        readOnly,
        enableForeignKeyConstraints: true,
        allowExtension: false
    });
    let savepoint = 0;
    const bound = (params)=>params.map((value)=>typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : value);
    return {
        prepare (sql) {
            const statement = db.prepare(sql);
            const wrapped = {
                all: (...params)=>statement.all(...bound(params)),
                safeIntegers (enabled = true) {
                    statement.setReadBigInts(enabled);
                    return wrapped;
                }
            };
            return wrapped;
        },
        run: (sql, ...params)=>{
            const result = db.prepare(sql).run(...bound(params));
            return {
                ...result,
                changes: Number(result.changes)
            };
        },
        transaction: (fn)=>()=>{
                const name = `mercury_row_${++savepoint}`;
                db.exec(`SAVEPOINT ${name}`);
                try {
                    const result = fn();
                    db.exec(`RELEASE ${name}`);
                    return result;
                } catch (error) {
                    db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
                    throw error;
                }
            },
        close: ()=>db.close()
    };
}
const BIGINT_TOKEN_PREFIX = '__mercury_bigint__:';
function parseRowObject(text) {
    const safeText = text.replace(/"(?:\\.|[^"\\])*"|(-?\b\d{16,20}\b)/g, (m, int)=>int !== undefined ? JSON.stringify(`${BIGINT_TOKEN_PREFIX}${int}`) : m);
    let parsed;
    try {
        parsed = JSON.parse(safeText);
    } catch (err) {
        throw new Error(`A SQLite row is written as one JSON object of column values; the content does not parse: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('A SQLite row is written as one JSON object of column values (one row per target).');
    }
    const obj = parsed;
    for (const key of Object.keys(obj)){
        const val = obj[key];
        if (typeof val === 'string' && val.startsWith(BIGINT_TOKEN_PREFIX)) {
            try {
                obj[key] = BigInt(val.slice(BIGINT_TOKEN_PREFIX.length));
            } catch  {
                obj[key] = val.slice(BIGINT_TOKEN_PREFIX.length);
            }
        }
    }
    return obj;
}
function bindable(value, integerColumn = false) {
    if (value === null) return null;
    if (typeof value === 'bigint') return value;
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
        if (integerColumn && /^-?\d{16,20}$/.test(value)) {
            try {
                const big = BigInt(value);
                if (big >= -9223372036854775808n && big <= 9223372036854775807n) return big;
            } catch  {}
        }
        return value;
    }
    if (typeof value === 'boolean') return value ? 1 : 0;
    return JSON.stringify(value);
}
function plannedRowChanges(state, table, wanted) {
    const columnNames = state.shape.columns.map((c)=>c.name);
    const writable = new Set(columnNames);
    if (state.shape.address.kind === 'rowid') writable.add(state.shape.address.column);
    const changes = [];
    for (const column of Object.keys(wanted)){
        if (!writable.has(column)) {
            throw new Error(`Table "${table}" has no column "${column}" (columns: ${columnNames.join(', ')}).`);
        }
        const next = wanted[column];
        const current = state.row === null ? undefined : state.row[column];
        if (state.row !== null) {
            if (renderSqliteValue(next) === renderSqliteValue(current)) continue;
            if (current instanceof Uint8Array || Buffer.isBuffer(current)) {
                throw new Error(`Column "${column}" of table "${table}" holds binary data; the text road does not overwrite it.`);
            }
        }
        if (typeof next === 'string' && /^<BLOB \d+B>$/.test(next)) {
            throw new Error(`Column "${column}" of table "${table}" cannot be written with the "<BLOB …>" placeholder; the text road does not write binary data.`);
        }
        const colInfo = state.shape.columns.find((c)=>c.name === column);
        const intCol = typeof current === 'bigint' || column === 'rowid' || colInfo !== undefined && /int/i.test(colInfo.type);
        changes.push({
            column,
            value: bindable(next, intCol)
        });
    }
    return changes;
}
function applyRowChanges(db, table, state, selector, changes) {
    const q = (name)=>`"${name.replace(/"/g, '""')}"`;
    const keyBefore = state.row === null ? null : bindable(state.row[state.matchColumn]);
    const keyChange = changes.find((c)=>c.column === state.matchColumn);
    const keyAfter = keyChange !== undefined ? keyChange.value : keyBefore;
    const run = db.transaction(()=>{
        if (state.row !== null) {
            const assignments = changes.map((c)=>`${q(c.column)} = ?`).join(', ');
            const result = db.run(`UPDATE ${q(table)} SET ${assignments} WHERE ${q(state.matchColumn)} = ?`, ...changes.map((c)=>c.value), keyBefore);
            if (result.changes !== 1) throw new Error(`The update touched ${result.changes} rows of "${table}" instead of one; rolled back.`);
            return;
        }
        const columns = changes.map((c)=>c.column);
        const values = changes.map((c)=>c.value);
        const addressed = selector.column ?? state.matchColumn;
        if (!columns.includes(addressed)) {
            columns.push(addressed);
            values.push(sqliteKeyBinding(selector.value));
        }
        db.run(`INSERT INTO ${q(table)} (${columns.map(q).join(', ')}) VALUES (${columns.map(()=>'?').join(', ')})`, ...values);
    });
    run();
    return {
        inserted: state.row === null,
        keyAfter
    };
}
function rowAddressAfter(target, matchColumn, afterRow) {
    const keyVal = String(afterRow[matchColumn]);
    const moved = `${target.table}/${matchColumn}=${keyVal}`;
    const after = `${target.hostPath}:${moved}`;
    const bareAfter = `${target.hostPath}:${target.table}/${keyVal}`;
    const stillAddressed = String(afterRow[target.selector.column ?? matchColumn]) === target.selector.value;
    return stillAddressed ? {
        keys: [
            target.canonicalPath,
            after,
            bareAfter
        ],
        resultPath: target.canonicalPath,
        moved: null
    } : {
        keys: [
            after,
            bareAfter
        ],
        resultPath: after,
        moved
    };
}
function keepPreviousRow(state, file, limit) {
    if (state.row === null) return;
    const values = Object.values(state.row);
    if (state.text.length <= limit && !values.some((value)=>value instanceof Uint8Array)) return;
    mkdirSync(join(file, '..'), {
        recursive: true,
        mode: 0o700
    });
    const fields = Object.entries(state.row).map(([name, value])=>`${JSON.stringify(name)}:${typeof value === 'bigint' ? String(value) : value instanceof Uint8Array ? JSON.stringify({
            blob: Buffer.from(value).toString('base64'),
            bytes: value.byteLength
        }) : typeof value === 'number' && !Number.isFinite(value) ? JSON.stringify({
            float: String(value)
        }) : JSON.stringify(value)}`);
    writeFileSync(file, `{${fields.join(',')}}\n`, {
        mode: 0o600
    });
}

function run(input) {
  const { target, op, content, expected } = input
  target.selector.column ??= null
  const { hostPath, table, selector } = target
  const mutate = op === 'put' || op === 'delete'
  const wanted = op === 'plan' || op === 'put' ? parseRowObject(content) : null
  const db = openSqliteForWrite(hostPath, !mutate)
  try {
    return db.transaction(() => {
      const state = readSqliteRowState(db, hostPath, table, selector)
      const { schema, identity, text } = state
      const found = state.row !== null
      if (expected && (expected.schema !== schema || (expected.identity ?? null) !== identity)) return { stale: true }
      const changes = wanted === null ? [] : plannedRowChanges(state, table, wanted)
      const same = found && wanted !== null && changes.length === 0
      if (!mutate || same || (op === 'delete' && !found)) {
        const reach = found && op === 'preview' ? sqliteDeletionReach(db, table) : ''
        return { schema, identity, text, characters: text.length, found, same, reach }
      }
      keepPreviousRow(state, input.artifact, input.inlineLimit)
      if (op === 'delete') {
        const changed = () => Number(db.prepare('SELECT total_changes() AS n').all()[0].n)
        const before = changed()
        const result = db.run(`DELETE FROM ${quoteIdent(table)} WHERE ${quoteIdent(state.matchColumn)} = ?`, sqliteKeyBinding(selector.value))
        if (result.changes !== 1) throw new Error(`The deletion touched ${result.changes} rows of "${table}" instead of one; rolled back.`)
        const others = changed() - before - 1
        if (readSqliteRowState(db, hostPath, table, selector).row !== null) throw new Error(`The row of "${table}" is still present after deletion; rolled back.`)
        return { others }
      }
      const applied = applyRowChanges(db, table, state, selector, changes)
      const after = readSqliteRowState(db, hostPath, table, applied.inserted ? selector : { column: state.matchColumn, value: String(applied.keyAfter) })
      if (after.row === null) throw new Error(`The row of "${table}" could not be read back after the write.`)
      const address = rowAddressAfter(target, state.matchColumn, after.row)
      const evidence = applied.inserted
        ? `inserted one row into ${target.table} of ${target.hostPath}`
        : `updated ${changes.length} column${changes.length === 1 ? '' : 's'} of one row in ${target.table} of ${target.hostPath}${address.moved === null ? '' : ` (the row is now ${address.moved})`}`
      return { keys: address.keys, resultPath: address.resultPath, text: after.text, identity: after.identity, evidence }
    })()
  } finally {
    db.close()
  }
}

try {
  process.stdout.write(JSON.stringify(run(JSON.parse(readFileSync(0, 'utf8')))))
} catch (error) {
  process.stderr.write(error.message)
  process.exitCode = 1
}

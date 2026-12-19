import { createHash } from 'node:crypto';
function quoteIdent(name) {
    return `"${name.replace(/"/g, '""')}"`;
}
export function sqliteTableShape(db, table) {
    const columns = db.prepare(`PRAGMA table_xinfo(${quoteIdent(table)})`).all();
    const keyed = columns.filter((c)=>c.pk > 0).sort((a, b)=>a.pk - b.pk);
    if (keyed.length === 1) return {
        columns,
        address: {
            kind: 'column',
            column: keyed[0].name
        }
    };
    if (keyed.length > 1) return {
        columns,
        address: {
            kind: 'composite',
            columns: keyed.map((c)=>c.name)
        }
    };
    const column = [
        'rowid',
        '_rowid_',
        'oid'
    ].find((alias)=>!columns.some((c)=>c.name.toLowerCase() === alias));
    if (column === undefined) throw new Error(`Table "${table}" shadows rowid, _rowid_ and oid; no hidden row id is addressable.`);
    return {
        columns,
        address: {
            kind: 'rowid',
            column
        }
    };
}
export function sqliteKeyBinding(value) {
    if (/^(?:0|-?[1-9]\d{0,19})$/.test(value)) {
        const big = BigInt(value);
        if (big >= -9223372036854775808n && big <= 9223372036854775807n) return big;
    }
    return value;
}
function sqliteRows(db, sql, params) {
    const stmt = db.prepare(sql);
    stmt.setReadBigInts?.(true);
    return (stmt.safeIntegers?.(true) ?? stmt).all(...params);
}
export function selectSqliteRows(db, table, shape, selector) {
    const { address } = shape;
    let matchColumn;
    if (selector.column === null) {
        if (address.kind === 'composite') {
            throw new Error(`Table "${table}" has a composite primary key (${address.columns.join(', ')}); select a row with ${table}/<column>=<value>.`);
        }
        matchColumn = address.column;
    } else {
        const known = shape.columns.some((c)=>c.name === selector.column) || address.kind === 'rowid' && selector.column === address.column;
        if (!known) {
            throw new Error(`Table "${table}" has no column "${selector.column}" (columns: ${shape.columns.map((c)=>c.name).join(', ')}).`);
        }
        matchColumn = selector.column;
    }
    const projection = address.kind === 'rowid' ? `${quoteIdent(address.column)} AS ${quoteIdent(address.column)}, *` : '*';
    const rows = sqliteRows(db, `SELECT ${projection} FROM ${quoteIdent(table)} WHERE ${quoteIdent(matchColumn)} = ? LIMIT 3`, [
        sqliteKeyBinding(selector.value)
    ]);
    return {
        matchColumn,
        rows
    };
}
export function renderSqliteValue(v) {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'bigint') {
        return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? String(v) : JSON.stringify(String(v));
    }
    if (v instanceof Uint8Array || Buffer.isBuffer(v)) return JSON.stringify(`<BLOB ${v.byteLength}B>`);
    if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
    return JSON.stringify(String(v));
}
export function sqliteRowIdentity(row, shape) {
    const hash = createHash('sha256');
    const columns = shape.columns.map((column)=>column.name);
    if (shape.address.kind === 'rowid') columns.unshift(shape.address.column);
    for (const column of columns){
        const name = Buffer.from(column);
        hash.update(`${name.byteLength}:`).update(name);
        const value = row[column];
        if (value === null) hash.update('null;');
        else if (value instanceof Uint8Array) hash.update(`blob:${value.byteLength}:`).update(value);
        else if (typeof value === 'bigint') hash.update(`integer:${value};`);
        else if (typeof value === 'number') {
            const bytes = Buffer.allocUnsafe(8);
            bytes.writeDoubleBE(value);
            hash.update('real:').update(bytes);
        } else {
            const bytes = Buffer.from(String(value));
            hash.update(`${typeof value}:${bytes.byteLength}:`).update(bytes);
        }
    }
    return hash.digest('hex');
}
export function renderSqliteRow(row) {
    const fields = Object.keys(row).map((key)=>`  ${JSON.stringify(key)}: ${renderSqliteValue(row[key])}`);
    return `{\n${fields.join(',\n')}\n}\n`;
}
export function sqliteRowAmbiguousMessage(table, matchColumn, value) {
    return `More than one row of table "${table}" has ${matchColumn} = ${value}; select the row by its key column instead.`;
}

import { closeSync, constants, copyFileSync, existsSync, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
function formatFileSize(bytes) {
    if (bytes < 1024) return `${bytes} bytes`;
    const power = bytes < 1024 ** 2 ? 1 : bytes < 1024 ** 3 ? 2 : 3;
    const n = Math.round(bytes * 10 / 1024 ** power) / 10;
    const carry = n === 1024 && power < 3;
    return `${carry ? 1 : n}${[
        'KB',
        'MB',
        'GB'
    ][carry ? power : power - 1]}`;
}
function notAFileKind(st) {
    if (st.isFile() || st.isDirectory()) return null;
    return st.isFIFO() ? 'a named pipe' : st.isSocket() ? 'a socket' : 'a device';
}
function notAFileRefusal(displayPath, kind) {
    return `Reading ${displayPath} is not allowed: it is ${kind}, not a file or a folder, and reading it could hang or never end; use a shell command with a timeout or a byte limit instead.`;
}
class NotARegularFileError extends Error {
    constructor(path, kind){
        super(notAFileRefusal(path, kind));
        this.name = 'NotARegularFileError';
    }
}
const READ_WITHOUT_BLOCKING = constants.O_RDONLY | constants.O_NONBLOCK;
function refuseWhatIsNotAFile(path, st) {
    const kind = notAFileKind(st);
    if (kind !== null) throw new NotARegularFileError(path, kind);
}
function openRegularFileSync(path, early = statSync(path)) {
    refuseWhatIsNotAFile(path, early);
    const fd = openSync(path, READ_WITHOUT_BLOCKING);
    try {
        const stats = fstatSync(fd);
        refuseWhatIsNotAFile(path, stats);
        return {
            fd,
            stats
        };
    } catch (error) {
        closeSync(fd);
        throw error;
    }
}
const RICH_CONTAINER_MAX_BYTES = 16 * 1024 * 1024;
function statBoundedContainer(filePath, maximum = RICH_CONTAINER_MAX_BYTES) {
    const st = statSync(filePath);
    if (!st.isFile()) {
        throw new Error(`Not a regular file: ${filePath}`);
    }
    if (st.size > maximum) {
        throw new Error(`Container file (${formatFileSize(st.size)}) exceeds the maximum allowed container size (${formatFileSize(maximum)}): ${filePath}`);
    }
    return st.size;
}
const SQLITE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
function parseSqliteSubtarget(subtarget) {
    const slash = subtarget.indexOf('/');
    const table = (slash === -1 ? subtarget : subtarget.slice(0, slash)).trim();
    if (!SQLITE_IDENTIFIER.test(table)) {
        return {
            ok: false,
            reason: `"${table}" is not a table name: a table is named with letters, digits and underscores only (db.sqlite:table or db.sqlite:table/key).`
        };
    }
    if (slash === -1) return {
        ok: true,
        table,
        selector: null
    };
    const rest = subtarget.slice(slash + 1).trim();
    if (rest === '') {
        return {
            ok: false,
            reason: `The row selector after "${table}/" is empty: name the row as ${table}/<key> or ${table}/<column>=<value>.`
        };
    }
    const eq = rest.indexOf('=');
    const column = eq === -1 ? null : rest.slice(0, eq).trim();
    const value = (eq === -1 ? rest : rest.slice(eq + 1)).trim();
    const sqlLike = (s)=>/[;'"`\u0000-\u001f]|--|\/\*|\s+(?:OR|AND|UNION|SELECT|INSERT|UPDATE|DELETE|DROP|WHERE)\b/i.test(s);
    if (column !== null && !SQLITE_IDENTIFIER.test(column)) {
        if (/\s|--|\/\*|;/.test(column)) {
            return {
                ok: false,
                reason: `The row selector "${rest}" is a key value, never SQL: quotes, SQL clauses, semicolons and control characters are refused.`
            };
        }
        return {
            ok: false,
            reason: `"${column}" is not a column name: a column is named with letters, digits and underscores only (${table}/<column>=<value>).`
        };
    }
    if (value === '') {
        return {
            ok: false,
            reason: `The row selector "${rest}" names no value: write ${table}/<key> or ${table}/<column>=<value>.`
        };
    }
    if (sqlLike(value)) {
        return {
            ok: false,
            reason: `The row selector "${rest}" is a key value, never SQL: quotes, SQL clauses, semicolons and control characters are refused.`
        };
    }
    return {
        ok: true,
        table,
        selector: {
            column,
            value
        }
    };
}
const SQLITE_SAMPLE_ROWS = 20;
function formatCellValue(v) {
    if (v === null || v === undefined) return 'NULL';
    if (v instanceof Uint8Array || Buffer.isBuffer(v)) return `<BLOB ${v.byteLength}B>`;
    const s = String(v).replace(/\r?\n/g, ' ');
    return s.length > 200 ? `${s.slice(0, 200)}…` : s;
}
function queryBoundedSqliteRows(db, tableName, limit) {
    const qName = quoteIdent(tableName);
    const info = db.prepare(`PRAGMA table_info(${qName})`).all();
    const cols = info.map((c)=>String(c.name ?? '')).filter(Boolean);
    if (cols.length === 0) return {
        cols: [],
        rows: []
    };
    const exprs = cols.map((c)=>{
        const qCol = quoteIdent(c);
        return `CASE WHEN typeof(${qCol}) = 'blob' THEN '<BLOB ' || length(${qCol}) || 'B>' WHEN typeof(${qCol}) = 'text' AND length(${qCol}) > 200 THEN substr(${qCol}, 1, 200) || '…' ELSE ${qCol} END AS ${qCol}`;
    });
    const rows = db.prepare(`SELECT ${exprs.join(', ')} FROM ${qName} LIMIT ${limit}`).all();
    return {
        cols,
        rows
    };
}
function sqliteRowNotFoundMessage(table, matchColumn, value, dbPath) {
    return `No row of table "${table}" has ${matchColumn} = ${value} in ${dbPath}.`;
}
function renderSqliteRowTarget(db, dbPath, table, selector) {
    const shape = sqliteTableShape(db, table);
    const { matchColumn, rows } = selectSqliteRows(db, table, shape, selector);
    if (rows.length === 0) throw new Error(sqliteRowNotFoundMessage(table, matchColumn, selector.value, dbPath));
    if (rows.length > 1) throw new Error(sqliteRowAmbiguousMessage(table, matchColumn, selector.value));
    return {
        text: renderSqliteRow(rows[0]),
        ownBytes: true,
        sqliteRowIdentity: sqliteRowIdentity(rows[0], shape)
    };
}
async function renderSqliteTarget(dbPath, subtarget, sourcePath = dbPath) {
    const addressed = subtarget?.includes('/') === true;
    statBoundedContainer(dbPath, addressed ? Infinity : RICH_CONTAINER_MAX_BYTES);
    const openReadOnly = async (file, judged)=>{
        const { DatabaseSync } = await import('node:sqlite');
        closeSync(openRegularFileSync(judged).fd);
        return new DatabaseSync(file, {
            open: true,
            readOnly: true
        });
    };
    let scratch = null;
    let db;
    const hasLog = existsSync(`${dbPath}-wal`) && statSync(`${dbPath}-wal`).size > 32;
    const leftoverLog = hasLog && !existsSync(`${dbPath}-shm`);
    const openPrivateCopy = async ()=>{
        scratch = mkdtempSync(join(tmpdir(), 'mercury-sqlite-read-'));
        const copy = join(scratch, basename(dbPath));
        try {
            closeSync(openRegularFileSync(dbPath).fd);
            copyFileSync(dbPath, copy);
            if (leftoverLog) copyFileSync(`${dbPath}-wal`, `${copy}-wal`);
            return await openReadOnly(copy, copy);
        } catch (error) {
            rmSync(scratch, {
                recursive: true,
                force: true
            });
            throw error;
        }
    };
    if (leftoverLog) db = await openPrivateCopy();
    else {
        try {
            db = await openReadOnly(hasLog || existsSync(`${dbPath}-journal`) ? dbPath : `${pathToFileURL(dbPath).href}?immutable=1`, dbPath);
        } catch  {
            db = await openPrivateCopy();
        }
    }
    try {
        const objects = db.prepare(`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND type IN ('table', 'view') ORDER BY type, name`).all();
        if (subtarget !== undefined && subtarget !== '') {
            const findObject = (name)=>objects.find((o)=>o.name === name || o.name.toLowerCase() === name.toLowerCase());
            const notFound = (name)=>new Error(`SQLite table or view "${name}" not found in ${dbPath}. Available: ${objects.map((o)=>o.name).join(', ') || '(none)'}`);
            let targetObj = findObject(subtarget);
            if (targetObj && addressed) statBoundedContainer(dbPath);
            if (!targetObj && subtarget.includes('/')) {
                const parsed = parseSqliteSubtarget(subtarget);
                if (!parsed.ok) throw new Error(parsed.reason);
                targetObj = findObject(parsed.table);
                if (!targetObj) throw notFound(parsed.table);
                if (targetObj.type === 'view') {
                    throw new Error(`"${targetObj.name}" is a view: a view has no addressable rows; read ${dbPath}:${targetObj.name} for its rows.`);
                }
                if (/^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(targetObj.sql ?? '')) {
                    throw new Error(`"${targetObj.name}" is a virtual table: a virtual table has no addressable rows; read ${dbPath}:${targetObj.name} for its rows.`);
                }
                return renderSqliteRowTarget(db, dbPath, targetObj.name, parsed.selector);
            }
            if (!targetObj) throw notFound(subtarget);
            const qName = quoteIdent(targetObj.name);
            const isView = targetObj.type === 'view';
            let rowLabel = 'view';
            if (!isView) {
                const countRow = db.prepare(`SELECT COUNT(*) AS c FROM ${qName}`).all()[0];
                rowLabel = `rows: ${Number(countRow?.c ?? 0)}`;
            }
            const { cols, rows } = queryBoundedSqliteRows(db, targetObj.name, 100);
            const lines = [
                `(database: sqlite · ${isView ? 'view' : 'table'}: ${targetObj.name} · ${rowLabel})`
            ];
            if (targetObj.sql) lines.push(targetObj.sql.trim());
            if (rows.length > 0 && cols.length > 0) {
                lines.push(cols.join('\t'));
                for (const row of rows){
                    lines.push(cols.map((c)=>formatCellValue(row[c])).join('\t'));
                }
            }
            return {
                text: lines.join('\n'),
                ownBytes: false
            };
        }
        const lines = [
            `(database: sqlite · tables: ${objects.length})`,
            `SQL rows: Read(file_path: ${JSON.stringify(`${sourcePath}#read?sql=SELECT * FROM sqlite_schema`)}).`
        ];
        for (const obj of objects){
            const qName = quoteIdent(obj.name);
            const isView = obj.type === 'view';
            let countDesc = isView ? 'view' : null;
            let cols = [];
            let sample = [];
            let sampleError = null;
            try {
                if (!isView) {
                    const countRow = db.prepare(`SELECT COUNT(*) AS c FROM ${qName}`).all()[0];
                    const rowCount = Number(countRow?.c ?? 0);
                    countDesc = `${rowCount} ${rowCount === 1 ? 'row' : 'rows'}`;
                }
                const res = queryBoundedSqliteRows(db, obj.name, SQLITE_SAMPLE_ROWS);
                cols = res.cols;
                sample = res.rows;
            } catch (error) {
                sampleError = error instanceof Error ? error.message : String(error);
            }
            lines.push('');
            const detail = sampleError !== null ? isView ? `view, ${sampleError}` : countDesc !== null ? `${obj.type}, ${countDesc}, ${sampleError}` : `${obj.type}, ${sampleError}` : isView ? 'view' : `${obj.type}, ${countDesc ?? '0 rows'}`;
            lines.push(`## ${obj.name} (${detail})`);
            if (obj.sql) lines.push(obj.sql.trim());
            if (sample.length > 0 && cols.length > 0) {
                lines.push(cols.join('\t'));
                for (const row of sample){
                    lines.push(cols.map((c)=>formatCellValue(row[c])).join('\t'));
                }
            }
        }
        return {
            text: lines.join('\n'),
            ownBytes: false
        };
    } finally{
        db.close();
        if (scratch !== null) rmSync(scratch, {
            recursive: true,
            force: true,
            maxRetries: 10,
            retryDelay: 100
        });
    }
}
const { path, target, source } = JSON.parse(readFileSync(0, 'utf8'));
try {
    const answer = await renderSqliteTarget(path, target, source);
    process.stdout.write(JSON.stringify(answer));
} catch (error) {
    process.stderr.write(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}

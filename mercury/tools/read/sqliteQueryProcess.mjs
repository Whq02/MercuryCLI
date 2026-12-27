import { readFileSync } from 'node:fs';
async function sqliteQueryWork(job) {
    const { DatabaseSync, constants } = await import('node:sqlite');
    const { pathToFileURL } = await import('node:url');
    const { mkdirSync, mkdtempSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    let db;
    try {
        const url = pathToFileURL(job.file);
        url.search = job.immutable ? '?mode=ro&immutable=1' : '?mode=ro';
        const open = ()=>new DatabaseSync(url.href, {
                readOnly: true,
                allowExtension: false,
                defensive: true,
                timeout: 3000
            });
        db = job.held ? openHeld(job.held, open) : open();
        db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY');
        const introspection = new Set([
            'table_info',
            'table_xinfo',
            'table_list',
            'index_info',
            'index_xinfo',
            'index_list',
            'foreign_key_list',
            'foreign_key_check',
            'integrity_check',
            'quick_check'
        ]);
        db.setAuthorizer((action, first, second)=>{
            if (action === constants.SQLITE_ATTACH || action === constants.SQLITE_DETACH) return constants.SQLITE_DENY;
            if (action === constants.SQLITE_FUNCTION && second?.toLowerCase() === 'load_extension') return constants.SQLITE_DENY;
            if (action === constants.SQLITE_PRAGMA && second !== null && !introspection.has(first?.toLowerCase() ?? '')) return constants.SQLITE_DENY;
            return constants.SQLITE_OK;
        });
        const quote = (name)=>`"${name.replaceAll('"', '""')}"`;
        let sql = job.sql;
        if (sql === undefined) {
            const table = job.table ?? '';
            const columns = db.prepare(`PRAGMA table_xinfo(${quote(table)})`).all().map((row)=>row.name);
            if (columns.length === 0) throw new Error(`no such table: ${table}`);
            let order = '';
            if (job.order) {
                order = ' ORDER BY ' + job.order.split(',').map((part)=>{
                    const term = /^(.*?)(?:\s+(ASC|DESC))?$/i.exec(part.trim());
                    const written = term[1], column = columns.find((name)=>name.toLowerCase() === written.toLowerCase());
                    if (!column) throw new Error(`no such ordering column: ${written}`);
                    return `${quote(column)}${term[2] ? ` ${term[2].toUpperCase()}` : ''}`;
                }).join(', ');
            }
            const where = job.where ?? '';
            let depth = 0, quoted = '';
            for(let i = 0; i < where.length; i++){
                const c = where[i];
                if (quoted) {
                    if (c === quoted) {
                        if (where[i + 1] === quoted) i++;
                        else quoted = '';
                    }
                    continue;
                }
                if (c === "'" || c === '"' || c === '`') quoted = c;
                else if (c === '[') quoted = ']';
                else if (c === '(') depth++;
                else if (c === ')' && --depth < 0) throw new Error('The table predicate is an expression; use sql= for a complete statement.');
                else if (c === ';' || where.slice(i, i + 2) === '--' || where.slice(i, i + 2) === '/*') throw new Error('The table predicate is an expression; use sql= for a complete statement.');
            }
            if (depth || quoted) throw new Error('The table predicate has an unclosed quote or parenthesis.');
            sql = `SELECT * FROM ${quote(table)}${where ? ` WHERE (${where})` : ''}${order}`;
        }
        const statement = db.prepare(sql);
        if (statement.sourceSQL !== statement.expandedSQL) throw new Error('SQL parameters have no values in this Read target; supply literal values in the statement.');
        const tail = sql.slice(statement.sourceSQL.length).replace(/\/\*[\s\S]*?\*\/|--[^\r\n]*/g, '').trim();
        if (tail) throw new Error('A SQL Read returns one statement; the supplied SQL has another statement after it.');
        statement.setReadBigInts(true);
        statement.setReturnArrays(true);
        const columns = statement.columns().map((column)=>column.name);
        const valueText = (value)=>{
            if (typeof value === 'bigint') return String(value);
            if (value instanceof Uint8Array) return JSON.stringify({
                blob: Buffer.from(value).toString('base64'),
                bytes: value.byteLength
            });
            if (typeof value === 'number' && !Number.isFinite(value)) return JSON.stringify({
                float: String(value)
            });
            return JSON.stringify(value);
        };
        const iterator = statement.iterate();
        const rows = [];
        let index = 0, used = 0, more = false;
        try {
            for (const row of iterator){
                if (index++ < job.offset) continue;
                if (rows.length >= job.limit) {
                    more = true;
                    break;
                }
                const text = `[${row.map(valueText).join(',')}]`;
                if (rows.length > 0 && used + text.length > job.room) {
                    more = true;
                    break;
                }
                let shown = `${index}\t${text}`;
                if (text.length > job.room) {
                    mkdirSync(job.artifactDirectory, {
                        recursive: true,
                        mode: 0o700
                    });
                    const directory = mkdtempSync(join(job.artifactDirectory, 'sqlite-row-'));
                    const file = join(directory, 'row.json');
                    writeFileSync(file, text + '\n', {
                        mode: 0o600
                    });
                    shown = `${index}\t[complete generated row: ${text.length} characters; Read(file_path: ${JSON.stringify(file)}) for the full value]`;
                }
                rows.push(shown);
                used += shown.length;
            }
        } finally{
            iterator.return?.();
        }
        return {
            columns,
            rows,
            more,
            sql
        };
    } catch (error) {
        return {
            error: error instanceof Error ? error.message : String(error)
        };
    } finally{
        db?.close();
    }
}
const result = await sqliteQueryWork(JSON.parse(readFileSync(0, 'utf8')));
if ('error' in result) {
    process.stderr.write(result.error);
    process.exitCode = 1;
} else process.stdout.write(JSON.stringify(result));

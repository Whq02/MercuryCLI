import { openSync, closeSync, readSync, writeSync, fstatSync, createReadStream } from 'node:fs';
import { join as workbookPath } from 'node:path';
import { createInflateRaw, crc32 as workbookCRC } from 'node:zlib';
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

function readAt(fd, start, length) {
    const data = Buffer.allocUnsafe(length);
    for (let at = 0; at < length;) {
        const n = readSync(fd, data, at, length - at, start + at);
        if (!n) throw new Error('Truncated spreadsheet.');
        at += n;
    }
    return data;
}

// Central directory and local headers only. Worksheet bodies never enter this buffer.
class WorkbookSource {
    constructor(fd) {
        this.fd = fd;
        this.stat = fstatSync(fd);
        this.length = this.stat.size;
        this.start = 0;
        this.page = Buffer.alloc(0);
    }
    subarray(start, end) {
        if (start < 0 || end > this.length || end < start) throw new Error('Truncated spreadsheet.');
        if (start < this.start || end > this.start + this.page.length) {
            this.start = start;
            this.page = readAt(this.fd, start, Math.min(this.length - start, Math.max(65557, end - start)));
        }
        return this.page.subarray(start - this.start, end - this.start);
    }
    readUInt32LE(at) { return this.subarray(at, at + 4).readUInt32LE(); }
    readUInt16LE(at) { return this.subarray(at, at + 2).readUInt16LE(); }
}

async function* workbookChunks(source, entry) {
    const pos = entry.localHeaderOffset;
    if (source.readUInt32LE(pos) !== 0x04034b50) throw new Error(`Invalid local file header for zip entry "${entry.name}".`);
    if (entry.central.flags & 1) throw new Error(`Encrypted spreadsheet entry "${entry.name}".`);
    if (entry.method !== 0 && entry.method !== 8) throw new Error(`Unsupported zip compression method ${entry.method} for entry "${entry.name}".`);
    const start = pos + 30 + source.readUInt16LE(pos + 26) + source.readUInt16LE(pos + 28);
    const end = start + entry.compressedSize;
    if (end > source.length) throw new Error(`Truncated zip entry "${entry.name}".`);
    let length = 0, crc = 0;
    if (start !== end) {
        const input = source instanceof WorkbookSource
            ? createReadStream(null, { fd: source.fd, autoClose: false, start, end: end - 1 })
            : Readable.from([source.subarray(start, end)]);
        const data = entry.method === 8 ? input.pipe(createInflateRaw()) : input;
        if (data !== input) input.on('error', error => data.destroy(error));
        for await (const chunk of data) {
            length += chunk.length;
            if (length > entry.uncompressedSize) throw new Error(`Corrupt zip entry "${entry.name}": uncompressed size does not match.`);
            crc = workbookCRC(chunk, crc);
            yield chunk;
        }
    }
    if (length !== entry.uncompressedSize || crc !== entry.central.crc32) throw new Error(`Corrupt zip entry "${entry.name}".`);
}

// Keep a single cell or shared string across chunk boundaries, not a worksheet tree.
async function scanWorkbookXml(source, entry, accept) {
    if (!entry) return;
    const decoder = new StringDecoder('utf8');
    let pending = '', captured = '', part = '';
    const tags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?![!]--|!\[CDATA\[)(?:"[^"]*"|'[^']*'|[^'">])*>/y;
    for await (const chunk of workbookChunks(source, entry)) {
        const xml = pending + decoder.write(chunk);
        let cursor = 0, start = 0;
        while ((cursor = xml.indexOf('<', cursor)) !== -1) {
            tags.lastIndex = cursor;
            const token = tags.exec(xml);
            if (!token) break;
            cursor = tags.lastIndex;
            const tag = token[0];
            const m = /^<(\/?)(?:[\w.-]+:)?(si|c|row|sheet|Relationship|mergeCell|workbookPr|numFmts|cellXfs|dimension|col|author|comment|threadedComment|person)(?=[\s/>])/.exec(tag);
            if (!m) continue;
            if (part) {
                if (m[1] && m[2] === part) {
                    accept(part, captured + xml.slice(start, cursor));
                    part = captured = '';
                }
            } else if (m[2] === 'row') {
                accept(m[1] ? '/row' : 'row', tag);
                if (tag.endsWith('/>')) accept('/row', tag);
            } else if (!m[1]) {
                if (['si', 'c', 'numFmts', 'cellXfs', 'author', 'comment', 'threadedComment'].includes(m[2]) && !tag.endsWith('/>')) {
                    part = m[2];
                    start = token.index;
                } else accept(m[2], tag);
            }
        }
        const cut = cursor === -1 ? xml.length : cursor;
        if (part) captured += xml.slice(start, cut);
        pending = xml.slice(cut);
        if (pending.length + captured.length > RICH_ENTRY_MAX_BYTES) throw new Error(`Oversized XML field in ${entry.name}.`);
    }
    if (part || pending || decoder.end()) throw new Error(`Incomplete XML in ${entry.name}.`);
}

class WorkbookFile {
    constructor(path) {
        this.fd = openSync(path, 'wx+', 0o600);
        this.bytes = 0;
        this.buffered = 0;
        this.parts = [];
    }
    append(bytes) {
        if (!bytes.length) return;
        this.bytes += bytes.length;
        this.buffered += bytes.length;
        this.parts.push(bytes);
        if (this.buffered >= 65536) this.flush();
    }
    flush() {
        if (!this.buffered) return;
        const data = Buffer.concat(this.parts, this.buffered);
        for (let at = 0; at < data.length;) {
            const n = writeSync(this.fd, data, at, data.length - at);
            if (!n) throw new Error('Cannot write spreadsheet index.');
            at += n;
        }
        this.parts = [];
        this.buffered = 0;
    }
    read(start, count) {
        this.flush();
        return readAt(this.fd, start, count);
    }
}

// Keep the offsets on disk as well as the payload, so a long tail selection is a seek.
class WorkbookTable {
    constructor(open, name) {
        this.data = open(name);
        this.offsets = open(name + '.idx');
        this.count = 0;
        this.last = 0;
        this.mark();
    }
    mark() {
        const end = Buffer.allocUnsafe(8);
        end.writeDoubleLE(this.data.bytes);
        this.offsets.append(end);
    }
    push(value) {
        this.data.append(Buffer.from(value));
        this.mark();
        ++this.count;
        if (value.trimEnd()) this.last = this.count;
    }
    get(index) {
        if (!Number.isInteger(index) || index < 0 || index >= this.count) return;
        const pair = this.offsets.read(index * 8, 16);
        const start = pair.readDoubleLE(0);
        return this.data.read(start, pair.readDoubleLE(8) - start).toString();
    }
    window({offset, limit}, bytes) {
        const first = Math.max(0, this.last + offset);
        const result = new SheetWindow(first, limit, bytes);
        for (let i = first; i < this.last && !result.full; ++i) result.add(this.get(i));
        return result.finish(this.last);
    }
}

class SheetWindow {
    constructor(first, limit, bytes) {
        this.first = first;
        this.limit = limit;
        this.remaining = bytes;
        this.lines = [];
    }
    get full() { return this.lines.length >= this.limit || this.remaining <= 0; }
    add(line) {
        const size = Buffer.byteLength(line) + (this.lines.length ? 1 : 0);
        if (!this.lines.length || size <= this.remaining) this.lines.push(line);
        this.remaining -= size;
    }
    finish(total) {
        const count = Math.max(0, Math.min(this.lines.length, total - this.first));
        let content = this.lines.slice(0, count).join('\n');
        if (this.first + count === total) content = content.trimEnd();
        return {content, count};
    }
}

const HEADED_COLUMNS = 256;

// Forward windows only hold the selected lines. A tail needs a seek after the final non-empty row.
class WorkbookRows {
    constructor(open, job) {
        this.job = job;
        this.count = this.last = 0;
        this.windows = job.ranges.map(({offset, limit}) => offset < 0 ? null : new SheetWindow(Math.max(0, offset - 1), limit, job.maxBytes));
        if (this.windows.includes(null)) this.tail = new WorkbookTable(open, 'rows');
        if (!this.windows.length) this.search = new SheetWindow(0, Infinity, job.maxBytes);
    }
    push(line) {
        if (this.search) {
            this.search.add(line);
            if (this.search.remaining < 0) throw new Error('Document contents exceed the 16 MiB extraction limit. Split the document and read one part at a time.');
        }
        this.tail?.push(line);
        for (const window of this.windows) {
            if (window && !window.full && this.count >= window.first) window.add(line);
        }
        ++this.count;
        if (line.trimEnd()) this.last = this.count;
    }
    result() {
        if (this.search) return {text: this.search.finish(this.last).content};
        const windows = this.windows.map((w, i) => w ? w.finish(this.last) : this.tail.window(this.job.ranges[i], this.job.maxBytes));
        return {text:'', book:{totalLines:this.last, windows}};
    }
}

// Threads with their replies, then the older notes. A thread also stands among the notes, under the author `tc=` and its id.
async function sheetComments(scan, links, people) {
    const threads = new Map(), authors = [], notes = [], lines = [];
    let size = 0;
    const held = words => {
        size += words.length;
        if (size > RICH_CONTAINER_MAX_BYTES) throw new Error('Oversized spreadsheet comments.');
        return words;
    };
    const add = (kind, ref, name, words) => {
        const [, column, row] = /^([A-Z]+)(\d+)/.exec(ref) ?? [];
        if (row) lines.push({ row: Number(row), column: columnNumber(column), line: `[${[`${kind} ${ref}`, name].filter(Boolean).join(', ')}] ${cell(words)}` });
    };
    for (const { path } of links.filter(link => link.type === 'threadedComment')) await scan(path, (part, fragment) => {
        if (part !== 'threadedComment') return;
        const node = first(parse(fragment), part), { id, ref, parentId, personId, done } = node.attrs;
        const said = { ref, name: people.get(personId), words: held(text(child(node, 'text') ?? { children: [] })) };
        if (threads.has(parentId)) threads.get(parentId).push(said);
        else threads.set(id, [{ ...said, name: [said.name, done === '1' ? 'resolved' : ''].filter(Boolean).join(', ') }]);
    });
    for (const [comment, ...replies] of threads.values()) {
        add('comment', comment.ref, comment.name, comment.words);
        for (const reply of replies) add('reply', comment.ref, reply.name, reply.words);
    }
    for (const { path } of links.filter(link => link.type === 'comments')) await scan(path, (part, fragment) => {
        const node = first(parse(fragment), part);
        if (part === 'author') authors.push(text(node));
        if (part === 'comment') notes.push({ ...node.attrs, words: held(wordsOf(node)) });
    });
    for (const { ref, authorId, words } of notes) {
        const name = authors[Number(authorId)] ?? '';
        if (!threads.has(name.replace(/^tc=/, ''))) add('comment', ref, name, words.startsWith(`${name}:`) ? words.slice(name.length + 1) : words);
    }
    return lines.sort((a, b) => a.row - b.row || a.column - b.column);
}

async function renderWorkbook(file, data, job) {
    const opened = [];
    const local = name => {
        const result = new WorkbookFile(workbookPath(job.workspace, name));
        opened.push(result.fd);
        return result;
    };
    try {
        let source = data;
        if (job.ranges.length) {
            const fd = openSync(workbookPath(job.workspace, 'source'), 'r');
            opened.push(fd);
            source = new WorkbookSource(fd);
            if (!source.stat.isFile()) throw new Error(`${file}: not a regular file.`);
        }
        if (findEocdOffset(source) < 0) throw new Error(`${file}: truncated ZIP; central directory is missing.`);
        const entries = readZipEntries(source, file).filter(entry => !entry.isDirectory);
        const byName = new Map(entries.map(entry => [entry.name, entry]));
        const shared = byName.has('xl/sharedStrings.xml') ? new WorkbookTable(local, 'strings') : new Map();
        const rows = new WorkbookRows(local, job);
        const sheets = [], people = new Map();
        const scan = (key, fn) => scanWorkbookXml(source, byName.get(key), fn);
        const linksOf = async key => {
            const links = [];
            await scan(`${posix.dirname(key)}/_rels/${posix.basename(key)}.rels`, (part, fragment) => {
                if (part !== 'Relationship') return;
                const { Id, Type = '', Target = '' } = first(parse(fragment), part).attrs;
                const type = posix.basename(Type);
                if (type !== 'hyperlink') links.push({ id: Id, type, path: officeTarget(posix.dirname(key), Target) });
            });
            return links;
        };
        let since1904 = false, formats = '', styles = '';
        await scan('xl/workbook.xml', (part, fragment) => {
            if (part === 'sheet') sheets.push(...officeSheetNames(fragment));
            if (part === 'workbookPr') since1904 = /date1904="(?:1|true)"/.test(fragment);
        });
        await scan('xl/styles.xml', (part, fragment) => {
            if (part === 'numFmts') formats = fragment;
            if (part === 'cellXfs') styles = fragment;
        });
        const kinds = numberKinds(formats + styles);
        const links = await linksOf('xl/workbook.xml');
        for (const { path } of links.filter(link => link.type === 'person')) await scan(path, (part, fragment) => {
            if (part !== 'person') return;
            const { id, displayName } = first(parse(fragment), part).attrs;
            people.set(id, displayName);
        });
        await scan('xl/sharedStrings.xml', (part, fragment) => {
            if (part === 'si') shared.push(wordsOf(parse(fragment)));
        });
        const keys = [...byName.keys()].filter(key => /^xl\/worksheets\/[^/]+\.xml$/.test(key)).sort((a, b) => a.localeCompare(b, 'en', {numeric:true}));
        if (!sheets.length) keys.forEach((key, i) => sheets.push({name:`Sheet${i+1}`}));
        rows.push('(document: xlsx)');
        for (const [i, sheet] of sheets.entries()) {
            const key = links.find(link => link.id === sheet.id)?.path ?? keys[i];
            if (!byName.has(key)) continue;
            if (rows.count > 1) rows.push('');
            rows.push(`## ${sheet.name}${sheet.hidden ? ' (hidden sheet)' : ''}`);
            let cells = null, width = 0, mergeSize = 0, number = 0, mark = '', columns = 0, headed = false;
            const merges = [], hidden = [], book = { shared, kinds, since1904, formulas: new Map() };
            const comments = await sheetComments(scan, await linksOf(key), people);
            let told = 0;
            const tell = last => {
                for (; told < comments.length && comments[told].row <= last; ++told) rows.push(comments[told].line);
            };
            const head = wide => {
                if (headed) return;
                headed = true;
                if (hidden.length) rows.push(`[Hidden columns: ${hidden.join(', ')}]`);
                rows.push(['row', ...Array.from({length: Math.min(HEADED_COLUMNS, Math.max(columns, wide))}, (_, n) => columnLetters(n + 1))].join('\t'));
            };
            await scan(key, (part, fragment) => {
                if (part === 'dimension') columns = columnNumber(/ref="(?:[A-Z]+\d+:)?([A-Z]+)\d+"/.exec(fragment)?.[1] ?? '');
                else if (part === 'col') {
                    const col = first(parse(fragment), 'col').attrs;
                    if (col.hidden === '1' || col.hidden === 'true') hidden.push(col.min === col.max ? columnLetters(Number(col.min)) : `${columnLetters(Number(col.min))}:${columnLetters(Number(col.max))}`);
                } else if (part === 'row') {
                    cells = [];
                    width = 0;
                    number = Number(/\sr="(\d+)"/.exec(fragment)?.[1]) || number + 1;
                    mark = `${number}${/\shidden="(?:1|true)"/.test(fragment) ? ' (hidden)' : ''}`;
                } else if (part === '/row' && cells) {
                    if (cells.some(Boolean)) {
                        head(cells.length);
                        tell(number - 1);
                        for (const line of `${mark}\t${cells.join('\t')}`.split('\n')) rows.push(line);
                        tell(number);
                    }
                    cells = null;
                } else if (part === 'c' && cells) {
                    const node = first(parse(fragment), 'c');
                    if (node) width += workbookCell(node, cells, number, book);
                    if (width > RICH_CONTAINER_MAX_BYTES) throw new Error(`Oversized row in ${key}.`);
                } else if (part === 'mergeCell') {
                    const ref = first(parse(fragment), 'mergeCell')?.attrs.ref;
                    if (ref) {
                        mergeSize += ref.length + 2;
                        if (mergeSize > RICH_CONTAINER_MAX_BYTES) throw new Error(`Oversized merged range list in ${key}.`);
                        merges.push(ref);
                    }
                }
            });
            tell(Infinity);
            if (merges.length) rows.push(`[Merged cells: ${merges.join(', ')}]`);
        }
        const images = officeImages(entries);
        if (images.length) {
            rows.push('');
            for (const image of images) rows.push(image);
        }
        return rows.result();
    } finally {
        for (const fd of opened) closeSync(fd);
    }
}

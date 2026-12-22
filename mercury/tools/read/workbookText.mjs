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
            const m = /^<(\/?)(?:[\w.-]+:)?(si|c|row|sheet|Relationship|mergeCell)(?=[\s/>])/.exec(tag);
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
                if ((m[2] === 'si' || m[2] === 'c') && !tag.endsWith('/>')) {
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
            const fd = openSync(file, 'r');
            opened.push(fd);
            source = new WorkbookSource(fd);
            if (!source.stat.isFile()) throw new Error(`${file}: not a regular file.`);
        }
        if (findEocdOffset(source) < 0) throw new Error(`${file}: truncated ZIP; central directory is missing.`);
        const entries = readZipEntries(source, file).filter(entry => !entry.isDirectory);
        const byName = new Map(entries.map(entry => [entry.name, entry]));
        const shared = byName.has('xl/sharedStrings.xml') ? new WorkbookTable(local, 'strings') : new Map();
        const rows = new WorkbookRows(local, job);
        const sheets = [], rels = new Map();
        const scan = (key, fn) => scanWorkbookXml(source, byName.get(key), fn);
        await scan('xl/workbook.xml', (part, fragment) => {
            if (part === 'sheet') sheets.push(...officeSheetNames(fragment));
        });
        await scan('xl/_rels/workbook.xml.rels', (part, fragment) => {
            if (part === 'Relationship') for (const [id, target] of officeRelationships(fragment)) rels.set(id, target);
        });
        await scan('xl/sharedStrings.xml', (part, fragment) => {
            if (part === 'si') shared.push(all(parse(fragment), 't').map(text).join(''));
        });
        const keys = [...byName.keys()].filter(key => /^xl\/worksheets\/[^/]+\.xml$/.test(key)).sort((a, b) => a.localeCompare(b, 'en', {numeric:true}));
        if (!sheets.length) keys.forEach((key, i) => sheets.push({name:`Sheet${i+1}`}));
        rows.push('(document: xlsx)');
        for (const [i, sheet] of sheets.entries()) {
            const key = rels.has(sheet.id) ? officeTarget('xl', rels.get(sheet.id)) : keys[i];
            if (!byName.has(key)) continue;
            if (rows.count > 1) rows.push('');
            rows.push(`## ${sheet.name}`);
            let cells = null, width = 0, mergeSize = 0;
            const merges = [];
            await scan(key, (part, fragment) => {
                if (part === 'row') { cells = []; width = 0; }
                else if (part === '/row' && cells) {
                    for (const line of cells.join('\t').split('\n')) rows.push(line);
                    cells = null;
                } else if (part === 'c' && cells) {
                    const node = first(parse(fragment), 'c');
                    if (node) width += workbookCell(node, cells, shared);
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
            if (merges.length) rows.push(`[Merged cells: ${merges.join(', ')}]`);
        }
        const images = officeImages(entries);
        if (images.length) {
            rows.push('');
            for (const image of images) rows.push(image);
        }
        if (source instanceof WorkbookSource) {
            const after = fstatSync(source.fd);
            if (after.size !== source.stat.size || after.mtimeMs !== source.stat.mtimeMs) throw new Error(`${file}: the file changed while it was read.`);
        }
        return rows.result();
    } finally {
        for (const fd of opened) closeSync(fd);
    }
}

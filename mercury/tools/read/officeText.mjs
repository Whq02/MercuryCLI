import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { inflateRawSync } from 'node:zlib';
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
const RICH_CONTAINER_MAX_BYTES = 16 * 1024 * 1024;
const RICH_ENTRY_MAX_BYTES = 4 * 1024 * 1024;
function decode(text) {
    return text.replace(/&(#x[\da-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (all, code)=>{
        if (code.startsWith('#')) {
            const n = code[1] === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
            return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
        }
        return ({
            lt: '<',
            gt: '>',
            amp: '&',
            quot: '"',
            apos: "'"
        })[code] ?? all;
    });
}
function parse(xml) {
    const root = {
        name: '',
        attrs: {},
        children: []
    };
    const stack = [
        root
    ];
    for (const token of xml.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?:(?:"[^"]*"|'[^']*'|[^'">])*)>|[^<]+/g)){
        const value = token[0];
        const parent = stack.at(-1);
        if (value.startsWith('<![CDATA[')) {
            parent.children.push(value.slice(9, -3));
            continue;
        }
        if (value.startsWith('<?') || value.startsWith('<!')) continue;
        if (value.startsWith('</')) {
            if (stack.length > 1) stack.pop();
            continue;
        }
        if (!value.startsWith('<')) {
            parent.children.push(decode(value));
            continue;
        }
        const match = /^<([^\s/>]+)/.exec(value);
        if (!match) continue;
        const node = {
            name: match[1].split(':').at(-1),
            attrs: {},
            children: []
        };
        for (const attr of value.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))node.attrs[attr[1].split(':').at(-1)] = decode(attr[2] ?? attr[3] ?? '');
        parent.children.push(node);
        if (!value.endsWith('/>')) stack.push(node);
    }
    return root;
}
const nodes = (node)=>node.children.filter((child)=>typeof child !== 'string');
function all(node, name) {
    const result = [];
    const pending = [
        node
    ];
    while(pending.length){
        const current = pending.pop();
        if (current.name === name) result.push(current);
        pending.push(...nodes(current).reverse());
    }
    return result;
}
const first = (node, name)=>all(node, name)[0];
const text = (node)=>node.children.map((c)=>typeof c === 'string' ? c : text(c)).join('');
function runs(node) {
    if (node.name === 't' || node.name === 'delText') return text(node);
    if (node.name === 'ins' || node.name === 'del') return `[${node.name === 'ins' ? 'inserted' : 'deleted'}: ${nodes(node).map(runs).join('')}]`;
    if (node.name === 'tab') return '\t';
    if (node.name === 'br' || node.name === 'cr') return '\n';
    if (node.name === 'footnoteReference' || node.name === 'endnoteReference') return `[^${node.attrs.id}]`;
    if (node.name === 'commentReference') return `[comment ${node.attrs.id}]`;
    return nodes(node).map(runs).join('');
}
const clean = (s)=>s.replace(/\n{3,}/g, '\n\n').trim();
const cell = (s)=>s.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim();
function officeWord(xml, styles = '') {
    const styleMap = new Map(all(parse(styles), 'style').map((s)=>[
            s.attrs.styleId,
            s
        ]));
    function paragraph(p) {
        const id = first(p, 'pStyle')?.attrs.val ?? '';
        const style = styleMap.get(id);
        const outline = first(p, 'outlineLvl')?.attrs.val ?? (style && first(style, 'outlineLvl')?.attrs.val);
        const heading = /heading\s*([1-6])/i.exec(id) ?? /heading\s*([1-6])/i.exec(style ? first(style, 'name')?.attrs.val ?? '' : '');
        const level = heading ? Number(heading[1]) : outline !== undefined && Number(outline) < 6 ? Number(outline) + 1 : 0;
        const list = first(p, 'numPr');
        const indent = list ? '  '.repeat(Math.min(8, Number(first(list, 'ilvl')?.attrs.val) || 0)) : '';
        return `${level ? '#'.repeat(level) + ' ' : list ? `${indent}- ` : ''}${runs(p).trim()}`;
    }
    function wordCell(node) {
        const span = Number(first(node, 'gridSpan')?.attrs.val) || 1;
        const merge = first(node, 'vMerge');
        const dimensions = [
            span > 1 ? `colspan ${span}` : '',
            merge ? merge.attrs.val === 'restart' ? 'row merge start' : 'row merge continuation' : ''
        ].filter(Boolean);
        return `${cell(walk(node))}${dimensions.length ? ` [${dimensions.join('; ')}]` : ''}`;
    }
    function walk(node) {
        if (node.name === 'tbl') return nodes(node).filter((n)=>n.name === 'tr').map((row)=>`| ${nodes(row).filter((n)=>n.name === 'tc').map(wordCell).join(' | ')} |`).join('\n');
        if (node.name === 'p') return paragraph(node);
        if ([
            'footnote',
            'endnote',
            'comment'
        ].includes(node.name)) {
            if (Number(node.attrs.id) < 0 || node.attrs.type === 'separator' || node.attrs.type === 'continuationSeparator') return '';
            const body = nodes(node).map(walk).filter(Boolean).join('\n');
            return node.name === 'comment' ? `[comment ${node.attrs.id}${node.attrs.author ? `, ${node.attrs.author}` : ''}] ${body}` : `[^${node.attrs.id}]: ${body}`;
        }
        return nodes(node).map(walk).filter(Boolean).join('\n');
    }
    return clean(walk(parse(xml)));
}
function officeSlides(xml) {
    function walk(node) {
        if (node.name === 'sp') {
            const kind = first(node, 'ph')?.attrs.type;
            const body = nodes(node).map(walk).filter(Boolean).join('\n');
            return [
                'title',
                'ctrTitle'
            ].includes(kind ?? '') ? `### ${body}` : body;
        }
        if (node.name === 'tbl') return nodes(node).filter((n)=>n.name === 'tr').map((row)=>`| ${nodes(row).filter((n)=>n.name === 'tc').map((c)=>cell(walk(c))).join(' | ')} |`).join('\n');
        if (node.name === 'p') {
            const props = first(node, 'pPr');
            const bullet = props && (first(props, 'buChar') || first(props, 'buAutoNum'));
            return `${bullet ? `${'  '.repeat(Math.min(8, Number(props?.attrs.lvl) || 0))}- ` : ''}${runs(node)}`;
        }
        return nodes(node).map(walk).filter(Boolean).join('\n');
    }
    return clean(walk(parse(xml)));
}
function officeOdf(xml) {
    function walk(node) {
        if (node.name === 'h') return `${'#'.repeat(Math.max(1, Math.min(6, Number(node.attrs['outline-level']) || 1)))} ${inline(node)}`;
        if (node.name === 'p') return inline(node);
        if (node.name === 'list-item') return `- ${nodes(node).map(walk).filter(Boolean).join('\n  ')}`;
        if (node.name === 'note') return `[^${text(first(node, 'note-citation') ?? node)}]: ${walk(first(node, 'note-body') ?? {
            name: '',
            attrs: {},
            children: []
        })}`;
        if (node.name === 'annotation') return `[comment${first(node, 'creator') ? `, ${text(first(node, 'creator'))}` : ''}] ${nodes(node).filter((n)=>n.name === 'p').map(walk).join(' ')}`;
        if (node.name === 'table') return `## ${node.attrs.name ?? 'Table'}\n${nodes(node).map(walk).filter(Boolean).join('\n')}`;
        if (node.name === 'table-row') {
            const cells = [];
            for (const c of nodes(node).filter((n)=>n.name === 'table-cell' || n.name === 'covered-table-cell')){
                const value = clean(nodes(c).map(walk).join(' ')) || c.attrs['string-value'] || c.attrs.value || c.attrs['date-value'] || c.attrs['boolean-value'] || '';
                const rendered = `${cell(value)}${c.attrs.formula ? ` [=${c.attrs.formula.replace(/^\w+:=/, '')}]` : ''}`;
                const count = Number(c.attrs['number-columns-repeated']) || 1;
                if (count > 16384) throw new Error('The spreadsheet row exceeds 16384 columns.');
                for(let i = 0; i < count; i++)cells.push(rendered);
            }
            const row = cells.join('\t');
            const count = Number(node.attrs['number-rows-repeated']) || 1;
            if (count > 1) return row.trim() ? `${row}\n[row repeated ${count} times]` : '';
            return row;
        }
        if (node.name === 'page') return `## Slide ${node.attrs.name ?? ''}\n${nodes(node).map(walk).filter(Boolean).join('\n')}`;
        return nodes(node).map(walk).filter(Boolean).join('\n');
    }
    function inline(node) {
        return node.children.map((c)=>{
            if (typeof c === 'string') return c;
            if (c.name === 's') return ' '.repeat(Math.min(1000, Number(c.attrs.c) || 1));
            if (c.name === 'tab') return '\t';
            if (c.name === 'line-break') return '\n';
            if (c.name === 'note' || c.name === 'annotation') return walk(c);
            return inline(c);
        }).join('');
    }
    return clean(walk(parse(xml)));
}
function officeSpreadsheet(xml, shared) {
    const root = parse(xml);
    const rows = all(root, 'row').map((row)=>{
        const cells = [];
        for (const c of nodes(row).filter((n)=>n.name === 'c')){
            const reference = /^([A-Z]+)\d+$/.exec(c.attrs.r ?? '')?.[1];
            const index = reference ? [
                ...reference
            ].reduce((n, letter)=>n * 26 + letter.charCodeAt(0) - 64, 0) - 1 : cells.length;
            if (index > 16383) throw new Error('The spreadsheet row exceeds 16384 columns.');
            while(cells.length < index)cells.push('');
            const raw = text(first(c, 'v') ?? {
                name: '',
                attrs: {},
                children: []
            });
            const value = c.attrs.t === 's' ? shared[Number(raw)] ?? raw : c.attrs.t === 'inlineStr' ? all(c, 't').map(text).join('') : raw;
            const formula = first(c, 'f');
            cells[index] = `${cell(value)}${formula ? ` [=${text(formula)}]` : ''}`;
        }
        return cells.join('\t');
    }).join('\n');
    const merges = all(root, 'mergeCell').map((node)=>node.attrs.ref).filter(Boolean);
    return rows + (merges.length ? `\n[Merged cells: ${merges.join(', ')}]` : '');
}
function officeRelationships(xml) {
    return new Map(all(parse(xml), 'Relationship').map((n)=>[
            n.attrs.Id ?? '',
            n.attrs.Target ?? ''
        ]));
}
function officeSheetNames(xml) {
    return all(parse(xml), 'sheet').map((s)=>({
            name: s.attrs.name ?? '',
            id: s.attrs.id ?? ''
        }));
}
function officeComments(xml) {
    return all(parse(xml), 'cm').map((c)=>`[comment ${c.attrs.idx ?? ''}${c.attrs.authorId ? `, author ${c.attrs.authorId}` : ''}] ${text(first(c, 'text') ?? c)}`).join('\n');
}
function officeSlideIds(xml) {
    return all(parse(xml), 'sldId').map((s)=>s.attrs.id ?? '');
}
function findEocdOffset(buf) {
    const minOffset = Math.max(0, buf.length - 65557);
    for(let i = buf.length - 22; i >= minOffset; i--){
        if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
            return i;
        }
    }
    return -1;
}
function readZipEntries(buf, filePath = 'archive.zip') {
    const eocd = findEocdOffset(buf);
    const entries = [];
    if (eocd !== -1) {
        const totalEntries = buf.readUInt16LE(eocd + 10);
        const cdSize = buf.readUInt32LE(eocd + 12);
        const cdOffset = buf.readUInt32LE(eocd + 16);
        const corrupt = ()=>new Error(`${filePath}: corrupt ZIP central directory.`);
        const end = cdOffset + cdSize;
        if (end > eocd || eocd + 22 + buf.readUInt16LE(eocd + 20) > buf.length || buf.readUInt16LE(eocd + 8) !== totalEntries) throw corrupt();
        let pos = cdOffset;
        for(let i = 0; i < totalEntries; i++){
            if (pos + 46 > end || buf.readUInt32LE(pos) !== 0x02014b50) throw corrupt();
            const flags = buf.readUInt16LE(pos + 8);
            const method = buf.readUInt16LE(pos + 10);
            const entryCrc = buf.readUInt32LE(pos + 16);
            const compressedSize = buf.readUInt32LE(pos + 20);
            const uncompressedSize = buf.readUInt32LE(pos + 24);
            const nameLen = buf.readUInt16LE(pos + 28);
            const extraLen = buf.readUInt16LE(pos + 30);
            const commentLen = buf.readUInt16LE(pos + 32);
            const externalAttrs = buf.readUInt32LE(pos + 38);
            const localHeaderOffset = buf.readUInt32LE(pos + 42);
            const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
            const length = 46 + nameLen + extraLen + commentLen;
            if (pos + length > end || localHeaderOffset + 30 > cdOffset) throw corrupt();
            entries.push({
                name,
                uncompressedSize,
                compressedSize,
                isDirectory: name.endsWith('/'),
                method,
                localHeaderOffset,
                central: {
                    offset: pos,
                    length,
                    flags,
                    crc32: entryCrc,
                    externalAttrs
                }
            });
            pos += length;
        }
        if (pos !== end) throw corrupt();
        return entries;
    }
    let pos = 0;
    while(pos + 30 <= buf.length && buf.readUInt32LE(pos) === 0x04034b50){
        const method = buf.readUInt16LE(pos + 8);
        const compressedSize = buf.readUInt32LE(pos + 18);
        const uncompressedSize = buf.readUInt32LE(pos + 22);
        const nameLen = buf.readUInt16LE(pos + 26);
        const extraLen = buf.readUInt16LE(pos + 28);
        const name = buf.subarray(pos + 30, pos + 30 + nameLen).toString('utf8');
        entries.push({
            name,
            uncompressedSize,
            compressedSize,
            isDirectory: name.endsWith('/'),
            method,
            localHeaderOffset: pos
        });
        pos += 30 + nameLen + extraLen + compressedSize;
    }
    if (entries.length === 0) {
        throw new Error(`Invalid or corrupt zip archive (missing central directory and local file headers): ${filePath}`);
    }
    return entries;
}
function extractZipEntryBuffer(buf, entry) {
    if (entry.uncompressedSize > RICH_ENTRY_MAX_BYTES) {
        throw new Error(`Archive entry "${entry.name}" (${formatFileSize(entry.uncompressedSize)} uncompressed) exceeds the maximum allowed entry size (${formatFileSize(RICH_ENTRY_MAX_BYTES)}).`);
    }
    const pos = entry.localHeaderOffset;
    if (pos + 30 > buf.length || buf.readUInt32LE(pos) !== 0x04034b50) {
        throw new Error(`Invalid local file header for zip entry "${entry.name}".`);
    }
    const nameLen = buf.readUInt16LE(pos + 26);
    const extraLen = buf.readUInt16LE(pos + 28);
    const dataStart = pos + 30 + nameLen + extraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > buf.length) {
        throw new Error(`Truncated zip entry "${entry.name}".`);
    }
    const raw = buf.subarray(dataStart, dataEnd);
    if (entry.method === 0) {
        if (raw.length > RICH_ENTRY_MAX_BYTES) {
            throw new Error(`Archive entry "${entry.name}" (${formatFileSize(raw.length)}) exceeds the maximum allowed entry size (${formatFileSize(RICH_ENTRY_MAX_BYTES)}).`);
        }
        if (raw.length !== entry.uncompressedSize) throw new Error(`Corrupt zip entry "${entry.name}": uncompressed size does not match.`);
        return raw;
    }
    if (entry.method === 8) {
        try {
            const data = inflateRawSync(raw, {
                maxOutputLength: RICH_ENTRY_MAX_BYTES
            });
            if (data.length !== entry.uncompressedSize) throw new Error(`Corrupt zip entry "${entry.name}": uncompressed size does not match.`);
            return data;
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (/maxOutputLength|Cannot create a Buffer larger than|output length/i.test(msg)) {
                throw new Error(`Archive entry "${entry.name}" inflated past the maximum allowed entry size (${formatFileSize(RICH_ENTRY_MAX_BYTES)}).`);
            }
            throw err;
        }
    }
    throw new Error(`Unsupported zip compression method ${entry.method} for entry "${entry.name}".`);
}
function decodeXmlEntities(text) {
    return text.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos|nbsp);/g, (full, entity)=>{
        switch(entity){
            case 'lt':
                return '<';
            case 'gt':
                return '>';
            case 'amp':
                return '&';
            case 'quot':
                return '"';
            case 'apos':
                return "'";
            case 'nbsp':
                return ' ';
            default:
                {
                    const code = entity.startsWith('#x') ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
                    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
                }
        }
    });
}
function readSelectedZipEntries(buf, filePath, filter) {
    const map = new Map();
    let total = 0;
    for (const entry of readZipEntries(buf, filePath)){
        if (entry.isDirectory || !filter(entry.name)) continue;
        const data = extractZipEntryBuffer(buf, entry);
        total += data.length;
        if (total > RICH_CONTAINER_MAX_BYTES) throw new Error(`${filePath}: document contents exceed the 16 MiB extraction limit. Split the document and read one part at a time.`);
        map.set(entry.name, data);
    }
    return map;
}
function extractDocxText(buf, filePath) {
    const entries = readSelectedZipEntries(buf, filePath, (name)=>/^word\/(?:document|styles|footnotes|endnotes|comments|header\d*|footer\d*)\.xml$/.test(name));
    const order = [
        ...[
            ...entries.keys()
        ].filter((k)=>/^word\/header\d*\.xml$/.test(k)).sort(),
        'word/document.xml',
        'word/footnotes.xml',
        'word/endnotes.xml',
        'word/comments.xml',
        ...[
            ...entries.keys()
        ].filter((k)=>/^word\/footer\d*\.xml$/.test(k)).sort()
    ];
    const styles = entries.get('word/styles.xml')?.toString('utf8');
    return order.map((key)=>entries.has(key) ? officeWord(entries.get(key).toString('utf8'), styles) : '').filter(Boolean).join('\n\n');
}
function officeTarget(base, target) {
    return posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(base, target));
}
function extractXlsxText(buf, filePath) {
    const entries = readSelectedZipEntries(buf, filePath, (name)=>name === 'xl/sharedStrings.xml' || name === 'xl/workbook.xml' || name === 'xl/_rels/workbook.xml.rels' || /^xl\/worksheets\/[^/]+\.xml$/.test(name));
    const sharedStrings = [
        ...(entries.get('xl/sharedStrings.xml')?.toString('utf8') ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)
    ].map((si)=>[
            ...si[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)
        ].map((t)=>decodeXmlEntities(t[1])).join(''));
    const names = officeSheetNames(entries.get('xl/workbook.xml')?.toString('utf8') ?? '');
    const rels = officeRelationships(entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '');
    const keys = [
        ...entries.keys()
    ].filter((k)=>/^xl\/worksheets\/[^/]+\.xml$/.test(k)).sort((a, b)=>a.localeCompare(b, 'en', {
            numeric: true
        }));
    const ordered = names.length ? names.map((sheet, i)=>({
            name: sheet.name,
            key: rels.has(sheet.id) ? officeTarget('xl', rels.get(sheet.id)) : keys[i]
        })) : keys.map((key, i)=>({
            key,
            name: `Sheet${i + 1}`
        }));
    return ordered.map(({ name, key })=>key && entries.has(key) ? `## ${name}\n${officeSpreadsheet(entries.get(key).toString('utf8'), sharedStrings)}` : '').filter(Boolean).join('\n\n');
}
function extractPptxText(buf, filePath) {
    const entries = readSelectedZipEntries(buf, filePath, (name)=>name === 'ppt/presentation.xml' || name === 'ppt/_rels/presentation.xml.rels' || /^ppt\/(?:slides|notesSlides|comments)\/(?:_rels\/)?[^/]+\.(?:xml|rels)$/.test(name));
    const presentationRels = officeRelationships(entries.get('ppt/_rels/presentation.xml.rels')?.toString('utf8') ?? '');
    const ids = officeSlideIds(entries.get('ppt/presentation.xml')?.toString('utf8') ?? '');
    const keys = ids.length ? ids.map((id)=>officeTarget('ppt', presentationRels.get(id) ?? '')).filter((key)=>entries.has(key)) : [
        ...entries.keys()
    ].filter((k)=>/^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b)=>a.localeCompare(b, 'en', {
            numeric: true
        }));
    return keys.map((key, i)=>{
        const rels = officeRelationships(entries.get(`ppt/slides/_rels/${posix.basename(key)}.rels`)?.toString('utf8') ?? '');
        const parts = [
            `## Slide ${i + 1}`,
            officeSlides(entries.get(key).toString('utf8'))
        ];
        for (const target of rels.values()){
            const path = officeTarget('ppt/slides', target);
            const content = entries.get(path)?.toString('utf8');
            if (!content) continue;
            if (path.startsWith('ppt/notesSlides/')) parts.push(`### Notes\n${officeSlides(content)}`);
            if (path.startsWith('ppt/comments/')) parts.push(`### Comments\n${officeComments(content)}`);
        }
        return parts.filter(Boolean).join('\n');
    }).join('\n\n');
}
function extractOdfText(buf, filePath) {
    const entries = readSelectedZipEntries(buf, filePath, (name)=>name === 'content.xml');
    const content = entries.get('content.xml');
    return content ? officeOdf(content.toString('utf8')) : '';
}
function stripHtmlToText(html) {
    const cleaned = html.replace(/<(?:script|style|head)\b[^>]*>[\s\S]*?<\/(?:script|style|head)>/gi, '').replace(/<br\b[^>]*\/?>/gi, '\n').replace(/<\/(?:p|div|h[1-6]|li|tr|blockquote|section|article)>/gi, '\n').replace(/<\/td>/gi, '\t').replace(/<[^>]+>/g, '');
    return decodeXmlEntities(cleaned).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function extractEpubText(buf, filePath) {
    const allMeta = readZipEntries(buf, filePath);
    const byName = new Map(allMeta.filter((e)=>!e.isDirectory).map((e)=>[
            e.name,
            e
        ]));
    const extractNamed = (name)=>{
        const meta = byName.get(name);
        return meta ? extractZipEntryBuffer(buf, meta) : undefined;
    };
    let opfPath;
    const containerRaw = extractNamed('META-INF/container.xml');
    if (containerRaw) {
        const containerXml = containerRaw.toString('utf8');
        opfPath = /full-path="([^"]+)"/.exec(containerXml)?.[1];
    }
    if (!containerRaw) throw new Error(`${filePath}: EPUB is missing META-INF/container.xml.`);
    if (!opfPath || !byName.has(opfPath)) throw new Error(`${filePath}: EPUB container.xml names no readable package.`);
    const orderedDocs = [];
    if (opfPath && byName.has(opfPath)) {
        const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
        const opfXml = extractNamed(opfPath).toString('utf8');
        const manifest = new Map();
        const itemRe = /<item\b([^>]+)>/g;
        let im;
        while((im = itemRe.exec(opfXml)) !== null){
            const attrs = im[1];
            const id = /\bid="([^"]+)"/.exec(attrs)?.[1];
            const href = /\bhref="([^"]+)"/.exec(attrs)?.[1];
            if (id && href) manifest.set(id, `${opfDir}${href}`);
        }
        const itemrefRe = /<itemref\b[^>]*\bidref="([^"]+)"[^>]*>/g;
        let irm;
        while((irm = itemrefRe.exec(opfXml)) !== null){
            const p = manifest.get(irm[1]);
            if (p && byName.has(p)) orderedDocs.push(p);
        }
    }
    if (orderedDocs.length === 0) {
        orderedDocs.push(...[
            ...byName.keys()
        ].filter((k)=>/\.(?:xhtml|html|htm)$/i.test(k)).sort());
    }
    const parts = [];
    let total = 0;
    for (const docKey of orderedDocs.slice(0, 200)){
        const raw = extractNamed(docKey);
        if (!raw) continue;
        total += raw.length;
        if (total > RICH_CONTAINER_MAX_BYTES) throw new Error(`${filePath}: EPUB contents exceed the 16 MiB extraction limit. Split the book and read one part at a time.`);
        const text = stripHtmlToText(raw.toString('utf8'));
        if (text) parts.push(text);
    }
    if (orderedDocs.length > 200) parts.push(`[Showing 200 of ${orderedDocs.length} EPUB sections. Split the book to read the remaining sections.]`);
    return parts.join('\n\n');
}
function extractRtfText(rtf, filePath) {
    const out = [];
    const skipDestinations = new Set([
        'fonttbl',
        'colortbl',
        'stylesheet',
        'info',
        'pict',
        'object',
        'header',
        'footer',
        'fldinst',
        'themedata',
        'colorschememapping',
        'latentstyles',
        'datastore'
    ]);
    const stack = [];
    let skip = false;
    let i = 0;
    const len = rtf.length;
    while(i < len){
        const ch = rtf[i];
        if (ch === '{') {
            stack.push({
                skip
            });
            i++;
            if (rtf[i] === '\\' && rtf[i + 1] === '*') {
                skip = true;
                i += 2;
            }
            continue;
        }
        if (ch === '}') {
            const prev = stack.pop();
            if (!prev) throw new Error(`${filePath}: RTF has unbalanced groups.`);
            skip = prev.skip;
            i++;
            continue;
        }
        if (ch === '\r' || ch === '\n') {
            i++;
            continue;
        }
        if (ch === '\\') {
            i++;
            if (i >= len) break;
            const next = rtf[i];
            if (next === '\\' || next === '{' || next === '}') {
                if (!skip) out.push(next);
                i++;
                continue;
            }
            if (next === '~') {
                if (!skip) out.push(' ');
                i++;
                continue;
            }
            if (next === '-') {
                i++;
                continue;
            }
            if (next === '_') {
                if (!skip) out.push('-');
                i++;
                continue;
            }
            if (next === '\'') {
                const hex = rtf.slice(i + 1, i + 3);
                if (/^[0-9a-fA-F]{2}$/.test(hex) && !skip) {
                    out.push(String.fromCharCode(Number.parseInt(hex, 16)));
                }
                i += 3;
                continue;
            }
            if (next === '\r' || next === '\n') {
                if (!skip) out.push('\n');
                i++;
                continue;
            }
            const wordMatch = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i));
            if (wordMatch) {
                const word = wordMatch[1].toLowerCase();
                const param = wordMatch[2];
                i += wordMatch[0].length;
                if (word === 'bin' && param !== undefined) {
                    const count = Number(param);
                    if (count < 0 || i + count > len) throw new Error(`${filePath}: truncated RTF binary data.`);
                    i += count;
                    continue;
                }
                if (skipDestinations.has(word)) {
                    skip = true;
                    continue;
                }
                if (!skip) {
                    if (word === 'par' || word === 'line' || word === 'row' || word === 'sect' || word === 'page') {
                        out.push('\n');
                    } else if (word === 'tab' || word === 'cell') {
                        out.push('\t');
                    } else if (word === 'emdash') {
                        out.push('\u2014');
                    } else if (word === 'endash') {
                        out.push('\u2013');
                    } else if (word === 'lquote') {
                        out.push('\u2018');
                    } else if (word === 'rquote') {
                        out.push('\u2019');
                    } else if (word === 'ldblquote') {
                        out.push('\u201C');
                    } else if (word === 'rdblquote') {
                        out.push('\u201D');
                    } else if (word === 'bullet') {
                        out.push('\u2022');
                    } else if (word === 'u' && param !== undefined) {
                        let code = Number.parseInt(param, 10);
                        if (code < 0) code += 65536;
                        if (code > 0 && code <= 0x10ffff) out.push(String.fromCodePoint(code));
                        if (rtf[i] === '?') i++;
                    }
                }
                continue;
            }
            i++;
            continue;
        }
        if (!skip) out.push(ch);
        i++;
    }
    if (stack.length) throw new Error(`${filePath}: RTF has unbalanced groups.`);
    return out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function renderDocumentBytes(buf, ext, filePath = `document.${ext}`) {
    if (buf.length > RICH_CONTAINER_MAX_BYTES) throw new Error(`Container file (${formatFileSize(buf.length)}) exceeds the maximum allowed container size (${formatFileSize(RICH_CONTAINER_MAX_BYTES)}): ${filePath}`);
    if (ext !== 'rtf' && findEocdOffset(buf) === -1) throw new Error(`${filePath}: truncated ZIP; central directory is missing.`);
    let body = '';
    switch(ext){
        case 'docx':
            body = extractDocxText(buf, filePath);
            break;
        case 'xlsx':
            body = extractXlsxText(buf, filePath);
            break;
        case 'pptx':
            body = extractPptxText(buf, filePath);
            break;
        case 'odt':
        case 'ods':
        case 'odp':
            body = extractOdfText(buf, filePath);
            break;
        case 'epub':
            body = extractEpubText(buf, filePath);
            break;
        case 'rtf':
            body = extractRtfText(buf.toString('latin1'), filePath);
            break;
    }
    if ([
        'docx',
        'xlsx',
        'pptx'
    ].includes(ext)) {
        const images = readZipEntries(buf, filePath).filter((entry)=>!entry.isDirectory && /^(?:word|xl|ppt)\/media\//.test(entry.name) && /\.(?:png|jpe?g|gif|svg|webp|bmp|tiff?|emf|wmf)$/i.test(entry.name));
        if (images.length) body += `\n\n${images.map((entry)=>`[Image: ${entry.name.replace(/[\r\n\t]/g, ' ')}]`).join('\n')}`;
    }
    return `(document: ${ext})\n${body}`.trimEnd();
}
const data = readFileSync(0), end = data.indexOf(10);
const { file, ext } = JSON.parse(data.subarray(0, end).toString());
try {
    const answer = renderDocumentBytes(data.subarray(end + 1), ext, file);
    process.stdout.write(JSON.stringify(answer));
} catch (error) {
    process.stderr.write(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}

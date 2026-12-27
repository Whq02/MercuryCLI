import { posix } from 'node:path';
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
            if (stack.length > 1) {
                const closed = stack.pop();
                if (closed.name === 'AlternateContent') stack.at(-1).children.splice(-1, 1, ...(nodes(closed).find((n)=>n.name === 'Choice') ?? nodes(closed).at(-1) ?? { children: [] }).children);
            }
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
const child = (node, name)=>node && nodes(node).find((n)=>n.name === name);
const outermost = (node, name)=>nodes(node).flatMap((n)=>n.name === name ? [n] : outermost(n, name));
const text = (node)=>node.children.map((c)=>typeof c === 'string' ? c : text(c)).join('');
function runs(node) {
    if (node.name === 't' || node.name === 'delText') return text(node);
    if (node.name === 'ins' || node.name === 'del') return `[${node.name === 'ins' ? 'inserted' : 'deleted'}: ${nodes(node).map(runs).join('')}]`;
    if (node.name === 'tab') return '\t';
    if (node.name === 'br' || node.name === 'cr') return '\n';
    if (node.name === 'noBreakHyphen') return '-';
    if (node.name === 'footnoteReference' || node.name === 'endnoteReference') return `[^${node.attrs.id}]`;
    if (node.name === 'commentReference') return `[comment ${node.attrs.id}]`;
    if (node.name === 'txbxContent') return '';
    return nodes(node).map(runs).join('');
}
const clean = (s)=>s.replace(/\n{3,}/g, '\n\n').trim();
const cell = (s)=>s.replace(/(?<!\s)\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim();
const LAST_LEVEL = 8;
const ROMAN = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
const UNITS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const ORDINALS = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
const capital = (word)=>word.charAt(0).toUpperCase() + word.slice(1);
function roman(n) {
    let out = '';
    for (const [value, letters] of ROMAN) for(; n >= value; n -= value)out += letters;
    return out;
}
function ordinal(n) {
    const last = n % 100 > 10 && n % 100 < 14 ? 0 : n % 10;
    return `${n}${['th', 'st', 'nd', 'rd'][last] ?? 'th'}`;
}
function spelled(n) {
    if (n < 1 || n > 99) return String(n);
    return n < 20 ? UNITS[n] : TENS[Math.floor(n / 10)] + (n % 10 ? `-${UNITS[n % 10]}` : '');
}
function spelledOrdinal(n) {
    const words = spelled(n).split('-');
    const last = words.pop();
    return [...words, /\d/.test(last) ? ordinal(n) : ORDINALS[last] ?? (last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`)].join('-');
}
function numeral(n, format, pattern = '') {
    if (n < 1) return String(n);
    const letters = String.fromCharCode(97 + (n - 1) % 26).repeat(Math.ceil(n / 26));
    switch(format){
        case 'upperRoman': return roman(n).toUpperCase();
        case 'lowerRoman': return roman(n);
        case 'upperLetter': return letters.toUpperCase();
        case 'lowerLetter': return letters;
        case 'ordinal': return ordinal(n);
        case 'cardinalText': return capital(spelled(n));
        case 'ordinalText': return capital(spelledOrdinal(n));
        case 'decimalZero': return String(n).padStart(2, '0');
        case 'custom': return String(n).padStart(/^\d+/.exec(pattern)?.[0].length ?? 1, '0');
        case 'none': return '';
        default: return String(n);
    }
}
// Counts the automatic numbers of a document in its order, as Word does.
class WordNumbers {
    constructor(numbering, styles) {
        const root = parse(numbering);
        const levels = (node)=>new Map(nodes(node).filter((n)=>n.name === 'lvl').map((n)=>[Number(n.attrs.ilvl), n]));
        const kinds = all(root, 'abstractNum');
        const linked = (kind)=>{
            const style = child(kind, 'numStyleLink')?.attrs.val;
            return style === undefined ? kind : kinds.find((other)=>child(other, 'styleLink')?.attrs.val === style) ?? kind;
        };
        this.kinds = new Map(kinds.map((kind)=>[kind.attrs.abstractNumId, { levels: levels(linked(kind)), counts: [] }]));
        this.lists = new Map(all(root, 'num').map((num)=>{
            const changes = nodes(num).filter((n)=>n.name === 'lvlOverride');
            return [num.attrs.numId, {
                kind: this.kinds.get(child(num, 'abstractNumId')?.attrs.val),
                levels: new Map(changes.filter((n)=>child(n, 'lvl')).map((n)=>[Number(n.attrs.ilvl), child(n, 'lvl')])),
                starts: new Map(changes.filter((n)=>child(n, 'startOverride')).map((n)=>[Number(n.attrs.ilvl), Number(child(n, 'startOverride').attrs.val)])),
                met: false
            }];
        }));
        this.styles = styles;
    }
    placeOf(properties, style) {
        const own = child(properties, 'numPr');
        let list = child(own, 'numId')?.attrs.val;
        let level = child(own, 'ilvl')?.attrs.val;
        const seen = new Set();
        for(let id = style; id !== undefined && !seen.has(id) && list === undefined; id = child(this.styles.get(id), 'basedOn')?.attrs.val){
            seen.add(id);
            const inherited = child(child(this.styles.get(id), 'pPr'), 'numPr');
            list = child(inherited, 'numId')?.attrs.val;
            if (list === undefined) continue;
            const levels = this.lists.get(list)?.kind?.levels ?? new Map();
            level ??= [...levels].find(([, node])=>child(node, 'pStyle')?.attrs.val === id)?.[0] ?? child(inherited, 'ilvl')?.attrs.val;
        }
        return list === undefined || list === '0' ? null : { list, level: Math.min(LAST_LEVEL, Number(level) || 0) };
    }
    next({ list: id, level }) {
        const list = this.lists.get(id);
        if (!list?.kind) return { bullet: true, label: '' };
        const { counts } = list.kind;
        const definition = (n)=>list.levels.get(n) ?? list.kind.levels.get(n);
        const start = (n)=>Number(child(definition(n), 'start')?.attrs.val ?? 0);
        if (!list.met) {
            list.met = true;
            for (const [n, value] of list.starts) counts[n] = value - 1;
        }
        counts[level] = counts[level] === undefined ? start(level) : counts[level] + 1;
        for(let deeper = level + 1; deeper <= LAST_LEVEL; deeper++){
            const after = child(definition(deeper), 'lvlRestart')?.attrs.val;
            if (after === undefined || level < Number(after)) counts[deeper] = undefined;
        }
        const node = definition(level);
        const format = child(node, 'numFmt')?.attrs.val ?? 'decimal';
        if (format === 'bullet') return { bullet: true, label: '' };
        const legal = child(node, 'isLgl') && !['0', 'false', 'off'].includes(child(node, 'isLgl').attrs.val);
        const label = (child(node, 'lvlText')?.attrs.val ?? '').replace(/%([1-9])/g, (_, digit)=>{
            const n = Number(digit) - 1;
            const shape = child(definition(n), 'numFmt');
            return numeral(counts[n] ?? start(n), legal ? 'decimal' : shape?.attrs.val, shape?.attrs.format);
        });
        return { bullet: false, label: label.trim() };
    }
}
function officeWord(xml, styles = '', numbering = '') {
    const styleMap = new Map(all(parse(styles), 'style').map((s)=>[
            s.attrs.styleId,
            s
        ]));
    const plain = [...styleMap.values()].find((s)=>s.attrs.type === 'paragraph' && s.attrs.default === '1')?.attrs.styleId;
    const numbers = new WordNumbers(numbering, styleMap);
    function paragraph(p) {
        const properties = child(p, 'pPr');
        const id = child(properties, 'pStyle')?.attrs.val ?? '';
        const style = styleMap.get(id);
        const outline = child(properties, 'outlineLvl')?.attrs.val ?? (style && first(style, 'outlineLvl')?.attrs.val);
        const heading = /heading\s*([1-6])/i.exec(id) ?? /heading\s*([1-6])/i.exec(style ? first(style, 'name')?.attrs.val ?? '' : '');
        const level = heading ? Number(heading[1]) : outline !== undefined && Number(outline) < 6 ? Number(outline) + 1 : 0;
        const words = runs(p).trim();
        const place = numbers.placeOf(properties, id || plain);
        const mark = place ? numbers.next(place) : null;
        const boxes = outermost(p, 'txbxContent').map((box)=>nodes(box).map(walk).filter(Boolean).join('\n')).filter(Boolean).map((box)=>`[text box: ${box}]`);
        const label = mark ? mark.bullet && !level ? '-' : mark.label : '';
        const line = [
            words && level ? '#'.repeat(level) : '',
            label,
            words
        ].filter(Boolean).join(' ');
        return [words || label && label !== '-' ? `${place && !level ? '  '.repeat(place.level) : ''}${line}` : '', ...boxes].filter(Boolean).join('\n');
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
            if (kind === 'sldNum') return '';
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
const ODF_FORMATS = new Map([['1', 'decimal'], ['01', 'decimalZero'], ['a', 'lowerLetter'], ['A', 'upperLetter'], ['i', 'lowerRoman'], ['I', 'upperRoman'], ['', 'none']]);
// Counts the automatic numbers of an OpenDocument text: lists by their style, headings by the outline.
class OdfNumbers {
    constructor(roots) {
        this.styles = new Map();
        this.last = new Map();
        this.lists = new Map();
        this.outline = { style: '', counts: [] };
        for (const root of roots) for (const kind of ['list-style', 'outline-style']) for (const style of all(root, kind)) {
            this.styles.set(kind === 'outline-style' ? '' : style.attrs.name, new Map(nodes(style).map((n)=>[Number(n.attrs.level), n])));
        }
    }
    begin(list, within) {
        const style = list.attrs['style-name'] ?? within?.style;
        const goesOn = list.attrs['continue-numbering'] === 'true';
        const level = (within?.level ?? 0) + 1;
        const counts = within?.counts ?? (list.attrs['continue-list'] ? this.lists.get(list.attrs['continue-list']) : undefined) ?? (goesOn ? this.last.get(style) : undefined) ?? [];
        if (within && !goesOn) counts[level] = undefined;
        this.last.set(style, counts);
        if (list.attrs.id) this.lists.set(list.attrs.id, counts);
        return { style, level, counts };
    }
    next({ style, level, counts }, start) {
        const levels = this.styles.get(style);
        const own = levels?.get(level);
        const first = (n)=>Number(levels?.get(n)?.attrs['start-value'] ?? 1);
        counts[level] = start !== undefined ? Number(start) : counts[level] === undefined ? first(level) : counts[level] + 1;
        counts.length = level + 1;
        if (!own || own.name === 'list-level-style-bullet' || own.name === 'list-level-style-image') return { bullet: true, label: '' };
        const shown = (n)=>numeral(counts[n] ?? first(n), ODF_FORMATS.get(levels.get(n)?.attrs['num-format'] ?? '') ?? 'decimal');
        const pattern = own.attrs['num-list-format'];
        if (pattern !== undefined) return { bullet: false, label: pattern.replace(/%(\d+)%/g, (_, n)=>shown(Number(n))).trim() };
        if (!shown(level)) return { bullet: false, label: '' };
        const from = Math.max(1, level - (Number(own.attrs['display-levels']) || 1) + 1);
        const parts = Array.from({ length: level - from + 1 }, (_, n)=>shown(from + n)).filter(Boolean);
        return { bullet: false, label: `${own.attrs['num-prefix'] ?? ''}${parts.join('.')}${own.attrs['num-suffix'] ?? ''}`.trim() };
    }
}
function officeOdf(xml, styles = '') {
    const root = parse(xml);
    const sheets = all(root, 'spreadsheet').length > 0;
    const numbers = new OdfNumbers([parse(styles), root]);
    let list = null, label = '';
    const marked = (words)=>{
        const own = label;
        label = '';
        return [own, words].filter(Boolean).join(' ');
    };
    function sheet(node) {
        const rows = [];
        let number = 0, columns = 0;
        for (const row of all(node, 'table-row')) {
            const words = walk(row);
            const count = Number(row.attrs['number-rows-repeated']) || 1;
            if (words.trim()) {
                rows.push(`${number + 1}\t${words}`);
                columns = Math.max(columns, words.split('\n')[0].split('\t').length);
            }
            number += count;
        }
        if (rows.length) rows.unshift(['row', ...Array.from({ length: columns }, (_, n)=>columnLetters(n + 1))].join('\t'));
        return `## ${node.attrs.name ?? 'Table'}\n${rows.join('\n')}`;
    }
    function walk(node) {
        if (node.name === 'h') {
            const level = Number(node.attrs['outline-level']) || 1;
            if (!list && node.attrs['is-list-header'] !== 'true') label = numbers.next({ ...numbers.outline, level }, node.attrs['start-value']).label;
            return `${'#'.repeat(Math.max(1, Math.min(6, level)))} ${marked(inline(node))}`;
        }
        if (node.name === 'p') return marked(inline(node));
        if (node.name === 'list') {
            const outer = list;
            list = numbers.begin(node, outer);
            const words = nodes(node).map(walk).filter(Boolean).join('\n');
            list = outer;
            return words;
        }
        if (node.name === 'list-item') {
            const mark = numbers.next(list ?? { level: 1, counts: [] }, node.attrs['start-value']);
            label = mark.bullet ? '-' : mark.label;
            const words = nodes(node).map(walk).filter(Boolean).join('\n').replace(/\n/g, '\n  ');
            label = '';
            return words;
        }
        if (node.name === 'note') return `[^${text(first(node, 'note-citation') ?? node)}]: ${walk(first(node, 'note-body') ?? {
            name: '',
            attrs: {},
            children: []
        })}`;
        if (node.name === 'annotation') return `[comment${first(node, 'creator') ? `, ${text(first(node, 'creator'))}` : ''}] ${nodes(node).filter((n)=>n.name === 'p').map(walk).join(' ')}`;
        if (node.name === 'table') return sheets ? sheet(node) : `## ${node.attrs.name ?? 'Table'}\n${nodes(node).map(walk).filter(Boolean).join('\n')}`;
        if (node.name === 'table-row') {
            const cells = [];
            for (const c of nodes(node).filter((n)=>n.name === 'table-cell' || n.name === 'covered-table-cell')){
                const day = c.attrs['value-type'] === 'date' ? c.attrs['date-value']?.replace(/T00:00:00$/, '').replace('T', ' ') : '';
                const value = day || clean(nodes(c).map(walk).join(' ')) || c.attrs['string-value'] || c.attrs.value || c.attrs['date-value'] || c.attrs['boolean-value'] || '';
                const rendered = `${cell(value)}${c.attrs.formula ? ` [=${c.attrs.formula.replace(/^\w+:=/, '')}]` : ''}`;
                const count = Number(c.attrs['number-columns-repeated']) || 1;
                if (count > 16384) throw new Error('The spreadsheet row exceeds 16384 columns.');
                for(let i = 0; i < count; i++)cells.push(rendered);
            }
            while(cells.at(-1) === '')cells.pop();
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
    return clean(walk(root));
}
const DAY_MS = 86400000;
const DATE_FORMATS = new Set([14, 15, 16, 17, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const TIME_FORMATS = new Map([[18, 'h:mm'], [19, 'h:mm:ss'], [20, 'h:mm'], [21, 'h:mm:ss'], [22, 'm/d/yy h:mm'], [32, 'h:mm'], [33, 'h:mm:ss'], [34, 'h:mm'], [35, 'h:mm:ss'], [45, 'mm:ss'], [46, '[h]:mm:ss'], [47, 'mm:ss']]);
// What a number format makes of a number: a date, a time, a length of time or a percentage.
function numberKind(id, code = '') {
    if (DATE_FORMATS.has(id)) return { date: true };
    if (id === 9 || id === 10) return { percent: true };
    const words = (TIME_FORMATS.get(id) ?? code).split(';')[0].replace(/"[^"]*"|\\.|_.|\*./g, '');
    const long = /\[(h+|m+|s+)\]/i.exec(words);
    const letters = words.replace(/\[[^\]]*\]/g, '').replace(/AM\/PM|A\/P/gi, 'h').toLowerCase();
    if (long) return { long: true, seconds: /s/i.test(words) };
    if (/[ydhs]|m/.test(letters) && !/general/.test(letters)) {
        const time = /[hs]/.test(letters);
        const date = /[yd]/.test(letters) || !time;
        return { date, time, seconds: /s/.test(letters) };
    }
    return { percent: letters.includes('%') };
}
function clockText(ms, seconds) {
    const all = Math.round(ms / 1000);
    const two = (n)=>String(n).padStart(2, '0');
    return `${two(Math.floor(all / 3600))}:${two(Math.floor(all / 60) % 60)}${seconds ? `:${two(all % 60)}` : ''}`;
}
const days = new Map();
function dayText(day, since1904) {
    const key = since1904 ? -day : day;
    if (!days.has(key)) {
        const zero = since1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, day > 60 ? 30 : 31);
        days.set(key, new Date(zero + day * DAY_MS).toISOString().slice(0, 10));
    }
    return days.get(key);
}
function numberText(raw, kind, since1904) {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) return raw;
    if (kind.percent) return `${Number((n * 100).toPrecision(12))}%`;
    if (kind.long) return `${n < 0 ? '-' : ''}${clockText(Math.abs(n) * DAY_MS, kind.seconds)}`;
    if (!kind.date && !kind.time || n < 0 || n >= 2958466) return raw;
    const step = kind.time ? kind.seconds ? 1000 : 60000 : 1;
    const ms = Math.round(n * DAY_MS / step) * step;
    if (!kind.date) return clockText(ms % DAY_MS, kind.seconds);
    const day = Math.floor(ms / DAY_MS);
    if (!since1904 && day === 60) return `1900-02-29${kind.time ? ` ${clockText(ms % DAY_MS, kind.seconds)}` : ''}`;
    if (!since1904 && day === 0) return kind.time ? clockText(ms % DAY_MS, kind.seconds) : raw;
    return `${dayText(day, since1904)}${kind.time ? ` ${clockText(ms % DAY_MS, kind.seconds)}` : ''}`;
}
function numberKinds(xml) {
    const root = parse(xml);
    const codes = new Map(all(root, 'numFmt').map((n)=>[Number(n.attrs.numFmtId), n.attrs.formatCode]));
    const cells = first(root, 'cellXfs');
    return (cells ? nodes(cells) : []).map((xf)=>numberKind(Number(xf.attrs.numFmtId) || 0, codes.get(Number(xf.attrs.numFmtId))));
}
function columnNumber(letters) {
    return [
        ...letters
    ].reduce((n, letter)=>n * 26 + letter.charCodeAt(0) - 64, 0);
}
function columnLetters(n) {
    return n < 1 ? '' : columnLetters(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + (n - 1) % 26);
}
// A formula that Excel keeps one time for a range, as it stands in another cell of that range.
function movedFormula(formula, columns, rows) {
    const across = (fixed, column)=>fixed ? `$${column}` : columnLetters(columnNumber(column) + columns);
    const down = (fixed, row)=>fixed ? `$${row}` : Number(row) + rows > 0 ? String(Number(row) + rows) : '';
    return formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'!?|(?<![A-Za-z0-9_.$])(?:(\$?)([A-Z]{1,3})(\$?)(\d+)|(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})|(\$?)(\d+):(\$?)(\d+))(?![A-Za-z0-9_.(])/g, (all, a, column, b, row, c, from, d, to, e, top, f, bottom)=>{
        const parts = column !== undefined ? [across(a, column), down(b, row)] : from !== undefined ? [across(c, from), ':', across(d, to)] : top !== undefined ? [down(e, top), ':', down(f, bottom)] : [all];
        return parts.every(Boolean) ? parts.join('') : '#REF!';
    });
}
function formulaOf(node, column, row, formulas) {
    const own = text(node);
    if (node.attrs.t !== 'shared') return own;
    if (own) formulas.set(node.attrs.si, { own, column, row });
    const from = formulas.get(node.attrs.si);
    return from ? movedFormula(from.own, column - from.column, row - from.row) : own;
}
const unescaped = (s)=>s.replace(/_x([\da-f]{4})_/gi, (_, code)=>String.fromCharCode(parseInt(code, 16)));
function wordsOf(entry) {
    return nodes(entry).filter((n)=>n.name !== 'rPh').map((n)=>n.name === 't' ? unescaped(text(n)) : wordsOf(n)).join('');
}
function workbookCell(c, cells, row, book) {
    const { shared, kinds, since1904, formulas } = book;
    const reference = /^([A-Z]+)\d+$/.exec(c.attrs.r ?? '')?.[1];
    const index = reference ? columnNumber(reference) - 1 : cells.length;
    if (index > 16383) throw new Error('The spreadsheet row exceeds 16384 columns.');
    while(cells.length < index)cells.push('');
    const raw = text(first(c, 'v') ?? {
        name: '',
        attrs: {},
        children: []
    });
    const value = c.attrs.t === 's' ? shared.get(Number(raw)) ?? raw : c.attrs.t === 'inlineStr' ? wordsOf(c) : c.attrs.t === 'b' ? raw === '1' ? 'TRUE' : 'FALSE' : c.attrs.t === undefined || c.attrs.t === 'n' ? numberText(raw, kinds[Number(c.attrs.s) || 0] ?? {}, since1904) : unescaped(raw);
    const node = first(c, 'f');
    const formula = node ? formulaOf(node, index + 1, row, formulas) : '';
    const result = `${cell(value)}${formula ? ` [=${formula}]` : ''}`;
    const delta = result.length - (cells[index]?.length ?? 0);
    cells[index] = result;
    return delta;
}
function officeDiagram(xml) {
    const root = parse(xml);
    const points = new Map(all(root, 'pt').map((p)=>[p.attrs.modelId, p]));
    const below = new Map();
    for (const link of all(root, 'cxn').filter((c)=>(c.attrs.type ?? 'parOf') === 'parOf').sort((a, b)=>Number(a.attrs.srcOrd) - Number(b.attrs.srcOrd)))below.set(link.attrs.srcId, [...(below.get(link.attrs.srcId) ?? []), link.attrs.destId]);
    const told = new Set();
    function tell(id, depth) {
        if (told.has(id)) return [];
        told.add(id);
        const point = points.get(id);
        const words = point && child(point, 't') ? all(child(point, 't'), 'p').map(runs).join(' ').trim() : '';
        return [
            ...words ? [`${'  '.repeat(Math.min(8, depth))}- ${words}`] : [],
            ...(below.get(id) ?? []).flatMap((next)=>tell(next, words ? depth + 1 : depth))
        ];
    }
    return [...points.values()].filter((p)=>p.attrs.type === 'doc').flatMap((p)=>tell(p.attrs.modelId, 0)).join('\n');
}
const CHART_MOST_POINTS = 40;
function officeChart(xml) {
    const root = parse(xml);
    const title = child(first(root, 'chart'), 'title');
    const points = (node)=>{
        const kept = all(node, 'pt').map((p)=>[Number(p.attrs.idx), text(child(p, 'v') ?? p).trim()]);
        return (kept.length ? kept : all(node, 'v').map((v, at)=>[at, text(v).trim()])).sort((a, b)=>a[0] - b[0]).map(([at, v])=>[at, /^-?\d+\.\d{7,}$/.test(v) ? String(Number(Number(v).toPrecision(10))) : v]);
    };
    const names = (node)=>{
        const told = new Map();
        const levels = node ? all(node, 'lvl').reverse() : [];
        for (const level of levels.length ? levels : node ? [node] : [])for (const [at, word] of points(level))told.set(at, told.has(at) ? `${told.get(at)} ${word}` : word);
        return told;
    };
    const series = all(root, 'ser').map((ser)=>{
        const named = names(child(ser, 'cat') ?? child(ser, 'xVal'));
        const values = points(child(ser, 'val') ?? child(ser, 'yVal') ?? { children: [] });
        const told = values.slice(0, CHART_MOST_POINTS).map(([at, value])=>named.has(at) ? `${named.get(at)} ${value}` : value).join(', ');
        return `${[...names(child(ser, 'tx')).values()].join(' ') || 'series'}: ${told}${values.length > CHART_MOST_POINTS ? `, and ${values.length - CHART_MOST_POINTS} more` : ''}`;
    });
    const words = [title ? all(title, 't').map(text).join('').trim() : '', ...series].filter(Boolean).join('; ').replace(/[\r\n\t]+/g, ' ');
    return words ? `[Chart: ${words}]` : '';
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
            id: s.attrs.id ?? '',
            hidden: s.attrs.state === 'hidden' || s.attrs.state === 'veryHidden'
        }));
}
function officeComments(xml, authors) {
    const line = (kind, node, state)=>{
        const words = child(node, 'text') ?? child(node, 'txBody') ?? node;
        const lines = words.name === 'txBody' ? nodes(words).filter((n)=>n.name === 'p').map((n)=>all(n, 't').map(text).join('')) : [text(words)];
        return `[${[kind, authors.get(node.attrs.authorId), state].filter(Boolean).join(', ')}] ${lines.join('\n')}`;
    };
    return all(parse(xml), 'cm').flatMap((c)=>[
            line(first(c, 'parentCm') ? 'reply' : 'comment', c, c.attrs.status === 'active' ? '' : c.attrs.status),
            ...all(c, 'reply').map((r)=>line('reply', r))
        ]).join('\n');
}
function officeSlideIds(xml) {
    return all(parse(xml), 'sldId').map((s)=>s.attrs.id ?? '');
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
    const entries = readSelectedZipEntries(buf, filePath, (name)=>/^word\/(?:document|styles|numbering|footnotes|endnotes|comments|header\d*|footer\d*)\.xml$|^word\/charts\/chart\d*\.xml$/.test(name));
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
    const numbering = entries.get('word/numbering.xml')?.toString('utf8');
    const charts = [...entries.keys()].filter((k)=>k.startsWith('word/charts/')).sort((a, b)=>a.localeCompare(b, 'en', { numeric: true })).map((key)=>officeChart(entries.get(key).toString('utf8')));
    return [...order.map((key)=>entries.has(key) ? officeWord(entries.get(key).toString('utf8'), styles, numbering) : ''), ...charts].filter(Boolean).join('\n\n');
}
function officeTarget(base, target) {
    return posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(base, target));
}
function extractPptxText(buf, filePath) {
    const entries = readSelectedZipEntries(buf, filePath, (name)=>/^ppt\/(?:presentation|commentAuthors|authors)\.xml$/.test(name) || name === 'ppt/_rels/presentation.xml.rels' || /^ppt\/(?:slides|notesSlides|comments)\/(?:_rels\/)?[^/]+\.(?:xml|rels)$|^ppt\/diagrams\/data[^/]*\.xml$|^ppt\/charts\/chart\d*\.xml$/.test(name));
    const presentationRels = officeRelationships(entries.get('ppt/_rels/presentation.xml.rels')?.toString('utf8') ?? '');
    const ids = officeSlideIds(entries.get('ppt/presentation.xml')?.toString('utf8') ?? '');
    const authors = new Map([['ppt/commentAuthors.xml', 'cmAuthor'], ['ppt/authors.xml', 'author']].flatMap(([key, name])=>all(parse(entries.get(key)?.toString('utf8') ?? ''), name).map((n)=>[n.attrs.id, n.attrs.name])));
    const keys = ids.length ? ids.map((id)=>officeTarget('ppt', presentationRels.get(id) ?? '')).filter((key)=>entries.has(key)) : [
        ...entries.keys()
    ].filter((k)=>/^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b)=>a.localeCompare(b, 'en', {
            numeric: true
        }));
    return keys.map((key, i)=>{
        const rels = officeRelationships(entries.get(`ppt/slides/_rels/${posix.basename(key)}.rels`)?.toString('utf8') ?? '');
        const slide = entries.get(key).toString('utf8');
        const parts = [
            `## Slide ${i + 1}${/<p:sld\b[^>]*\sshow="0"/.test(slide) ? ' (hidden)' : ''}`,
            officeSlides(slide)
        ];
        for (const target of rels.values()){
            const path = officeTarget('ppt/slides', target);
            const content = entries.get(path)?.toString('utf8');
            if (!content) continue;
            const notes = path.startsWith('ppt/notesSlides/') ? officeSlides(content) : '';
            if (notes) parts.push(`### Notes\n${notes}`);
            if (path.startsWith('ppt/comments/')) parts.push(`### Comments\n${officeComments(content, authors)}`);
            const diagram = path.startsWith('ppt/diagrams/') ? officeDiagram(content) : '';
            if (diagram) parts.push(`### Diagram\n${diagram}`);
            const chart = path.startsWith('ppt/charts/') ? officeChart(content) : '';
            if (chart) parts.push(chart);
        }
        return parts.filter(Boolean).join('\n');
    }).join('\n\n');
}
function extractOdfText(buf, filePath) {
    const entries = readSelectedZipEntries(buf, filePath, (name)=>name === 'content.xml' || name === 'styles.xml');
    const content = entries.get('content.xml');
    return content ? officeOdf(content.toString('utf8'), entries.get('styles.xml')?.toString('utf8')) : '';
}
function stripHtmlToText(html) {
    const cleaned = html.replace(/<(?:script|style|head)\b[^>]*>[\s\S]*?<\/(?:script|style|head)>/gi, '').replace(/<br\b[^>]*\/?>/gi, '\n').replace(/<\/(?:p|div|h[1-6]|li|tr|blockquote|section|article)>/gi, '\n').replace(/<\/td>/gi, '\t').replace(/<[^>]+>/g, '');
    return decodeXmlEntities(cleaned).replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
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
const RTF_CHARSETS = new Map([[0, 1252], [77, 10000], [128, 932], [129, 949], [134, 936], [136, 950], [161, 1253], [162, 1254], [163, 1258], [177, 1255], [178, 1256], [186, 1257], [204, 1251], [222, 874], [238, 1250]]);
const RTF_PAGES = new Map([[932, 'shift_jis'], [936, 'gbk'], [949, 'euc-kr'], [950, 'big5'], [10000, 'macintosh'], [65001, 'utf-8']]);
const RTF_SIGNS = new Map([['par', '\n'], ['line', '\n'], ['row', '\n'], ['sect', '\n'], ['page', '\n'], ['tab', '\t'], ['cell', '\t'], ['emdash', '\u2014'], ['endash', '\u2013'], ['lquote', '\u2018'], ['rquote', '\u2019'], ['ldblquote', '\u201C'], ['rdblquote', '\u201D'], ['bullet', '\u2022']]);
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
    const fonts = new Map();
    let skip = false, page = 1252, font = null, after = 1, jump = 0, bytes = [], i = 0;
    const len = rtf.length;
    const flush = ()=>{
        if (!bytes.length) return;
        const own = fonts.get(font) ?? page;
        out.push(new TextDecoder(RTF_PAGES.get(own) ?? (own >= 1250 && own <= 1258 || own === 874 ? `windows-${own}` : 'windows-1252')).decode(Uint8Array.from(bytes)));
        bytes = [];
    };
    const letter = (code)=>{
        if (jump > 0) jump--;
        else if (!skip) bytes.push(code);
    };
    const say = (words)=>{
        if (jump > 0) jump--;
        else if (!skip) {
            flush();
            out.push(words);
        }
    };
    while(i < len){
        const ch = rtf[i];
        if (ch === '{') {
            flush();
            stack.push({
                skip,
                font,
                after
            });
            jump = 0;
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
            flush();
            ({ skip, font, after } = prev);
            jump = 0;
            i++;
            continue;
        }
        if (ch === '\r' || ch === '\n') {
            i++;
            continue;
        }
        if (ch !== '\\') {
            letter(ch.charCodeAt(0));
            i++;
            continue;
        }
        i++;
        if (i >= len) break;
        const next = rtf[i];
        if (next === '\'') {
            const hex = rtf.slice(i + 1, i + 3);
            if (/^[0-9a-fA-F]{2}$/.test(hex)) letter(Number.parseInt(hex, 16));
            i += 3;
            continue;
        }
        const wordMatch = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i, i + 64));
        if (!wordMatch) {
            const sign = { '\\': '\\', '{': '{', '}': '}', '~': ' ', '_': '-', '\r': '\n', '\n': '\n' }[next];
            if (sign !== undefined) say(sign);
            i++;
            continue;
        }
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
            flush();
            skip = true;
            continue;
        }
        if (RTF_SIGNS.has(word)) say(RTF_SIGNS.get(word));
        else if (word === 'ansicpg') page = Number(param) || 1252;
        else if (word === 'mac') page = 10000;
        else if (word === 'uc') after = Number(param) || 0;
        else if (word === 'f' && param !== undefined) {
            flush();
            font = Number(param);
        } else if (word === 'fcharset') {
            if (RTF_CHARSETS.has(Number(param))) fonts.set(font, RTF_CHARSETS.get(Number(param)));
        } else if (word === 'u' && param !== undefined) {
            const code = Number.parseInt(param, 10);
            say(String.fromCharCode(code < 0 ? code + 65536 : code));
            jump = after;
        }
    }
    if (stack.length) throw new Error(`${filePath}: RTF has unbalanced groups.`);
    flush();
    return out.join('').replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function officeImages(entries) {
    return entries.filter((entry)=>!entry.isDirectory && /^(?:word|xl|ppt)\/media\//.test(entry.name) && /\.(?:png|jpe?g|gif|svg|webp|bmp|tiff?|emf|wmf)$/i.test(entry.name)).map((entry)=>`[Image: ${entry.name.replace(/[\r\n\t]/g, ' ')}]`);
}
function renderDocumentBytes(buf, ext, filePath = `document.${ext}`) {
    if (buf.length > RICH_CONTAINER_MAX_BYTES) throw new Error(`Container file (${formatFileSize(buf.length)}) exceeds the maximum allowed container size (${formatFileSize(RICH_CONTAINER_MAX_BYTES)}): ${filePath}`);
    if (ext !== 'rtf' && findEocdOffset(buf) === -1) throw new Error(`${filePath}: truncated ZIP; central directory is missing.`);
    let body = '';
    switch(ext){
        case 'docx':
            body = extractDocxText(buf, filePath);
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
        'pptx'
    ].includes(ext)) {
        const images = officeImages(readZipEntries(buf, filePath));
        if (images.length) body += `\n\n${images.join('\n')}`;
    }
    return `(document: ${ext})\n${body}`.trimEnd();
}
async function* documents() {
    let header = Buffer.alloc(0);
    let request;
    let parts = [];
    let remaining = 0;
    for await (const bytes of process.stdin) {
        let at = 0;
        while (at < bytes.length) {
            if (!request) {
                const newline = bytes.indexOf(10, at);
                if (newline === -1) {
                    header = Buffer.concat([header, bytes.subarray(at)]);
                    break;
                }
                request = JSON.parse(Buffer.concat([header, bytes.subarray(at, newline)]).toString());
                header = Buffer.alloc(0);
                remaining = request.bytes;
                at = newline + 1;
            }
            const take = Math.min(bytes.length - at, remaining);
            parts.push(bytes.subarray(at, at + take));
            remaining -= take;
            at += take;
            if (remaining === 0) {
                yield { ...request, data: Buffer.concat(parts, request.bytes) };
                request = undefined;
                parts = [];
            }
        }
    }
}
for await (const { data, file, ext, job } of documents()) {
    try {
        const reply = ext === 'xlsx' ? await renderWorkbook(file, data, job) : { text: renderDocumentBytes(data, ext, file) };
        process.stdout.write(JSON.stringify(reply) + '\n');
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        process.stdout.write(JSON.stringify({ text: '', error: message }) + '\n');
    }
}

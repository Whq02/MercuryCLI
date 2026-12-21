import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, extname, join, resolve, posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import * as engines from './engines.bundle.mjs'
const { strFromU8, strToU8, zipSync, marked } = engines

class DocumentIssue extends Error {
  constructor(issue, ...slots) {
    super(issue)
    this.issue = issue
    this.slots = slots.map(([name, value]) => ({name, value}))
  }
}

function receive() {
  const one = Buffer.alloc(1)
  let length = ''
  while (true) {
    if (readSync(0,one,0,1,null) !== 1) throw new DocumentIssue('INPUT_CLOSED')
    if (one[0] === 10) break
    length += String.fromCharCode(one[0])
  }
  if (length === '-1') return null
  const bytes = Buffer.alloc(Number(length))
  for (let n = 0; n < bytes.length;) {
    const got = readSync(0,bytes,n,bytes.length-n,null)
    if (!got) throw new DocumentIssue('INPUT_CLOSED')
    n += got
  }
  return bytes
}
function send(frame, bytes) {
  writeSync(1, JSON.stringify({...frame, size:bytes?.byteLength ?? 0}) + '\n')
  if (bytes) for (let n=0; n<bytes.byteLength;) n+=writeSync(1,bytes,n,bytes.byteLength-n)
}
function ask(kind, path, bytes) {
  send({kind,path},bytes)
  return receive()
}
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const documentPath = path => ask('path',path).toString()
const pdfTextRoad = 'PDF.js text extraction'
const parsePdfText = async bytes => JSON.parse(ask('pdf','',bytes).toString())
const printDocument = async html => ask('print','',Buffer.from(html))
const whichSync = name => ask('which',name)?.toString()
const getScratchpadDir = () => ask('scratch','').toString()
const execFileNoThrowWithCwd = (binary,args,options) => new Promise(accept => {
  execFile(binary,args,{...options,signal:options.abortSignal,windowsHide:true}, (err,stdout,stderr) => accept({code:err?.code ?? 0, stdout, stderr, error:err?.message}))
})
const io = {read: async path => ask('read', path), signal: new AbortController().signal}

const escapeXml = (text)=>text.replace(/[&<>"']/g, (c)=>({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&apos;'
        })[c]);
const textOf = (value)=>value == null ? '' : String(value);
function parseCsv(csv) {
    const rows = [];
    let row = [], field = '', quoted = false, closed = false;
    for(let i = 0; i < csv.length; i++){
        const c = csv[i];
        if (quoted) {
            if (c === '"' && csv[i + 1] === '"') {
                field += '"';
                i++;
            } else if (c === '"') {
                quoted = false;
                closed = true;
            } else field += c;
        } else if (c === ',' || c === '\r' || c === '\n') {
            row.push(field);
            field = '';
            closed = false;
            if (c !== ',') {
                rows.push(row);
                row = [];
                if (c === '\r' && csv[i + 1] === '\n') i++;
            }
        } else if (c === '"' && field === '' && !closed) quoted = true;
        else {
            if (closed || c === '"') throw new DocumentIssue('CSV_QUOTE');
            field += c;
        }
    }
    if (quoted) throw new DocumentIssue('CSV_OPEN');
    if (field !== '' || row.length || closed || csv.endsWith(',')) {
        row.push(field);
        rows.push(row);
    }
    return rows;
}
function writeCsv(rows) {
    return rows.map((row)=>row.map((value)=>{
            const s = textOf(value);
            return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
        }).join(',')).join('\r\n') + '\r\n';
}
function markdownBlocks(markdown) {
    const notes = [];
    const body = markdown.replace(/^\[\^([^\]]+)\]:[ \t]*(.*)$/gm, (_m, id, text)=>{
        notes.push({
            kind: 'footnote',
            id,
            text
        });
        return '';
    });
    const blocks = [];
    const walk = (tokens)=>{
        for (const token of tokens){
            if (token.type === 'heading') blocks.push({
                kind: 'heading',
                level: token.depth,
                text: token.text
            });
            else if (token.type === 'table') {
                const table = token;
                blocks.push({
                    kind: 'table',
                    rows: [
                        table.header.map((c)=>c.text),
                        ...table.rows.map((r)=>r.map((c)=>c.text))
                    ]
                });
            } else if (token.type === 'list') {
                const list = token;
                blocks.push({
                    kind: 'list',
                    ordered: list.ordered,
                    items: list.items.map((i)=>i.text)
                });
            } else if (token.type === 'blockquote') walk(token.tokens ?? []);
            else if (token.type === 'hr') blocks.push({
                kind: 'pageBreak'
            });
            else if (token.type === 'html' && /^<!--\s*pagebreak\s*-->\s*$/.test(token.raw)) blocks.push({
                kind: 'pageBreak'
            });
            else if (token.type === 'paragraph') {
                const images = (token.tokens ?? []).filter((t)=>t.type === 'image');
                const rest = (token.tokens ?? []).filter((t)=>t.type !== 'image').map((t)=>t.raw).join('').trim();
                if (rest) blocks.push({
                    kind: 'paragraph',
                    text: rest
                });
                for (const image of images)blocks.push({
                    kind: 'image',
                    path: image.href,
                    alt: image.text
                });
            } else if ('text' in token && typeof token.text === 'string') blocks.push({
                kind: 'paragraph',
                text: token.text
            });
            else if (token.type === 'html') blocks.push({
                kind: 'paragraph',
                text: token.raw
            });
        }
    };
    walk(marked.lexer(body));
    return [
        ...blocks,
        ...notes
    ];
}
function contentBlocks(input) {
    const blocks = [
        ...markdownBlocks(input.markdown ?? ''),
        ...input.blocks ?? []
    ];
    if (input.titlePage) blocks.unshift({
        kind: 'heading',
        level: 1,
        text: input.titlePage.title
    }, ...[
        input.titlePage.subtitle,
        input.titlePage.author
    ].filter((s)=>Boolean(s)).map((text)=>({
            kind: 'paragraph',
            text
        })), {
        kind: 'pageBreak'
    });
    return blocks;
}
function contentSheets(input, blocks) {
    const sheets = [
        ...input.sheets ?? []
    ];
    if (input.csv !== undefined) sheets.push({
        name: input.sheet ?? 'Sheet1',
        rows: parseCsv(input.csv)
    });
    if (input.json) {
        const keys = [
            ...new Set(input.json.flatMap((row)=>Object.keys(row)))
        ];
        sheets.push({
            name: input.sheet ?? 'Sheet1',
            rows: [
                keys,
                ...input.json.map((row)=>keys.map((k)=>row[k] ?? null))
            ]
        });
    }
    for (const b of blocks)if (b.kind === 'table') sheets.push({
        name: b.name ?? `Table${sheets.length + 1}`,
        rows: b.rows
    });
    if (!sheets.length) sheets.push({
        name: input.sheet ?? 'Sheet1',
        rows: blocks.flatMap((b)=>b.kind === 'heading' || b.kind === 'paragraph' ? [
                [
                    b.text
                ]
            ] : b.kind === 'list' ? b.items.map((s)=>[
                    s
                ]) : [])
    });
    return sheets;
}
function blocksMarkdown(blocks) {
    return blocks.map((b)=>{
        if (b.kind === 'heading') return `${'#'.repeat(b.level ?? 1)} ${b.text}`;
        if (b.kind === 'paragraph') return b.text;
        if (b.kind === 'list') return b.items.map((text, i)=>`${b.ordered ? `${i + 1}.` : '-'} ${text}`).join('\n');
        if (b.kind === 'image') return `![${b.alt ?? ''}](${b.path})`;
        if (b.kind === 'pageBreak') return '<!-- pagebreak -->';
        if (b.kind === 'footnote') return `[^${b.id}]: ${b.text}`;
        return b.rows.map((row, i)=>`| ${row.map((v)=>textOf(v).replaceAll('|', '\\|').replaceAll('\n', '<br>')).join(' | ')} |${i === 0 ? `\n| ${row.map(()=>'---').join(' | ')} |` : ''}`).join('\n');
    }).join('\n\n') + '\n';
}
function inlineHtml(text) {
    const render = (tokens)=>tokens.map((t)=>{
            if (t.type === 'strong' || t.type === 'em' || t.type === 'del') {
                const tag = t.type === 'strong' ? 'strong' : t.type === 'em' ? 'em' : 'del';
                return `<${tag}>${render(t.tokens ?? [])}</${tag}>`;
            }
            if (t.type === 'codespan') return `<code>${escapeXml(t.text)}</code>`;
            if (t.type === 'link') return /^(https?:|mailto:)/i.test(t.href) ? `<a href="${escapeXml(t.href)}">${render(t.tokens ?? [])}</a>` : render(t.tokens ?? []);
            if (t.type === 'br') return '<br>';
            return escapeXml('text' in t ? String(t.text) : t.raw);
        }).join('');
    return render(marked.Lexer.lexInline(text)).replace(/\[\^([^\]]+)\]/g, '<sup>[$1]</sup>');
}
function plainInline(text) {
    return inlineHtml(text).replace(/<[^>]*>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&');
}
const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DRAW_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const SLIDE_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
function elements(node, namespace, name) {
    return Array.from(node.getElementsByTagNameNS(namespace, name));
}
function readEntries(bytes) {
    if (bytes.byteLength > RICH_CONTAINER_MAX_BYTES) throw new DocumentIssue('DOC_LIMIT');
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const entries = Object.create(null);
    let total = 0;
    for (const entry of readZipEntries(buffer)){
        const name = entry.name;
        if (name.startsWith('/') || name.split(/[\\/]/).includes('..')) throw new DocumentIssue('BAD_ENTRY', ['name', String(name)]);
        total += entry.uncompressedSize;
        if (total > RICH_CONTAINER_MAX_BYTES) throw new DocumentIssue('DOC_TEXT_LIMIT');
        entries[name] = extractZipEntryBuffer(buffer, entry);
    }
    return entries;
}
async function openDocumentArchive(bytes) {
    const entries = readEntries(bytes);
    const { DOMParser, XMLSerializer } = await engines.xml();
    function parseXml(xml) {
        if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new DocumentIssue('XML_DECLARATION');
        const errors = [];
        const doc = new DOMParser({
            errorHandler: {
                warning: (message)=>errors.push(message),
                error: (message)=>errors.push(message),
                fatalError: (message)=>errors.push(message)
            }
        }).parseFromString(xml, 'application/xml');
        if (errors.length) throw new DocumentIssue('XML_INVALID', ['errors', String(errors.join('; '))]);
        return doc;
    }
    function xmlPart(name) {
        const bytes = entries[name];
        if (!bytes) throw new DocumentIssue('DOC_ENTRY', ['name', String(name)]);
        return parseXml(strFromU8(bytes));
    }
    function setXmlPart(name, doc) {
        entries[name] = strToU8(new XMLSerializer().serializeToString(doc));
    }
    function safeForOffice() {
        return Object.entries(entries).every(([name, content])=>{
            if (/\.(bin|vba)$/i.test(name)) return false;
            if (!/\.(xml|rels)$/i.test(name)) return true;
            const doc = parseXml(strFromU8(content));
            const nodes = Array.from(doc.getElementsByTagName('*'));
            if (nodes.some((node)=>node.getAttribute('TargetMode')?.toLowerCase() === 'external')) return false;
            const instructions = (doc.documentElement.textContent ?? '') + nodes.flatMap((node)=>Array.from(node.attributes).map((attr)=>attr.value)).join(' ');
            return !/\b(?:DDEAUTO|DDE|INCLUDETEXT|INCLUDEPICTURE)\b/i.test(instructions);
        });
    }
    function presentationSlides() {
        const presentation = xmlPart('ppt/presentation.xml');
        const relationships = xmlPart('ppt/_rels/presentation.xml.rels');
        const map = new Map(Array.from(relationships.documentElement.childNodes).filter((n)=>n.nodeType === 1).map((n)=>{
            const e = n;
            return [
                e.getAttribute('Id'),
                e
            ];
        }));
        return elements(presentation, SLIDE_NS, 'sldId').map((slide)=>{
            const relation = map.get(slide.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
            if (!relation || relation.getAttribute('TargetMode') === 'External') throw new DocumentIssue('SLIDE_RELATION');
            const path = posix.normalize(posix.join('ppt', relation.getAttribute('Target') ?? ''));
            if (!entries[path] || !path.startsWith('ppt/')) throw new DocumentIssue('SLIDE_MISSING');
            return path;
        });
    }
    return {
        entries,
        xmlPart,
        setXmlPart,
        safeForOffice,
        presentationSlides,
        pack: ()=>zipSync(entries)
    };
}
async function createWorkbook() {
    const { default: excel } = await engines.excel();
    return new excel.Workbook();
}
async function loadImages(blocks, io) {
    const images = new Map();
    for (const b of blocks)if (b.kind === 'image' && !images.has(b.path)) {
        let bytes;
        if (/^data:image\/(png|jpeg);base64,[a-z0-9+/=\r\n]+$/i.test(b.path)) bytes = Buffer.from(b.path.split(',')[1], 'base64');
        else bytes = await io.read(b.path);
        const type = bytes.subarray(0, 8).equals(Buffer.from([
            137,
            80,
            78,
            71,
            13,
            10,
            26,
            10
        ])) ? 'png' : bytes[0] === 255 && bytes[1] === 216 ? 'jpg' : null;
        if (!type) throw new DocumentIssue('PICTURE_TYPE', ['path', String(b.path)]);
        images.set(b.path, {
            bytes,
            type
        });
    }
    return images;
}
async function documentHtml(input, blocks, io) {
    const images = await loadImages(blocks, io);
    const parts = blocks.map((b)=>{
        if (b.kind === 'heading') return `<h${b.level ?? 1}>${inlineHtml(b.text)}</h${b.level ?? 1}>`;
        if (b.kind === 'paragraph') return `<p>${inlineHtml(b.text)}</p>`;
        if (b.kind === 'pageBreak') return '<div class="page-break"></div>';
        if (b.kind === 'list') {
            const tag = b.ordered ? 'ol' : 'ul';
            return `<${tag}>${b.items.map((t)=>`<li>${inlineHtml(t)}</li>`).join('')}</${tag}>`;
        }
        if (b.kind === 'table') return `<table>${b.rows.map((row, i)=>`<tr>${row.map((c)=>`<${i === 0 ? 'th' : 'td'}>${inlineHtml(textOf(c))}</${i === 0 ? 'th' : 'td'}>`).join('')}</tr>`).join('')}</table>`;
        if (b.kind === 'footnote') return `<p class="footnote">[${escapeXml(b.id)}] ${inlineHtml(b.text)}</p>`;
        const image = images.get(b.path);
        return `<figure><img src="data:image/${image.type === 'jpg' ? 'jpeg' : 'png'};base64,${image.bytes.toString('base64')}" alt="${escapeXml(b.alt ?? '')}" style="max-width:100%;width:${b.width ?? 480}px;height:auto"><figcaption>${escapeXml(b.alt ?? '')}</figcaption></figure>`;
    });
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${escapeXml(input.metadata?.title ?? input.titlePage?.title ?? '')}</title><style>body{font:11pt/1.5 Georgia,serif;color:#202020}h1,h2,h3,h4,h5,h6{break-after:avoid}table{border-collapse:collapse;width:100%;break-inside:auto}th,td{border:1px solid #999;padding:6px;text-align:left}tr,figure{break-inside:avoid}.page-break{break-after:page}.footnote,footer{font-size:9pt}pre{white-space:pre-wrap}</style></head><body>${input.header ? `<header>${escapeXml(input.header)}</header>` : ''}${parts.join('\n')}${input.footer ? `<footer>${escapeXml(input.footer)}</footer>` : ''}</body></html>`;
}
async function buildDocxBody(blocks, io) {
    const images = await loadImages(blocks, io);
    const { FootnoteReferenceRun, HeadingLevel, ImageRun, PageBreak, Paragraph, Table, TableCell, TableRow, TextRun } = await engines.docx();
    const notes = new Map();
    function docxRuns(text) {
        const runs = [];
        const walk = (tokens, style = {})=>{
            for (const t of tokens){
                if (t.type === 'strong' || t.type === 'em' || t.type === 'del') walk(t.tokens ?? [], {
                    ...style,
                    ...t.type === 'strong' ? {
                        bold: true
                    } : t.type === 'em' ? {
                        italics: true
                    } : {
                        strike: true
                    }
                });
                else if (t.type === 'link') walk(t.tokens ?? [], style);
                else {
                    const value = t.type === 'br' ? '\n' : 'text' in t ? String(t.text) : t.raw;
                    for (const part of value.split(/(\[\^[^\]]+\])/)){
                        const note = /^\[\^([^\]]+)\]$/.exec(part);
                        const id = note ? notes.get(note[1]) : undefined;
                        if (id !== undefined) runs.push(new FootnoteReferenceRun(id));
                        else runs.push(new TextRun({
                            text: part,
                            ...style,
                            ...t.type === 'codespan' ? {
                                font: 'Courier New'
                            } : {}
                        }));
                    }
                }
            }
        };
        walk(marked.Lexer.lexInline(text));
        return runs;
    }
    const footnotes = {};
    for (const b of blocks)if (b.kind === 'footnote') {
        if (notes.has(b.id)) throw new DocumentIssue('FOOTNOTE', ['id', String(b.id)]);
        const id = notes.size + 1;
        notes.set(b.id, id);
        footnotes[id] = {
            children: [
                new Paragraph(b.text)
            ]
        };
    }
    const children = [];
    for (const b of blocks){
        if (b.kind === 'heading') children.push(new Paragraph({
            children: docxRuns(b.text),
            heading: HeadingLevel[`HEADING_${b.level ?? 1}`]
        }));
        else if (b.kind === 'paragraph') children.push(new Paragraph({
            children: docxRuns(b.text)
        }));
        else if (b.kind === 'list') b.items.forEach((text, i)=>children.push(new Paragraph({
                children: docxRuns(b.ordered ? `${i + 1}. ${text}` : text),
                ...b.ordered ? {} : {
                    bullet: {
                        level: 0
                    }
                }
            })));
        else if (b.kind === 'table') children.push(new Table({
            rows: b.rows.map((row)=>new TableRow({
                    children: row.map((value)=>new TableCell({
                            children: [
                                new Paragraph({
                                    children: docxRuns(textOf(value))
                                })
                            ]
                        }))
                }))
        }));
        else if (b.kind === 'image') {
            const image = images.get(b.path);
            children.push(new Paragraph({
                children: [
                    new ImageRun({
                        data: image.bytes,
                        type: image.type,
                        transformation: {
                            width: b.width ?? 480,
                            height: b.height ?? 320
                        },
                        altText: {
                            title: b.alt ?? '',
                            description: b.alt ?? '',
                            name: b.alt ?? ''
                        }
                    })
                ]
            }));
        } else if (b.kind === 'pageBreak') children.push(new Paragraph({
            children: [
                new PageBreak()
            ]
        }));
    }
    return {
        children,
        footnotes
    };
}
async function createDocx(input, blocks, io) {
    const { Document, Footer, Header, Packer, PageNumber, Paragraph, PatchType, TextRun, patchDocument } = await engines.docx();
    if (input.template) {
        if (blocks.length || input.header || input.footer || input.titlePage) throw new DocumentIssue('TEMPLATE');
        const patches = Object.fromEntries(Object.entries(input.replacements ?? {}).map(([key, text])=>[
                key,
                {
                    type: PatchType.PARAGRAPH,
                    children: [
                        new TextRun(text)
                    ]
                }
            ]));
        return patchDocument({
            data: await io.read(input.template),
            outputType: 'uint8array',
            patches,
            keepOriginalStyles: true
        });
    }
    const { children, footnotes } = await buildDocxBody(blocks, io);
    const margin = (input.margin ?? 54) * 20;
    const size = input.paper === 'Letter' ? {
        width: 12240,
        height: 15840
    } : {
        width: 11906,
        height: 16838
    };
    const footerRuns = [
        new TextRun(input.footer ?? '')
    ];
    if (input.pageNumbers) footerRuns.push(new TextRun({
        children: [
            ' ',
            PageNumber.CURRENT
        ]
    }));
    const doc = new Document({
        title: input.metadata?.title,
        creator: input.metadata?.author,
        subject: input.metadata?.subject,
        keywords: input.metadata?.keywords?.join(', '),
        footnotes,
        sections: [
            {
                properties: {
                    page: {
                        size,
                        margin: {
                            top: margin,
                            bottom: margin,
                            left: margin,
                            right: margin
                        }
                    }
                },
                headers: input.header ? {
                    default: new Header({
                        children: [
                            new Paragraph(input.header)
                        ]
                    })
                } : undefined,
                footers: input.footer || input.pageNumbers ? {
                    default: new Footer({
                        children: [
                            new Paragraph({
                                children: footerRuns
                            })
                        ]
                    })
                } : undefined,
                children: children.length ? children : [
                    new Paragraph('')
                ]
            }
        ]
    });
    return Packer.toBuffer(doc);
}
function wrap(text, font, size, width) {
    const lines = [];
    for (const paragraph of text.split('\n')){
        let line = '';
        for (const word of paragraph.split(/\s+/)){
            if (line && font.widthOfTextAtSize(`${line} ${word}`, size) > width) {
                lines.push(line);
                line = '';
            }
            for (const char of word){
                if (line && font.widthOfTextAtSize(line + char, size) > width) {
                    lines.push(line);
                    line = '';
                }
                line += char;
            }
            line += ' ';
        }
        lines.push(line.trimEnd());
    }
    return lines;
}
async function plainPdf(input, blocks, io) {
    const { PDFDocument, StandardFonts } = await engines.pdf();
    const pdf = await PDFDocument.create();
    if (input.metadata?.title) pdf.setTitle(input.metadata.title);
    if (input.metadata?.author) pdf.setAuthor(input.metadata.author);
    if (input.metadata?.subject) pdf.setSubject(input.metadata.subject);
    if (input.metadata?.keywords) pdf.setKeywords(input.metadata.keywords);
    const regular = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const [width, height] = input.paper === 'Letter' ? [
        612,
        792
    ] : [
        595.28,
        841.89
    ];
    const margin = input.margin ?? 54;
    if (margin * 2 >= width - 40 || margin * 2 >= height - 40) throw new DocumentIssue('MARGINS');
    let page = pdf.addPage([
        width,
        height
    ]), y = height - margin;
    const next = ()=>{
        page = pdf.addPage([
            width,
            height
        ]);
        y = height - margin;
    };
    const line = (text, size = 11, font = regular)=>{
        let lines;
        try {
            lines = wrap(plainInline(text), font, size, width - margin * 2);
        } catch  {
            throw new DocumentIssue('FONT');
        }
        for (const row of lines){
            if (y - size * 1.5 < margin) next();
            page.drawText(row, {
                x: margin,
                y: y - size,
                size,
                font
            });
            y -= size * 1.5;
        }
        y -= 5;
    };
    const images = await loadImages(blocks, io);
    for (const b of blocks){
        io.signal.throwIfAborted();
        if (b.kind === 'pageBreak') next();
        else if (b.kind === 'heading') line(b.text, 24 - ((b.level ?? 1) - 1) * 2, bold);
        else if (b.kind === 'paragraph') line(b.text);
        else if (b.kind === 'list') b.items.forEach((t, i)=>line(`${b.ordered ? `${i + 1}.` : '-'} ${t}`));
        else if (b.kind === 'table') b.rows.forEach((row)=>line(row.map(textOf).join(' | ')));
        else if (b.kind === 'footnote') line(`[${b.id}] ${b.text}`, 9);
        else {
            const source = images.get(b.path);
            const image = source.type === 'png' ? await pdf.embedPng(source.bytes) : await pdf.embedJpg(source.bytes);
            const scale = Math.min((b.width ?? image.width) / image.width, (width - margin * 2) / image.width, (height - margin * 2) / image.height);
            const w = image.width * scale, h = image.height * scale;
            if (y - h < margin) next();
            page.drawImage(image, {
                x: margin,
                y: y - h,
                width: w,
                height: h
            });
            y -= h + 10;
        }
    }
    pdf.getPages().forEach((p, i)=>{
        if (input.header) p.drawText(input.header, {
            x: margin,
            y: height - margin / 2,
            size: 9,
            font: regular
        });
        if (input.footer) p.drawText(input.footer, {
            x: margin,
            y: margin / 2,
            size: 9,
            font: regular
        });
        if (input.pageNumbers) p.drawText(String(i + 1), {
            x: width - margin,
            y: margin / 2,
            size: 9,
            font: regular
        });
    });
    return pdf.save();
}
async function createDocument(input, io) {
    if (!input.output) throw new DocumentIssue('CREATE_OUTPUT');
    const output = documentPath(input.output), format = extname(output).toLowerCase();
    const blocks = contentBlocks(input);
    let bytes, road;
    if (format === '.md') {
        bytes = Buffer.from(blocksMarkdown(blocks));
        road = 'markdown';
    } else if (format === '.html') {
        bytes = Buffer.from(await documentHtml(input, blocks, io));
        road = 'html';
    } else if (format === '.docx') {
        bytes = await createDocx(input, blocks, io);
        road = input.template ? 'docx template' : 'docx';
    } else if (format === '.pdf') {
        const printed = await printDocument(await documentHtml(input, blocks, io), input, io.owner, io.signal);
        bytes = printed ?? await plainPdf(input, blocks, io);
        if (printed && input.metadata) {
            const { PDFDocument } = await engines.pdf();
            const pdf = await PDFDocument.load(printed);
            if (input.metadata.title !== undefined) pdf.setTitle(input.metadata.title);
            if (input.metadata.author !== undefined) pdf.setAuthor(input.metadata.author);
            if (input.metadata.subject !== undefined) pdf.setSubject(input.metadata.subject);
            if (input.metadata.keywords !== undefined) pdf.setKeywords(input.metadata.keywords);
            bytes = await pdf.save();
        }
        road = printed ? 'browser print' : 'pdf-lib plain layout';
    } else if (format === '.xlsx') {
        const book = await createWorkbook();
        book.creator = input.metadata?.author ?? '';
        book.title = input.metadata?.title ?? '';
        for (const sheet of contentSheets(input, blocks)){
            const page = book.addWorksheet(sheet.name);
            page.addRows(sheet.rows);
            page.getRow(1).font = {
                bold: true
            };
            page.columns.forEach((column)=>{
                column.width = 24;
            });
            page.headerFooter.oddHeader = input.header ?? '';
            page.headerFooter.oddFooter = `${input.footer ?? ''}${input.pageNumbers ? ' &P' : ''}`;
        }
        const prose = blocks.filter((b)=>b.kind !== 'table' && b.kind !== 'image' && b.kind !== 'pageBreak');
        let contentSheet = book.worksheets[0];
        if (prose.length && blocks.some((b)=>b.kind === 'table')) {
            let name = 'Document', n = 1;
            while(book.getWorksheet(name))name = `Document${n++}`;
            contentSheet = book.addWorksheet(name);
            for (const b of prose){
                if (b.kind === 'heading' || b.kind === 'paragraph' || b.kind === 'footnote') contentSheet.addRow([
                    b.kind,
                    plainInline(b.text)
                ]);
                else if (b.kind === 'list') b.items.forEach((t)=>contentSheet.addRow([
                        'list',
                        plainInline(t)
                    ]));
            }
            contentSheet.columns.forEach((column)=>{
                column.width = 40;
            });
        }
        const images = await loadImages(blocks, io);
        let imageRow = contentSheet.rowCount + 1;
        for (const b of blocks)if (b.kind === 'image') {
            const image = images.get(b.path);
            const id = book.addImage({
                buffer: image.bytes,
                extension: image.type === 'jpg' ? 'jpeg' : 'png'
            });
            contentSheet.addImage(id, {
                tl: {
                    col: 0,
                    row: imageRow
                },
                ext: {
                    width: b.width ?? 480,
                    height: b.height ?? 320
                }
            });
            imageRow += Math.ceil((b.height ?? 320) / 20) + 1;
        }
        bytes = new Uint8Array(await book.xlsx.writeBuffer());
        road = 'exceljs';
    } else if (format === '.pptx') {
        const { default: Presentation } = await engines.pptx();
        const deck = new Presentation();
        deck.layout = 'LAYOUT_WIDE';
        deck.author = input.metadata?.author ?? '';
        deck.title = input.metadata?.title ?? input.titlePage?.title ?? '';
        const masterObjects = [];
        if (input.header) masterObjects.push({
            text: {
                text: input.header,
                options: {
                    x: 0.6,
                    y: 0.1,
                    w: 12,
                    h: 0.25,
                    fontSize: 10
                }
            }
        });
        if (input.footer) masterObjects.push({
            text: {
                text: input.footer,
                options: {
                    x: 0.6,
                    y: 7.1,
                    w: 11,
                    h: 0.25,
                    fontSize: 10
                }
            }
        });
        deck.defineSlideMaster({
            title: 'Document',
            objects: masterObjects,
            ...input.pageNumbers ? {
                slideNumber: {
                    x: 12,
                    y: 7.1,
                    w: 0.5,
                    h: 0.25,
                    fontSize: 10
                }
            } : {}
        });
        const images = await loadImages(blocks, io);
        let slide = deck.addSlide({
            masterName: 'Document'
        }), y = 0.5;
        const next = ()=>{
            slide = deck.addSlide({
                masterName: 'Document'
            });
            y = 0.5;
        };
        const text = (value, size, bold = false)=>{
            const lines = value.split('\n').flatMap((v)=>v.match(/.{1,85}(?:\s|$)|.{1,85}/g) ?? [
                    ''
                ]);
            for (const part of lines){
                const h = size / 72 * 1.6;
                if (y + h > 6.8) next();
                slide.addText(plainInline(part), {
                    x: 0.6,
                    y,
                    w: 12,
                    h,
                    fontSize: size,
                    bold,
                    breakLine: false
                });
                y += h;
            }
            y += 0.15;
        };
        for (const b of blocks){
            if (b.kind === 'pageBreak') next();
            else if (b.kind === 'heading') {
                if (y > 0.5 && (b.level ?? 1) === 1) next();
                text(b.text, 28, true);
            } else if (b.kind === 'paragraph') text(b.text, 18);
            else if (b.kind === 'footnote') text(`[${b.id}] ${b.text}`, 12);
            else if (b.kind === 'list') b.items.forEach((t, i)=>text(`${b.ordered ? `${i + 1}.` : '•'} ${t}`, 18));
            else if (b.kind === 'table') {
                if (y > 5) next();
                slide.addTable(b.rows.map((r)=>r.map((value)=>({
                            text: textOf(value)
                        }))), {
                    x: 0.6,
                    y,
                    w: 12,
                    fontSize: 16,
                    autoPage: true,
                    autoPageRepeatHeader: true
                });
                y = 7;
            } else {
                if (y > 2) next();
                const image = images.get(b.path);
                slide.addImage({
                    data: `image/${image.type === 'jpg' ? 'jpeg' : 'png'};base64,${image.bytes.toString('base64')}`,
                    x: 0.6,
                    y,
                    w: 8,
                    h: 4
                });
                y += 4.2;
            }
        }
        bytes = await deck.write({
            outputType: 'uint8array'
        });
        road = 'pptxgenjs';
    } else throw new DocumentIssue('OUTPUT_FORMAT', ['format', String(format)]);
    return {
        road,
        files: [
            {
                path: output,
                bytes
            }
        ]
    };
}
async function pdfStructure(bytes) {
    const { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString } = await engines.pdf();
    const pdf = await PDFDocument.load(bytes);
    const outline = [];
    const visited = new Set();
    const walk = (node, level)=>{
        let current = node;
        while(current && !visited.has(current)){
            visited.add(current);
            const title = current.lookup(PDFName.of('Title'));
            let destination = current.lookup(PDFName.of('Dest'));
            const action = current.lookup(PDFName.of('A'));
            if (!destination && action instanceof PDFDict) destination = action.lookup(PDFName.of('D'));
            const pageRef = destination instanceof PDFArray ? destination.get(0) : undefined;
            const index = pageRef ? pdf.getPages().findIndex((page)=>page.ref.toString() === pageRef.toString()) : -1;
            if (title instanceof PDFString || title instanceof PDFHexString) outline.push({
                level,
                title: title.decodeText(),
                page: index >= 0 ? index + 1 : null
            });
            const child = current.lookup(PDFName.of('First'));
            if (child instanceof PDFDict) walk(child, level + 1);
            const next = current.lookup(PDFName.of('Next'));
            current = next instanceof PDFDict ? next : undefined;
        }
    };
    const root = pdf.catalog.lookup(PDFName.of('Outlines'));
    const first = root instanceof PDFDict ? root.lookup(PDFName.of('First')) : undefined;
    if (first instanceof PDFDict) walk(first, 1);
    const images = new Set();
    const forms = new Set();
    const resources = (dict)=>{
        if (!dict || forms.has(dict)) return;
        forms.add(dict);
        const objects = dict.lookup(PDFName.of('XObject'));
        if (!(objects instanceof PDFDict)) return;
        for (const [, ref] of objects.entries()){
            const value = pdf.context.lookup(ref);
            if (!(value instanceof PDFRawStream)) continue;
            if (value.dict.lookup(PDFName.of('Subtype'))?.toString() === '/Image') images.add(value);
            const nested = value.dict.lookup(PDFName.of('Resources'));
            if (nested instanceof PDFDict) resources(nested);
        }
    };
    pdf.getPages().forEach((page)=>resources(page.node.Resources()));
    return {
        outline,
        images: images.size
    };
}
function selectedPages(ranges, count) {
    if (!ranges) return Array.from({
        length: count
    }, (_, i)=>i);
    const out = [];
    for (const part of ranges.split(',')){
        const match = /^\s*(\d+)(?:\s*-\s*(\d*))?\s*$/.exec(part);
        if (!match) throw new DocumentIssue('BAD_RANGE', ['part', String(part)]);
        const start = Number(match[1]), end = match[2] === '' ? count : Number(match[2] ?? match[1]);
        if (start < 1 || end > count || end < start) throw new DocumentIssue('PAGE_RANGE', ['part', String(part)], ['count', String(count)]);
        for(let n = start; n <= end; n++)out.push(n - 1);
    }
    return out;
}
function pdfMetadata(pdf, input) {
    if (input.metadata?.title !== undefined) pdf.setTitle(input.metadata.title);
    if (input.metadata?.author !== undefined) pdf.setAuthor(input.metadata.author);
    if (input.metadata?.subject !== undefined) pdf.setSubject(input.metadata.subject);
    if (input.metadata?.keywords !== undefined) pdf.setKeywords(input.metadata.keywords);
}
async function handlePdf(input, io) {
    const { PDFDocument, degrees } = await engines.pdf();
    if (input.op === 'merge') {
        if (!input.sources?.length || !input.output) throw new DocumentIssue('MERGE_FILES');
        const merged = await PDFDocument.create();
        for (const source of input.sources){
            io.signal.throwIfAborted();
            const pdf = await PDFDocument.load(await io.read(source));
            for (const page of (await merged.copyPages(pdf, pdf.getPageIndices())))merged.addPage(page);
        }
        pdfMetadata(merged, input);
        return {
            road: 'pdf-lib merge',
            files: [
                {
                    path: documentPath(input.output),
                    bytes: await merged.save()
                }
            ]
        };
    }
    if (!input.source) throw new DocumentIssue('PDF_SOURCE');
    const original = await PDFDocument.load(await io.read(input.source));
    const parts = input.op === 'split' ? input.parts : input.output ? [
        {
            pages: input.pages,
            output: input.output
        }
    ] : undefined;
    if (!parts?.length) throw new DocumentIssue('SPLIT_FILES');
    const files = [];
    for (const part of parts){
        io.signal.throwIfAborted();
        const pdf = await PDFDocument.create();
        if (original.getTitle()) pdf.setTitle(original.getTitle());
        if (original.getAuthor()) pdf.setAuthor(original.getAuthor());
        for (const page of (await pdf.copyPages(original, selectedPages(part.pages, original.getPageCount())))){
            if (input.rotate) page.setRotation(degrees((page.getRotation().angle + input.rotate) % 360));
            pdf.addPage(page);
        }
        pdfMetadata(pdf, input);
        files.push({
            path: documentPath(part.output),
            bytes: await pdf.save()
        });
    }
    return {
        road: 'pdf-lib pages',
        files
    };
}
async function htmlMarkdown(html) {
    const { default: TurndownService } = await engines.turndown();
    const turndown = new TurndownService({
        headingStyle: 'atx',
        codeBlockStyle: 'fenced'
    });
    turndown.remove([
        'script',
        'style',
        'iframe',
        'object',
        'embed',
        'link',
        'meta'
    ]);
    turndown.addRule('table', {
        filter: 'table',
        replacement: (_content, node)=>{
            const rows = Array.from(node.querySelectorAll('tr')).map((row)=>Array.from(row.querySelectorAll('th,td')).map((c)=>(c.textContent ?? '').trim().replaceAll('|', '\\|').replaceAll('\n', ' ')));
            return '\n\n' + rows.map((row, i)=>`| ${row.join(' | ')} |${i === 0 ? `\n| ${row.map(()=>'---').join(' | ')} |` : ''}`).join('\n') + '\n\n';
        }
    });
    return turndown.turndown(html);
}
async function sourceBlocks(source, bytes, io) {
    const ext = extname(source).toLowerCase();
    if (ext === '.pdf') {
        const document = await parsePdfText(bytes);
        if (document.pages.some((p)=>p.hasTextLayer && !p.text.trim())) throw new DocumentIssue('PDF_FONTS');
        if (document.pages.some((p)=>!p.hasTextLayer && p.hasImages)) throw new DocumentIssue('PDF_IMAGES');
        return {
            road: pdfTextRoad,
            warnings: [
                { warning: 'PDF_LAYOUT' }
            ],
            blocks: document.pages.flatMap((p, i)=>[
                    ...i ? [
                        {
                            kind: 'pageBreak'
                        }
                    ] : [],
                    {
                        kind: 'paragraph',
                        text: p.text
                    }
                ])
        };
    }
    if (ext === '.pptx') {
        const archive = await openDocumentArchive(bytes);
        const slideNames = archive.presentationSlides();
        return {
            road: 'OOXML slide text',
            warnings: [
                { warning: 'SLIDE_LAYOUT' }
            ],
            blocks: slideNames.flatMap((name, i)=>[
                    ...i ? [
                        {
                            kind: 'pageBreak'
                        }
                    ] : [],
                    ...elements(archive.xmlPart(name), DRAW_NS, 'p').map((p)=>({
                            kind: 'paragraph',
                            text: elements(p, DRAW_NS, 't').map((t)=>t.textContent ?? '').join('')
                        }))
                ])
        };
    }
    let markdown, road, warnings;
    if (ext === '.docx') {
        const { default: mammoth } = await engines.mammoth();
        const converted = await mammoth.convertToHtml({
            buffer: bytes
        }, {
            externalFileAccess: false
        });
        markdown = await htmlMarkdown(converted.value);
        road = 'mammoth';
        warnings = [
            { warning: 'DOCX_LAYOUT' },
            ...converted.messages.map((m)=>m.message)
        ];
    } else if (ext === '.html' || ext === '.htm') {
        markdown = await htmlMarkdown(bytes.toString('utf8'));
        road = 'turndown';
    } else if (ext === '.md' || ext === '.markdown') {
        markdown = bytes.toString('utf8');
        road = 'marked';
    } else throw new DocumentIssue('SOURCE_FORMAT', ['ext', String(ext)]);
    const blocks = markdownBlocks(markdown).map((b)=>{
        if (b.kind !== 'image' || /^data:/i.test(b.path)) return b;
        if (/^[a-z][a-z0-9+.-]*:/i.test(b.path)) documentPath(b.path);
        return {
            ...b,
            path: resolve(dirname(documentPath(source)), b.path)
        };
    });
    for (const b of blocks)if (b.kind === 'image' && !b.path.startsWith('data:')) await io.read(b.path);
    return {
        blocks,
        road,
        warnings
    };
}
async function externalConvert(input, bytes, io) {
    const from = extname(input.source).toLowerCase(), to = extname(input.output).slice(1).toLowerCase();
    const choice = input.renderer ?? 'auto';
    if (![
        'auto',
        'libreoffice',
        'pandoc'
    ].includes(choice)) return null;
    const soffice = whichSync('soffice');
    const pandoc = whichSync('pandoc');
    const office = to === 'pdf' && [
        '.docx',
        '.pptx'
    ].includes(from) && choice !== 'pandoc';
    const pandocRoute = from === '.docx' && [
        'html',
        'md'
    ].includes(to) && choice !== 'libreoffice';
    const binary = office ? soffice : pandocRoute ? pandoc : null;
    if (!binary) {
        if (choice !== 'auto') throw new DocumentIssue('CONVERTER', ['choice', String(choice)], ['from', String(from)], ['to', String(to)]);
        return null;
    }
    const archive = await openDocumentArchive(bytes);
    if (!archive.safeForOffice()) {
        if (choice !== 'auto') throw new DocumentIssue('EXTERNAL');
        return null;
    }
    if (pandocRoute && to === 'md' && Object.keys(archive.entries).some((name)=>name.startsWith('word/media/'))) return null;
    const scratch = getScratchpadDir();
    mkdirSync(scratch, {
        recursive: true
    });
    const dir = mkdtempSync(join(scratch, 'document-'));
    try {
        const staged = join(dir, `input${from}`), output = join(dir, `input.${to}`);
        writeFileSync(staged, bytes);
        const profile = join(dir, 'office-profile');
        mkdirSync(profile);
        writeFileSync(join(profile, 'registrymodifications.xcu'), '<?xml version="1.0"?><oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>');
        const args = office ? [
            `-env:UserInstallation=${pathToFileURL(profile).href}`,
            '--headless',
            '--norestore',
            '--convert-to',
            to,
            '--outdir',
            dir,
            staged
        ] : [
            '--sandbox',
            '--from=docx',
            `--to=${to === 'md' ? 'gfm' : 'html'}`,
            '--wrap=none',
            ...to === 'html' ? [
                '--embed-resources',
                '--standalone'
            ] : [],
            '--output',
            output,
            staged
        ];
        const result = await execFileNoThrowWithCwd(binary, args, {
            cwd: dir,
            abortSignal: io.signal,
            timeout: 120_000,
            env: {
                HOME: dir,
                USERPROFILE: dir,
                XDG_CONFIG_HOME: dir
            }
        });
        if (result.code !== 0) throw new DocumentIssue('PROGRAM_FAILED', ['program', String(office ? 'LibreOffice' : 'pandoc')], ['code', String(result.code)], ['error', String(result.stderr || result.error)]);
        return {
            road: office ? 'LibreOffice' : 'pandoc',
            files: [
                {
                    path: documentPath(input.output),
                    bytes: readFileSync(output)
                }
            ]
        };
    } finally{
        rmSync(dir, {
            recursive: true,
            force: true
        });
    }
}
async function appendDocx(input, bytes, io) {
    const archive = await openDocumentArchive(bytes);
    const doc = archive.xmlPart('word/document.xml');
    const body = elements(doc, WORD_NS, 'body')[0];
    if (!body) throw new DocumentIssue('DOCX_BODY');
    const key = `append_${randomUUID().replaceAll('-', '')}`;
    const paragraph = doc.createElementNS(WORD_NS, 'w:p'), run = doc.createElementNS(WORD_NS, 'w:r'), text = doc.createElementNS(WORD_NS, 'w:t');
    text.textContent = `{{${key}}}`;
    run.appendChild(text);
    paragraph.appendChild(run);
    const section = Array.from(body.childNodes).find((node)=>node.nodeType === 1 && node.localName === 'sectPr');
    body.insertBefore(paragraph, section ?? null);
    archive.setXmlPart('word/document.xml', doc);
    const { children, footnotes } = await buildDocxBody(contentBlocks(input), io);
    const { patchDocument, PatchType } = await engines.docx();
    const result = await patchDocument({
        data: archive.pack(),
        outputType: 'uint8array',
        patches: {
            [key]: {
                type: PatchType.DOCUMENT,
                children
            }
        },
        footnotes,
        keepOriginalStyles: true,
        properties: {
            title: input.metadata?.title,
            creator: input.metadata?.author
        }
    });
    return {
        road: 'docx append',
        files: [
            {
                path: documentPath(input.output),
                bytes: result
            }
        ]
    };
}
function jsonCell(cell) {
    const value = cell.value !== null && typeof cell.value === 'object' && 'result' in cell.value ? cell.value.result : cell.value;
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    return value === null || value === undefined || cell.text === '' ? null : cell.text;
}
async function convertDocument(input, io) {
    if (!input.source || !input.output) throw new DocumentIssue('CONVERT_FILES');
    const from = extname(input.source).toLowerCase(), to = extname(input.output).toLowerCase();
    const bytes = await io.read(input.source);
    if (from === '.pdf' && to === '.pdf') return handlePdf(input, io);
    if (input.append || from === '.docx' && to === '.docx' && input.metadata) {
        if (from !== '.docx' || to !== '.docx') throw new DocumentIssue('APPEND_FILES');
        return appendDocx(input, bytes, io);
    }
    if (from === '.xlsx' && (to === '.csv' || to === '.json')) {
        const book = await createWorkbook();
        await book.xlsx.load(bytes);
        if (book.worksheets.length > 1 && !input.sheet) throw new DocumentIssue('SHEET_SELECT', ['sheets', String(book.worksheets.map((s)=>s.name).join(', '))]);
        const sheet = input.sheet ? book.getWorksheet(input.sheet) : book.worksheets[0];
        if (!sheet) throw new DocumentIssue('SHEET_MISSING', ['sheet', String(input.sheet ?? '')]);
        const cells = (r)=>Array.from({
                length: sheet.columnCount
            }, (_, c)=>sheet.getRow(r).getCell(c + 1));
        if (to === '.json') {
            const keys = cells(1).map((cell, c)=>cell.text || `column${c + 1}`);
            const records = [];
            for(let r = 2; r <= sheet.rowCount; r++)records.push(Object.fromEntries(cells(r).map((cell, c)=>[
                        keys[c],
                        jsonCell(cell)
                    ])));
            return {
                road: 'exceljs JSON',
                files: [
                    {
                        path: documentPath(input.output),
                        bytes: Buffer.from(`${JSON.stringify(records, null, 2)}\n`)
                    }
                ]
            };
        }
        const rows = [];
        for(let r = 1; r <= sheet.rowCount; r++)rows.push(cells(r).map((cell)=>cell.text));
        return {
            road: 'exceljs CSV',
            files: [
                {
                    path: documentPath(input.output),
                    bytes: Buffer.from(writeCsv(rows))
                }
            ]
        };
    }
    if (from === '.csv' && to === '.xlsx') return createDocument({
        ...input,
        op: 'create',
        csv: bytes.toString('utf8')
    }, io);
    if (from === '.json' && to === '.xlsx') return createDocument({
        ...input,
        op: 'create',
        json: JSON.parse(bytes.toString('utf8'))
    }, io);
    const external = await externalConvert(input, bytes, io);
    if (external) return external;
    const source = await sourceBlocks(input.source, bytes, io);
    const result = await createDocument({
        ...input,
        op: 'create',
        markdown: undefined,
        blocks: source.blocks
    }, io);
    return {
        ...result,
        road: `${source.road} to ${result.road}`,
        detail: {
            warnings: source.warnings ?? [],
            layout: 'reflowed'
        }
    };
}
const words = (text)=>[
        ...new Intl.Segmenter('en', {
            granularity: 'word'
        }).segment(text)
    ].filter((s)=>s.isWordLike).length;
const metadataOf = (archive)=>{
    if (!archive.entries['docProps/core.xml']) return {};
    const core = archive.xmlPart('docProps/core.xml');
    return Object.fromEntries(Array.from(core.documentElement.childNodes).filter((node)=>node.nodeType === 1).map((node)=>[
            node.localName,
            node.textContent ?? ''
        ]));
};
function blockMap(blocks) {
    return {
        outline: blocks.flatMap((b)=>b.kind === 'heading' ? [
                {
                    level: b.level ?? 1,
                    title: plainInline(b.text)
                }
            ] : []),
        tables: blocks.flatMap((b)=>b.kind === 'table' ? [
                {
                    rows: b.rows.length,
                    columns: Math.max(0, ...b.rows.map((r)=>r.length))
                }
            ] : []),
        images: blocks.filter((b)=>b.kind === 'image').length,
        pageBreaks: blocks.filter((b)=>b.kind === 'pageBreak').length,
        wordCount: words(blocks.map((b)=>b.kind === 'heading' || b.kind === 'paragraph' || b.kind === 'footnote' ? plainInline(b.text) : b.kind === 'list' ? b.items.map(plainInline).join(' ') : b.kind === 'table' ? b.rows.flat().join(' ') : '').join('\n'))
    };
}
async function inspectDocument(input, io) {
    if (!input.source || input.output) throw new DocumentIssue('INSPECT_FILE');
    const bytes = await io.read(input.source);
    const format = extname(input.source).toLowerCase().slice(1);
    const base = {
        path: documentPath(input.source),
        format,
        bytes: bytes.byteLength,
        sha256: digest(bytes)
    };
    let structure, road = 'document structure';
    if (format === 'pdf') {
        const pdf = await parsePdfText(bytes);
        structure = {
            pages: pdf.pageCount,
            pageMap: pdf.pages.map((page)=>({
                    page: page.pageNumber,
                    hasTextLayer: page.hasTextLayer,
                    hasImages: page.hasImages,
                    wordCount: page.hasTextLayer && !page.text.trim() ? null : words(page.text)
                })),
            wordCount: pdf.pages.some((p)=>p.hasTextLayer && !p.text.trim()) ? null : words(pdf.pages.map((p)=>p.text).join('\n')),
            ...await pdfStructure(bytes),
            tables: null,
            metadata: pdf.metadata
        };
        road = pdfTextRoad;
    } else if (format === 'docx') {
        const archive = await openDocumentArchive(bytes);
        const doc = archive.xmlPart('word/document.xml');
        const paragraphs = elements(doc, WORD_NS, 'p');
        const styles = archive.entries['word/styles.xml'] ? archive.xmlPart('word/styles.xml') : null;
        const styleLevels = new Map();
        if (styles) for (const style of elements(styles, WORD_NS, 'style')){
            const level = elements(style, WORD_NS, 'outlineLvl')[0]?.getAttributeNS(WORD_NS, 'val');
            const id = style.getAttributeNS(WORD_NS, 'styleId');
            if (id && level !== undefined && level !== null && level !== '') styleLevels.set(id, Number(level) + 1);
        }
        structure = {
            pages: null,
            pageBreaks: elements(doc, WORD_NS, 'br').filter((node)=>node.getAttributeNS(WORD_NS, 'type') === 'page').length,
            outline: paragraphs.flatMap((p)=>{
                const style = elements(p, WORD_NS, 'pStyle')[0]?.getAttributeNS(WORD_NS, 'val') ?? '';
                const explicit = elements(p, WORD_NS, 'outlineLvl')[0]?.getAttributeNS(WORD_NS, 'val');
                const level = explicit ? Number(explicit) + 1 : styleLevels.get(style) ?? (/^Heading[1-6]$/i.test(style) ? Number(style.slice(-1)) : null);
                return level === null || level === undefined || level > 6 ? [] : [
                    {
                        level,
                        title: elements(p, WORD_NS, 't').map((t)=>t.textContent ?? '').join('')
                    }
                ];
            }),
            tables: elements(doc, WORD_NS, 'tbl').map((table)=>{
                const rows = elements(table, WORD_NS, 'tr');
                return {
                    rows: rows.length,
                    columns: Math.max(0, ...rows.map((r)=>elements(r, WORD_NS, 'tc').length))
                };
            }),
            images: elements(doc, DRAW_NS, 'blip').length,
            wordCount: words(paragraphs.map((p)=>elements(p, WORD_NS, 't').map((t)=>t.textContent ?? '').join('')).join('\n')),
            metadata: metadataOf(archive)
        };
    } else if (format === 'pptx') {
        const archive = await openDocumentArchive(bytes);
        const slides = archive.presentationSlides();
        const maps = slides.map((name, i)=>{
            const doc = archive.xmlPart(name);
            return {
                page: i + 1,
                title: elements(doc, SLIDE_NS, 'sp').filter((shape)=>elements(shape, SLIDE_NS, 'ph').some((ph)=>[
                            'title',
                            'ctrTitle'
                        ].includes(ph.getAttribute('type') ?? ''))).flatMap((shape)=>elements(shape, DRAW_NS, 't').map((t)=>t.textContent ?? '')).join(' ') || null,
                tables: elements(doc, DRAW_NS, 'tbl').map((table)=>({
                        rows: elements(table, DRAW_NS, 'tr').length,
                        columns: elements(table, DRAW_NS, 'gridCol').length
                    })),
                images: elements(doc, DRAW_NS, 'blip').length,
                wordCount: words(elements(doc, DRAW_NS, 'p').map((p)=>elements(p, DRAW_NS, 't').map((t)=>t.textContent ?? '').join('')).join('\n'))
            };
        });
        structure = {
            pages: slides.length,
            outline: maps.filter((p)=>p.title !== null).map((p)=>({
                    page: p.page,
                    title: p.title
                })),
            tables: maps.flatMap((p)=>p.tables.map((t)=>({
                        page: p.page,
                        ...t
                    }))),
            images: maps.reduce((n, p)=>n + p.images, 0),
            wordCount: maps.reduce((n, p)=>n + p.wordCount, 0),
            metadata: metadataOf(archive)
        };
    } else if (format === 'xlsx') {
        const book = await createWorkbook();
        await book.xlsx.load(bytes);
        let wordCount = 0;
        const tables = book.worksheets.map((sheet)=>{
            sheet.eachRow((row)=>row.eachCell((cell)=>{
                    wordCount += words(cell.text);
                }));
            return {
                name: sheet.name,
                rows: sheet.rowCount,
                columns: sheet.columnCount,
                tables: sheet.getTables().length
            };
        });
        structure = {
            pages: null,
            outline: [],
            tables,
            images: book.worksheets.reduce((count, sheet)=>count + sheet.getImages().length, 0),
            wordCount,
            metadata: {
                title: book.title,
                author: book.creator,
                subject: book.subject
            }
        };
    } else if (format === 'csv') {
        const table = parseCsv(bytes.toString('utf8'));
        structure = {
            pages: null,
            outline: [],
            tables: [
                {
                    rows: table.length,
                    columns: Math.max(0, ...table.map((r)=>r.length))
                }
            ],
            images: 0,
            wordCount: words(table.flat().join(' ')),
            metadata: {}
        };
    } else if ([
        'md',
        'markdown',
        'html',
        'htm'
    ].includes(format)) {
        const text = bytes.toString('utf8');
        structure = {
            pages: null,
            ...blockMap(markdownBlocks(format === 'html' || format === 'htm' ? await htmlMarkdown(text) : text)),
            metadata: {}
        };
    } else throw new DocumentIssue('INSPECT_FORMAT', ['format', String(format)]);
    return {
        files: [],
        road,
        docxPagination: format === 'docx',
        detail: {
            ...base,
            ...structure
        }
    };
}


try {
  const input = JSON.parse(receive().toString())
  if (input.rowsJson) input.json = input.rowsJson
  const run = { create:createDocument, convert:convertDocument, inspect:inspectDocument, merge:handlePdf, split:handlePdf }[input.op]
  const result = await run(input, io)
  for (const file of result.files) send({kind:'file', path:file.path}, Buffer.from(file.bytes))
  const warning = result.detail?.warnings?.[0]?.warning
  if (warning) result.detail.warnings.shift()
  send({kind:'result', road:result.road, detail:result.detail, warning, docxPagination:result.docxPagination})
} catch (error) {
  if (error instanceof DocumentIssue) send({kind:'error', issue:error.issue, slots:error.slots})
  else send({kind:'error', message:error instanceof Error ? error.message : String(error)})
  process.exitCode = 1
}

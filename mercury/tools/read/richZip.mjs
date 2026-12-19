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

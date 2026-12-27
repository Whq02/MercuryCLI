import { closeSync, fstatSync, openSync, readdirSync, readSync, writeSync } from 'node:fs';
const OPEN_FILES = { darwin: '/dev/fd', linux: '/proc/self/fd' }[process.platform];
const markOf = fd => {
    const at = fstatSync(fd, { bigint: true });
    return at.isFile() ? `${at.dev}:${at.ino}` : '';
};
function openMarks() {
    const marks = new Set();
    for (const name of OPEN_FILES ? readdirSync(OPEN_FILES) : []) {
        try {
            marks.add(markOf(Number(name)));
        } catch {}
    }
    return marks;
}
function openHeld(held, open) {
    const before = openMarks();
    const db = open();
    try {
        db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').all();
    } catch (error) {
        db.close();
        throw error;
    }
    const opened = [...openMarks()].filter(mark => mark && !before.has(mark));
    if (OPEN_FILES && (!opened.includes(held.marks[0]) || opened.some(mark => !held.marks.includes(mark)))) {
        db.close();
        throw new Error(held.elsewhere);
    }
    return db;
}
function copyHeld(held, from, to) {
    const source = openSync(from, 'r');
    try {
        if (process.platform !== 'win32' && !held.marks.includes(markOf(source))) throw new Error(held.elsewhere);
        const target = openSync(to, 'wx', 0o600);
        try {
            const piece = Buffer.alloc(1 << 20);
            for (let size = readSync(source, piece); size > 0; size = readSync(source, piece)) writeSync(target, piece, 0, size);
        } finally {
            closeSync(target);
        }
    } finally {
        closeSync(source);
    }
}

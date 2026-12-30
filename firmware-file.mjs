// Reads the head and the property list of a firmware file for the guitar (an MCUboot image). No browser API.
export function readFirmware(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), size = bytes.byteLength;
    if (size < 40 || v.getUint32(0, true) !== 0x96f3b83d) throw new Error('This is not a firmware file for the guitar.');
    const broken = () => new Error('This firmware file is incomplete. Get it again.');
    const end = v.getUint16(8, true) + v.getUint32(12, true), version = [v.getUint8(20), v.getUint8(21), v.getUint16(22, true)];
    // The list can stand behind a second, protected one, which says 0x6908 as well. Read all that follow.
    let board = null, at = end, lists = 0;
    while (at + 4 <= size) {
        const kind = v.getUint16(at, true), stop = at + v.getUint16(at + 2, true);
        if (kind !== 0x6907 && kind !== 0x6908) break;
        if (stop > size || stop < at + 4) throw broken();
        for (at += 4; at + 4 <= stop;) { const type = v.getUint16(at, true), length = v.getUint16(at + 2, true); if (at + 4 + length > stop) throw broken(); if (type === 0xa0 && length === 1) board = v.getUint8(at + 4); at += 4 + length; }
        at = stop; lists++;
    }
    if (!lists) throw broken();
    if (board === null) throw new Error('This firmware file does not say which board it is for.');
    return { version: version.join('.'), board, size };
}

/** Below 0: a is older than b. */
export function compareVersions(a, b) { const x = a.split('.').map(Number), y = b.split('.').map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; }

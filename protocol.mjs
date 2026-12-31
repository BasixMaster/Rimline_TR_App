export const SERVICE = '1d739660-1449-4a75-a5a4-df1716b1c110';
export const SETTINGS = '1d739660-1449-4a75-a5a4-df1716b1c111';
export const METER = '1d739660-1449-4a75-a5a4-df1716b1c112';
// Added with firmware 0.1. A guitar without them still works with the two above.
export const FEATURES = '1d739660-1449-4a75-a5a4-df1716b1c113';
export const LOOPER = '1d739660-1449-4a75-a5a4-df1716b1c114';
export const TUNER = '1d739660-1449-4a75-a5a4-df1716b1c115';
export const INFO = '1d739660-1449-4a75-a5a4-df1716b1c117';
export const LAYERS = '1d739660-1449-4a75-a5a4-df1716b1c118'; // since firmware 0.3
// Since firmware 0.4: Auto-EQ in the guitar, measuring its pickup, and loops sent by the app.
export const MATCH = '1d739660-1449-4a75-a5a4-df1716b1c11a';
export const LOAD = '1d739660-1449-4a75-a5a4-df1716b1c11c';
export const LOAD_DATA = '1d739660-1449-4a75-a5a4-df1716b1c11d';
export const MEASURE = '1d739660-1449-4a75-a5a4-df1716b1c11e';
// Since firmware 0.5: new firmware from the app.
export const UPDATE = '1d739660-1449-4a75-a5a4-df1716b1c122';
export const UPDATE_DATA = '1d739660-1449-4a75-a5a4-df1716b1c123';
export const LIBRARY = '1d739660-1449-4a75-a5a4-df1716b1c124';
export const FREQUENCIES = Object.freeze([100, 250, 630, 1600, 4000]);
export const SAMPLE_RATE = 48000;
export const EQ_Q = 1;
export const FRAME_BYTES = 20;
export const MODE_BYTES = Object.freeze({direct:0,eq:1,monitor:2});
export const MODE_LABELS = Object.freeze({direct:'Direct',eq:'Onboard EQ',monitor:'Monitor'});
const MODES = Object.keys(MODE_BYTES);
// Settings bytes 10-16. All zero means every one of these functions is off, as in frames written before they existed.
export const LOW_CUT = Object.freeze({min:20,max:200,step:5});
export const NOTCH = Object.freeze({base:40,steps:48,maxCode:192,q:16,minDepth:-24});
// A second, wider cut for the air resonance of the body. Frequency in Hz, 0 is off.
export const AIR = Object.freeze({min:70,max:120,q:8,minDepth:-18,startDepth:-9});
export const BODY = Object.freeze({min:-12,max:6});
const EXTRA = Object.freeze({lowCut:0,notch:0,notchDepth:0,invert:false,body:0,airNotch:0,airDepth:0});
export const notchHz = code => code ? NOTCH.base * 2 ** ((code - 1) / NOTCH.steps) : 0;
export const PRESETS = Object.freeze({
    flat: [0, 0, 0, 0, 0],
    body: [3, 1.5, -1, 0, 0],
    clear: [-1.5, -2.5, -1, 1.5, 1],
    stage: [-5, -2, 0, 1, 0]
});

function requireInteger(value, min, max) {
    if (!Number.isInteger(value) || value < min || value > max) throw new Error('Invalid EQ settings.');
    return value;
}

export function defaults() {
    return { mode: 'direct', trim: 0, bands: [...PRESETS.flat], ...EXTRA };
}

export function validate(settings) {
    if (!settings || !MODES.includes(settings.mode) || !Array.isArray(settings.bands) || settings.bands.length !== 5) {
        throw new Error('Invalid EQ settings.');
    }
    const trim = requireInteger(settings.trim * 2, -24, 0) / 2;
    if (typeof settings.trim !== 'number' || settings.bands.some(gain => typeof gain !== 'number')) throw new Error('Invalid EQ settings.');
    const extra = Object.fromEntries(Object.entries(EXTRA).map(([name,off]) => [name, settings[name] ?? off]));
    if (typeof extra.invert !== 'boolean' || [extra.lowCut,extra.notch,extra.notchDepth,extra.body,extra.airNotch,extra.airDepth].some(value => typeof value !== 'number')) throw new Error('Invalid EQ settings.');
    if (extra.lowCut) requireInteger(extra.lowCut / LOW_CUT.step, LOW_CUT.min / LOW_CUT.step, LOW_CUT.max / LOW_CUT.step);
    requireInteger(extra.notch, 0, NOTCH.maxCode);
    extra.notchDepth = extra.notch ? requireInteger(extra.notchDepth * 2, NOTCH.minDepth * 2, 0) / 2 : 0;
    if (extra.airNotch) requireInteger(extra.airNotch, AIR.min, AIR.max);
    extra.airDepth = extra.airNotch ? requireInteger(extra.airDepth * 2, AIR.minDepth * 2, 0) / 2 : 0;
    extra.body = requireInteger(extra.body * 2, BODY.min * 2, BODY.max * 2) / 2;
    return { mode: settings.mode, trim, bands: settings.bands.map(gain => requireInteger(gain * 2, -24, 24) / 2), ...extra };
}

export function sameSettings(a,b) {
    return a.mode === b.mode && a.trim === b.trim && a.bands.every((gain,i) => gain === b.bands[i])
        && Object.keys(EXTRA).every(name => (a[name] ?? EXTRA[name]) === (b[name] ?? EXTRA[name]));
}

export function encodeSettings(settings, transaction, isState = false) {
    const s = validate(settings);
    const buffer = new ArrayBuffer(FRAME_BYTES);
    const view = new DataView(buffer);
    view.setUint8(0, 1);
    view.setUint8(1, isState ? 0x11 : 0x10);
    view.setUint8(2, requireInteger(transaction, 0, 255));
    view.setUint8(3, MODE_BYTES[s.mode]);
    view.setInt8(4, s.trim * 2);
    s.bands.forEach((gain,i) => view.setInt8(5+i, gain * 2));
    view.setUint8(10, s.lowCut / LOW_CUT.step);
    view.setUint8(11, s.notch);
    view.setInt8(12, s.notchDepth * 2);
    view.setUint8(13, s.invert ? 1 : 0);
    view.setInt8(14, s.body * 2);
    // Only for a guitar whose info reports the air notch. Firmware 0.1 refuses these two bytes.
    view.setUint8(15, s.airNotch);
    view.setInt8(16, s.airDepth * 2);
    return new Uint8Array(buffer);
}

function frame(input, types) {
    const view = input instanceof DataView ? input : new DataView(input.buffer, input.byteOffset, input.byteLength);
    if (view.byteLength !== FRAME_BYTES || view.getUint8(0) !== 1 || !types.includes(view.getUint8(1))) {
        throw new Error('The device does not speak the EQ1 protocol.');
    }
    for (let i = view.getUint8(1) === 0x20 ? 12 : 17; i < FRAME_BYTES; i++) {
        if (view.getUint8(i)) throw new Error('Invalid reserved protocol byte.');
    }
    return view;
}

export function decodeSettings(input, isState = true) {
    const view = frame(input, [isState ? 0x11 : 0x10]);
    const mode = view.getUint8(3);
    const path = MODES.find(name=>MODE_BYTES[name]===mode);
    if (!path) throw new Error('Unknown audio path reported.');
    if (view.getUint8(13) & ~1) throw new Error('Unknown option reported.');
    if ((!view.getUint8(11) && view.getInt8(12)) || (!view.getUint8(15) && view.getInt8(16))) throw new Error('Invalid EQ settings.');
    const settings = validate({ mode: path, trim: view.getInt8(4) / 2,
        bands: FREQUENCIES.map((_,i) => view.getInt8(i+5) / 2),
        lowCut: view.getUint8(10) * LOW_CUT.step, notch: view.getUint8(11), notchDepth: view.getInt8(12) / 2,
        invert: view.getUint8(13) === 1, body: view.getInt8(14) / 2, airNotch: view.getUint8(15), airDepth: view.getInt8(16) / 2 });
    return { transaction: view.getUint8(2), settings };
}

export function decodeMeter(input) {
    const view = frame(input,[0x20]);
    const percent = view.getUint8(2);
    if (percent > 100 && percent !== 255) throw new Error('Invalid battery level.');
    const flags = view.getUint8(3);
    if (flags & ~7) throw new Error('Invalid meter flags.');
    const values = Array.from({length:6},(_,i)=>view.getInt8(6+i));
    if (values.some(value => value > 0)) throw new Error('Invalid digital meter value.');
    return { battery: percent === 255 ? null : percent, millivolts: view.getUint16(4,true) || null,
        charging: Boolean(flags&1), valid: Boolean(flags&2), clip: Boolean(flags&4), peak: values[0], bands: values.slice(1) };
}

function newFrame(type, transaction) {
    const view = new DataView(new ArrayBuffer(FRAME_BYTES));
    view.setUint8(0, 1); view.setUint8(1, type); view.setUint8(2, requireInteger(transaction, 0, 255));
    return view;
}

function openFrame(input, type, used) {
    const view = input instanceof DataView ? input : new DataView(input.buffer, input.byteOffset, input.byteLength);
    if (view.byteLength !== FRAME_BYTES || view.getUint8(0) !== 1 || view.getUint8(1) !== type) throw new Error('The guitar sent an unknown message.');
    for (let i = used; i < FRAME_BYTES; i++) if (view.getUint8(i)) throw new Error('Invalid reserved protocol byte.');
    return view;
}

export const LOOPER_STATES = Object.freeze(['stop', 'record', 'play', 'overdub', 'clear']);
const LOOPER_COMMANDS = [...LOOPER_STATES, 'undo']; // undo: since firmware 0.3
export const featureDefaults = () => ({ mic: false, tuner: false, mute: true, stream: false, mix: null, source: 0, reference: 440 });

/** mix is the body microphone's level in the EQ sound in dB, or null when it is not mixed in. */
export function encodeFeatures(f, transaction, isState = false) {
    if (!f.mic && (f.mix !== null || f.source > 1)) throw new Error('Switch the body microphone on first.');
    const view = newFrame(isState ? 0x13 : 0x12, transaction);
    view.setUint8(3, (f.mic ? 1 : 0) | (f.tuner ? 2 : 0) | (f.mute ? 4 : 0) | (f.stream ? 8 : 0));
    view.setInt8(4, f.mix === null ? -128 : requireInteger(f.mix * 2, -96, 0));
    view.setUint8(5, requireInteger(f.source, 0, 3));
    view.setInt8(7, requireInteger(f.reference - 440, -20, 20));
    return new Uint8Array(view.buffer);
}

export function decodeFeatures(input, isState = true) {
    const view = openFrame(input, isState ? 0x13 : 0x12, 8), flags = view.getUint8(3), mix = view.getInt8(4), source = view.getUint8(5), reference = view.getInt8(7);
    if (flags & ~15 || (mix !== -128 && (mix < -96 || mix > 0)) || source > 3 || view.getUint8(6) || Math.abs(reference) > 20) throw new Error('Invalid guitar settings.');
    return { transaction: view.getUint8(2), features: { mic: Boolean(flags & 1), tuner: Boolean(flags & 2), mute: Boolean(flags & 4), stream: Boolean(flags & 8), mix: mix === -128 ? null : mix / 2, source, reference: 440 + reference } };
}

export function encodeLooper({ state, level = 0 }, transaction) {
    const view = newFrame(0x14, transaction);
    view.setUint8(3, requireInteger(LOOPER_COMMANDS.indexOf(state), 0, 5)); view.setInt8(4, requireInteger(level * 2, -96, 0));
    return new Uint8Array(view.buffer);
}

export function decodeLooper(input) {
    const view = openFrame(input, 0x15, 11), state = LOOPER_STATES[view.getUint8(3)], level = view.getInt8(4) / 2;
    if (!state || level > 0 || level < -48) throw new Error('Invalid looper state.');
    return { transaction: view.getUint8(2), looper: { state, level, length: view.getUint16(5, true) / 100, position: view.getUint16(7, true) / 100, capacity: view.getUint16(9, true) / 100 } };
}

const LAYER_COMMANDS = ['report', 'change', 'delete'], LOOP_END = 0xffff;
/** One layer of the loop in the guitar. level in dB or null for silent, from and to in seconds (to null: end of the loop), shift in ms. */
export function encodeLayer({ number, command = 'change', mute = false, solo = false, level = 0, from = 0, to = null, shift = 0 }, transaction) {
    const view = newFrame(0x16, transaction), operation = requireInteger(LAYER_COMMANDS.indexOf(command), 0, 2);
    view.setUint8(3, requireInteger(number, operation ? 1 : 0, 8)); view.setUint8(4, operation);
    if (command === 'change') {
        const start = requireInteger(Math.round(from * 100), 0, LOOP_END - 1), end = to === null ? LOOP_END : requireInteger(Math.round(to * 100), start + 1, LOOP_END - 1);
        view.setUint8(5, (mute ? 1 : 0) | (solo ? 2 : 0)); view.setInt8(6, level === null ? -128 : requireInteger(level * 2, -80, 12));
        view.setUint16(7, start, true); view.setUint16(9, end, true); view.setInt16(11, requireInteger(shift, -500, 500), true);
    }
    return new Uint8Array(view.buffer);
}

/** The guitar reports a summary, the settings of one layer, or the drawing of one layer. */
export function decodeLayers(input) {
    const type = input instanceof DataView ? input.getUint8(1) : input[1], halves = (view, at, n) => Array.from({ length: n }, (_, i) => view.getUint8(at + (i >> 1)) >> (i & 1 ? 4 : 0) & 15);
    if (type === 0x18) {
        const view = openFrame(input, 0x18, 20), number = view.getUint8(3);
        if (number < 1 || number > 8) throw new Error('Invalid loop layer.');
        return { transaction: view.getUint8(2), wave: { number, levels: halves(view, 4, 32) } };
    }
    const view = openFrame(input, 0x17, 17), transaction = view.getUint8(2), number = view.getUint8(3);
    if (!number) {
        const mask = view.getUint8(5), order = halves(view, 9, 8).filter(Boolean);
        if (new Set(order).size !== order.length || order.reduce((sum, n) => sum | 1 << (n - 1), 0) !== mask) throw new Error('Invalid list of loop layers.');
        return { transaction, summary: { recording: view.getUint8(4), order, free: view.getUint16(6, true) / 100, max: view.getUint8(8) } };
    }
    const flags = view.getUint8(5), level = view.getInt8(6), to = view.getUint16(9, true), shift = view.getInt16(11, true);
    if (number > 8 || flags & ~3 || (level !== -128 && (level < -80 || level > 12)) || Math.abs(shift) > 500) throw new Error('Invalid loop layer.');
    return { transaction, layer: { number, recording: view.getUint8(4) === 1, mute: Boolean(flags & 1), solo: Boolean(flags & 2), level: level === -128 ? null : level / 2,
        from: view.getUint16(7, true) / 100, to: to === LOOP_END ? null : to / 100, shift, begin: view.getUint16(13, true) / 100, length: view.getUint16(15, true) / 100 } };
}

const MATCH_COMMANDS = ['report', 'change', 'delete'];
/** Switches the match profile and sets its amount, asks for it, or deletes it. */
export function encodeMatch({ command = 'change', on = true, amount = 100 }, transaction) {
    const view = newFrame(0x1a, transaction), operation = requireInteger(MATCH_COMMANDS.indexOf(command), 0, 2);
    view.setUint8(4, operation);
    if (operation === 1) { view.setUint8(5, on ? 1 : 0); view.setUint8(6, requireInteger(amount, 0, 100)); }
    return new Uint8Array(view.buffer);
}

/** Half of a match profile. codes: eight [frequency, Q, gain], level in dB, number: any mark that tells profiles apart. */
export function encodeSections(part, { codes, level, number }, transaction) {
    const view = newFrame(0x1a, transaction), first = requireInteger(part, 1, 2) * 4 - 4;
    view.setUint8(3, part);
    codes.slice(first, first + 4).forEach(([f, q, gain], i) => { view.setUint8(4 + 3 * i, requireInteger(f, 1, 192)); view.setUint8(5 + 3 * i, requireInteger(q, 0, 58)); view.setInt8(6 + 3 * i, requireInteger(gain, -36, 36)); });
    view.setInt8(16, requireInteger(level * 2, -60, 20)); view.setUint8(17, requireInteger(number, 0, 255));
    return new Uint8Array(view.buffer);
}

export function decodeMatch(input) {
    const part = input instanceof DataView ? input.getUint8(3) : input[3], view = openFrame(input, 0x1b, part ? 18 : 9), transaction = view.getUint8(2);
    if (part > 2) throw new Error('Invalid match profile.');
    if (!part) {
        const present = view.getUint8(4), flags = view.getUint8(5), amount = view.getUint8(6);
        if (present > 1 || flags & ~3 || amount > 100) throw new Error('Invalid match profile.');
        return { transaction, control: { present: present === 1, on: Boolean(flags & 1), stored: Boolean(flags & 2), amount, number: view.getUint8(7), level: view.getInt8(8) / 2 } };
    }
    const codes = [0, 1, 2, 3].map(i => [view.getUint8(4 + 3 * i), view.getUint8(5 + 3 * i), view.getInt8(6 + 3 * i)]);
    if (codes.some(([f, q, gain]) => f > 192 || q > 58 || Math.abs(gain) > 36)) throw new Error('Invalid match profile.');
    return { transaction, part, sections: { codes, level: view.getInt8(16) / 2, number: view.getUint8(17) } };
}

const MEASURE_COMMANDS = ['report', 'start', 'stop', 'cancel'];
export function encodeMeasure(command, transaction) {
    const view = newFrame(0x1e, transaction);
    view.setUint8(3, requireInteger(MEASURE_COMMANDS.indexOf(command), 0, 3));
    return new Uint8Array(view.buffer);
}

/** The guitar reports how far it is, or 16 of the 48 band levels in dB. */
export function decodeMeasure(input) {
    const part = input instanceof DataView ? input.getUint8(3) : input[3], view = openFrame(input, 0x1f, part ? 20 : 9), transaction = view.getUint8(2);
    if (part > 3) throw new Error('Invalid measurement.');
    if (part) return { transaction, part, levels: Array.from({ length: 16 }, (_, i) => 30 - view.getUint8(4 + i) / 2) };
    const state = ['nothing', 'measuring', 'ready'][view.getUint8(4)], loudest = view.getUint8(7), over = view.getUint8(8);
    if (!state || over > 1) throw new Error('Invalid measurement.');
    return { transaction, status: { state, seconds: view.getUint16(5, true) / 10, loudest: loudest === 255 ? null : -loudest / 2, over: over === 1 } };
}

/** Steps of sending a loop: report, begin {layers, replace, blocks, total}, layer {settings as in encodeLayer, start, count}, finish {crc}, cancel. */
export function encodeLoad({ command, ...m }, transaction) {
    const view = newFrame(0x1c, transaction), operation = requireInteger(['report', 'begin', 'layer', 'finish', 'cancel'].indexOf(command), 0, 4);
    view.setUint8(3, operation);
    if (command === 'begin') {
        view.setUint8(4, requireInteger(m.layers, 1, 8)); view.setUint8(5, m.replace ? 1 : 0);
        view.setUint16(6, requireInteger(m.blocks, 1, LOOP_END - 1), true); view.setUint16(8, requireInteger(m.total, 1, LOOP_END), true);
    } else if (command === 'layer') {
        const settings = encodeLayer({ ...m, command: 'change' }, transaction);
        view.setUint8(4, m.number); for (let i = 5; i < 13; i++) view.setUint8(i, settings[i]);
        view.setUint16(13, requireInteger(m.start, 0, LOOP_END), true); view.setUint16(15, requireInteger(m.count, 1, LOOP_END), true);
    } else if (command === 'finish') view.setUint32(4, m.crc, true);
    return new Uint8Array(view.buffer);
}

export function decodeLoad(input) {
    const view = openFrame(input, 0x1d, 12), state = ['nothing', 'layers', 'data', 'complete'][view.getUint8(3)];
    if (!state) throw new Error('Invalid transfer state.');
    return { transaction: view.getUint8(2), load: { state, error: view.getUint8(4), layers: view.getUint8(5), next: view.getUint16(6, true), total: view.getUint16(8, true), free: view.getUint16(10, true) } };
}

/** 10 ms of sound for the guitar's looper. */
export function encodeSound(number, { value, index, code }) {
    const view = new DataView(new ArrayBuffer(128));
    view.setUint8(0, 1); view.setUint8(1, 0x41); view.setUint16(2, requireInteger(number, 0, LOOP_END), true); view.setInt16(4, value, true); view.setUint8(6, index);
    const bytes = new Uint8Array(view.buffer); bytes.set(code, 8);
    return bytes;
}

/** Steps of a firmware update: report, begin {size, crc}, check, install, cancel, keep. */
export function encodeUpdate({ command, size, crc }, transaction) {
    const view = newFrame(0x22, transaction);
    view.setUint8(3, requireInteger(['report', 'begin', 'check', 'install', 'cancel', 'keep'].indexOf(command), 0, 5));
    if (command === 'begin') { view.setUint32(4, size, true); view.setUint32(8, crc, true); }
    return new Uint8Array(view.buffer);
}

export function decodeUpdate(input) {
    const view = openFrame(input, 0x23, 13), state = ['nothing', 'data', 'complete', 'checked', 'trial'][view.getUint8(3)];
    if (!state || view.getUint8(5)) throw new Error('Invalid update state.');
    return { transaction: view.getUint8(2), update: { state, error: view.getUint8(4), next: view.getUint16(6, true), total: view.getUint16(8, true), version: [10, 11, 12].map(i => view.getUint8(i)).join('.') } };
}

/** 128 bytes of a firmware file. The last block is filled up with 0xFF. */
export function encodeFirmware(number, file) {
    const bytes = new Uint8Array(132).fill(255), view = new DataView(bytes.buffer);
    view.setUint8(0, 1); view.setUint8(1, 0x42); view.setUint16(2, requireInteger(number, 0, LOOP_END), true); bytes.set(file.subarray(number * 128, number * 128 + 128), 4);
    return bytes;
}

/** Loops that the guitar keeps when it is switched off: report, save, open, delete. number: 1 to 16. */
export function encodeLibrary({ command, number = 0 }, transaction) {
    const view = newFrame(0x24, transaction), operation = requireInteger(['report', 'save', 'open', 'delete'].indexOf(command), 0, 3);
    view.setUint8(3, operation); view.setUint8(4, requireInteger(number, operation ? 1 : 0, operation ? 16 : 0));
    return new Uint8Array(view.buffer);
}

/** Part 0 is the status, 1 and 2 have length and number of layers of eight loops each, 3 to 6 the ids of four loops each. */
export function decodeLibrary(input) {
    const view = openFrame(input, 0x25, 20), part = view.getUint8(3), transaction = view.getUint8(2);
    if (part > 6) throw new Error('Invalid list of saved loops.');
    if (part > 2) return { transaction, part, loops: [0, 1, 2, 3].map(i => ({ number: part * 4 - 11 + i, id: view.getUint32(4 + 4 * i, true) })) };
    if (part) return { transaction, part, loops: Array.from({ length: 8 }, (_, i) => { const v = view.getUint16(4 + 2 * i, true); return { number: part * 8 - 7 + i, length: (v & 8191) / 100, layers: v & 8191 ? (v >> 13) + 1 : 0 }; }) };
    const used = view.getUint16(6, true), current = view.getUint8(8);
    if (view.getUint8(4) > 1 || current > 16) throw new Error('Invalid list of saved loops.');
    return { transaction, part, status: { busy: view.getUint8(4) === 1, error: view.getUint8(5), used: Array.from({ length: 16 }, (_, i) => i + 1).filter(n => used >> (n - 1) & 1), current, places: view.getUint8(9), longest: view.getUint16(10, true) / 100, free: view.getUint32(12, true) / 100 } };
}

export function decodeTuner(input) {
    const view = openFrame(input, 0x21, 12);
    return view.getUint8(2) ? { midi: view.getUint8(3), cents: view.getInt16(4, true) / 10, hz: view.getUint32(6, true) / 1000, clarity: view.getUint8(10), level: view.getInt8(11) } : null;
}

export function decodeInfo(input) {
    const view = openFrame(input, 0x30, 10), bits = view.getUint16(6, true);
    return { version: [2, 3, 4].map(i => view.getUint8(i)).join('.'), board: view.getUint8(5), mic: Boolean(bits & 1), tuner: Boolean(bits & 2), looper: Boolean(bits & 4), stream: Boolean(bits & 8), usbAudio: Boolean(bits & 16), airNotch: Boolean(bits & 32), layers: Boolean(bits & 64), match: Boolean(bits & 128), measure: Boolean(bits & 256), loopLoad: Boolean(bits & 512), update: Boolean(bits & 1024), library: Boolean(bits & 2048), loopSeconds: view.getUint16(8, true) / 100 };
}

export function toHex(bytes) {
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function fromHex(text) {
    if (!/^[0-9a-fA-F]{40}$/.test(text)) throw new Error('Invalid USB protocol frame.');
    return Uint8Array.from(text.match(/../g), pair => Number.parseInt(pair,16));
}

// RBJ peaking biquad evaluated on the unit circle for plotting the cascade.
export function responseDb(frequency, settings) {
    const w = 2 * Math.PI * frequency / SAMPLE_RATE;
    function dot(c) {
        return Math.hypot(c[0] + c[1]*Math.cos(w) + c[2]*Math.cos(2*w), c[1]*Math.sin(w) + c[2]*Math.sin(2*w));
    }
    function peaking(center, gain, q) {
        const w0 = 2 * Math.PI * center / SAMPLE_RATE;
        const alpha = Math.sin(w0) / (2 * q);
        const A = 10 ** (gain / 40);
        const mid = -2 * Math.cos(w0);
        return 20*Math.log10(dot([1+alpha*A,mid,1-alpha*A]) / dot([1+alpha/A,mid,1-alpha/A]));
    }
    let db = FREQUENCIES.reduce((sum, center, i) => sum + peaking(center, settings.bands[i], EQ_Q), settings.trim);
    if (settings.notch) db += peaking(notchHz(settings.notch), settings.notchDepth, NOTCH.q);
    if (settings.airNotch) db += peaking(settings.airNotch, settings.airDepth, AIR.q);
    if (settings.lowCut) { // second-order Butterworth high-pass
        const w0 = 2 * Math.PI * settings.lowCut / SAMPLE_RATE, c = Math.cos(w0), alpha = Math.sin(w0) / Math.SQRT2;
        db += 20*Math.log10(dot([(1+c)/2,-(1+c),(1+c)/2]) / dot([1+alpha,-2*c,1-alpha]));
    }
    return db;
}

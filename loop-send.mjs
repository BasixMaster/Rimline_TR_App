// Turns loops of the app into the format of the looper in the guitar: 24 kHz, IMA ADPCM with 4 bits, blocks of 10 ms. No browser API.
export const LOOP_RATE = 24000, BLOCK = 240;
const STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282,
    1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767], CHANGE = [-1, -1, -1, -1, 2, 4, 6, 8];

export function decodeStep(state, code) {
    const step = STEPS[state.index], diff = (step >> 3) + (code & 4 ? step : 0) + (code & 2 ? step >> 1 : 0) + (code & 1 ? step >> 2 : 0);
    state.value = Math.max(-32768, Math.min(32767, state.value + (code & 8 ? -diff : diff)));
    state.index = Math.max(0, Math.min(88, state.index + CHANGE[code & 7]));
    return state.value;
}
function encodeStep(state, x) {
    let diff = x - state.value, code = 0; const step = STEPS[state.index];
    if (diff < 0) { code = 8; diff = -diff; }
    if (diff >= step) { code |= 4; diff -= step; }
    if (diff >= step >> 1) { code |= 2; diff -= step >> 1; }
    if (diff >= step >> 2) code |= 1;
    decodeStep(state, code);
    return code;
}

/** Blocks {value, index, code} of a loop. Each one can be decoded alone. The coder first runs over the end, because that is what plays before the beginning. */
export function encodeBlocks(audio) {
    const state = { value: 0, index: 0 }, to16 = v => Math.max(-32768, Math.min(32767, Math.round(v * 32767))), blocks = [];
    for (let i = Math.max(0, audio.length - BLOCK); i < audio.length; i++) encodeStep(state, to16(audio[i]));
    for (let at = 0; at + BLOCK <= audio.length; at += BLOCK) {
        const block = { value: state.value, index: state.index, code: new Uint8Array(BLOCK / 2) };
        for (let i = 0; i < BLOCK; i++) block.code[i >> 1] |= encodeStep(state, to16(audio[at + i])) << (i & 1 ? 4 : 0);
        blocks.push(block);
    }
    return blocks;
}

/** Number of 10 ms blocks closest to a loop length in samples. */
export const loopBlocks = (length, rate) => Math.max(1, Math.round(length / rate * 100));

/** A closed loop at 24 kHz, stretched by less than 5 ms so that it fills whole blocks and still closes without a gap. */
export function resampleLoop(audio, blocks) {
    const n = audio.length, m = blocks * BLOCK, ratio = n / m, cut = 0.46 * Math.min(1, m / n) * 2, half = Math.ceil(12 / cut), PHASES = 256, table = new Float32Array((PHASES + 1) * 2 * half), out = new Float32Array(m);
    for (let p = 0; p <= PHASES; p++) {
        let sum = 0;
        for (let k = 0; k < 2 * half; k++) { const t = k - half + 1 - p / PHASES, x = Math.PI * cut * t, w = Math.abs(t) >= half ? 0 : 0.42 + 0.5 * Math.cos(Math.PI * t / half) + 0.08 * Math.cos(2 * Math.PI * t / half); sum += table[p * 2 * half + k] = (x ? Math.sin(x) / x : 1) * w; }
        for (let k = 0; k < 2 * half; k++) table[p * 2 * half + k] /= sum;
    }
    for (let i = 0; i < m; i++) {
        const place = i * ratio, base = Math.floor(place), phase = (place - base) * PHASES, p = Math.floor(phase), mix = phase - p, one = p * 2 * half, two = one + 2 * half;
        let q = base - half + 1, sum = 0; q = ((q % n) + n) % n;
        for (let k = 0; k < 2 * half; k++) { sum += audio[q] * (table[one + k] + mix * (table[two + k] - table[one + k])); if (++q === n) q = 0; }
        out[i] = sum;
    }
    return out;
}

/** Where a layer has sound, as first block and number of blocks. It may run across the end of the loop. Null for silence. */
export function usedPart(audio, blocks, quiet = 0.001) {
    const loud = Array.from({ length: blocks }, (_, b) => { for (let i = b * BLOCK; i < (b + 1) * BLOCK; i++) if (Math.abs(audio[i]) > quiet) return true; return false; });
    if (!loud.includes(true)) return null;
    let best = { at: 0, size: 0 };
    for (let b = 0; b < blocks; b++) if (loud[(b + blocks - 1) % blocks] && !loud[b]) { let size = 0; while (!loud[(b + size) % blocks]) size++; if (size > best.size) best = { at: b, size }; }
    return best.size < 3 ? { start: 0, count: blocks } : { start: (best.at + best.size - 1) % blocks, count: blocks - best.size + 2 }; // one silent block on each side
}

/**
 * Prepares a loop. layers: [{audio, level (dB or null), mute, solo, from, to (seconds or null), shift (ms)}] with equal lengths, or one finished mix.
 * All get the same gain. The guitar plays the stored sound 6 dB louder, so the loudest place of all layers together comes out 6 dB below full level.
 * cut: leaves out what the trim hides, which saves memory but cannot be taken back in the guitar.
 */
export function prepareLoop(layers, rate, { cut = false } = {}) {
    const length = layers[0].audio.length, blocks = loopBlocks(length, rate), stretch = blocks / 100 / (length / rate), parts = layers.map(l => ({ ...l, audio: resampleLoop(l.audio, blocks) }));
    const out = [], place = v => Math.max(0, Math.min(blocks, Math.round(v * stretch * 100))) / 100, solo = layers.some(l => l.solo), sum = new Float32Array(blocks * BLOCK);
    let top = 0, together = 0;
    for (const { audio, mute, solo: only, level = 0, from, to } of parts) {
        if (cut) for (let i = 0; i < audio.length; i++) if (i < Math.round(place(from || 0) * LOOP_RATE) || i >= Math.round(place(to ?? length / rate) * LOOP_RATE)) audio[i] = 0;
        const volume = level === null || (solo ? !only : mute) ? 0 : 10 ** (level / 20);
        for (let i = 0; i < audio.length; i++) { top = Math.max(top, Math.abs(audio[i])); sum[i] += audio[i] * volume; }
    }
    for (const v of sum) together = Math.max(together, Math.abs(v));
    if (top < 1e-4) throw new Error('The loop is silent.');
    const gain = Math.min(100, 0.9 / top, 0.25 / Math.max(together, 1e-4));
    for (const { audio, ...settings } of parts) {
        const loud = audio.map(v => v * gain), used = usedPart(loud, blocks);
        if (!used) continue;
        const all = encodeBlocks(loud), to = settings.to === null || settings.to === undefined || place(settings.to) >= blocks / 100 ? null : place(settings.to), from = Math.min(place(settings.from || 0), (to ?? blocks / 100) - 0.01);
        out.push({ mute: false, solo: false, level: 0, shift: 0, ...settings, from, to, ...used, blocks: Array.from({ length: used.count }, (_, k) => all[(used.start + k) % blocks]) });
    }
    return { blocks, layers: out, total: out.reduce((n, l) => n + l.count, 0), gain };
}

let table = null;
/** CRC-32 as in ZIP and PNG. */
export function crc32(bytes, before = 0) {
    table ??= Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
    let c = ~before >>> 0;
    for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8);
    return ~c >>> 0;
}

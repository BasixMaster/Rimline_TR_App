// Percussion in recordings: finds strokes, sorts them by what the player has taught, raises or lowers them.
// Port of the reference model in dsp/tseq.py. Both filters of the band split are second-order Butterworth.
import { fft, filter, lowCut, lowPass } from './dsp.mjs';

export const STROKES = Object.freeze(['note', 'thump', 'slap', 'scratch']);
export const RATE = 48000;
const SHAPE = [null, [[1, 0.7, 0.3], 0.16], [[0.6, 1, 1], 0.09], [[0, 0.7, 1], 0.07]]; // share of the slider per band, hold time in s
const EDGES = [40, 180, 400, 900, 2000, 4500, 12000];

/** Linear resampling is enough here: recognition ends at 12 kHz and the recording itself is not resampled. */
export function toRate(samples, from) {
    if (from === RATE) return samples;
    const out = new Float32Array(Math.floor((samples.length - 1) * RATE / from));
    for (let i = 0; i < out.length; i++) { const at = i * from / RATE, k = Math.floor(at); out[i] = samples[k] + (samples[k + 1] - samples[k]) * (at - k); }
    return out;
}

/** Sample numbers where a stroke or note begins: a fast envelope jumps over a slow one. */
export function onsets(x, { ratio = 2.2, dead = 70, floor = 2e-3 } = {}) {
    const w = Math.tan(Math.PI * 60 / RATE), b = 1 / (1 + w), a = (w - 1) / (w + 1), found = [];
    let before = 0, high = 0, slow = floor, last = -1e9;
    for (let block = 0; (block + 1) * 48 <= x.length; block++) {
        let top = 0;
        for (let i = block * 48; i < (block + 1) * 48; i++) {
            const previous = i ? x[i - 1] : x[0];
            high = b * (x[i] - before) - a * high; before = x[i];
            top = Math.max(top, Math.abs(high) + 4 * Math.abs(x[i] - previous));
        }
        if (top > ratio * slow + floor && block - last > dead) { found.push(block * 48); last = block; }
        slow += (top - slow) * (top > slow ? 0.12 : 0.02);
    }
    return found;
}

function bandEnergy(s) {
    const re = new Float64Array(1024), im = new Float64Array(1024), n = Math.min(s.length, 1024), out = new Array(6).fill(0);
    for (let i = 0; i < n; i++) re[i] = s[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / Math.max(1, s.length - 1)));
    fft(re, im);
    for (let k = 0; k <= 512; k++) {
        const band = EDGES.findLastIndex(edge => k * RATE / 1024 >= edge);
        if (band >= 0 && band < 6) out[band] += (re[k] ** 2 + im[k] ** 2) / Math.max(1, s.length);
    }
    return out;
}

/** Eight numbers from the first milliseconds after an onset. What was ringing before is subtracted. */
export function features(x, on, window = 0.02) {
    const n = Math.round(window * RATE), a = new Float32Array(n), before = x.slice(Math.max(0, on - 1024), on);
    a.set(x.slice(on, on + n));
    const ringing = before.length > 200 ? bandEnergy(before) : new Array(6).fill(0);
    const bands = bandEnergy(a).map((v, i) => Math.max(v - ringing[i], v * 0.02) + 1e-12), sum = bands.reduce((p, q) => p + q, 0), half = n >> 1;
    const power = part => part.reduce((s, v) => s + v * v, 0) / part.length + 1e-12;
    let crossings = 0;
    for (let i = 1; i < n; i++) if ((a[i] < 0) !== (a[i - 1] < 0)) crossings++;
    return [...bands.map(v => 10 * Math.log10(v / sum)), 10 * Math.log10(power(a.subarray(half)) / power(a.subarray(0, half))), 20 * Math.log10(crossings / (n - 1) + 1e-3)];
}

function invert(matrix) {
    const n = matrix.length, m = matrix.map((row, i) => [...row, ...row.map((_, j) => i === j ? 1 : 0)]);
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
        [m[c], m[p]] = [m[p], m[c]];
        const k = m[c][c];
        for (let j = 0; j < 2 * n; j++) m[c][j] /= k;
        for (let r = 0; r < n; r++) if (r !== c) { const q = m[r][c]; for (let j = 0; j < 2 * n; j++) m[r][j] -= q * m[c][j]; }
    }
    return m.map(row => row.slice(n));
}

/** Linear classifier from the player's own examples: one list of feature vectors per kind of stroke. */
export function teach(examples) {
    if (examples.some(list => list.length < 5)) throw new Error('Play at least five of each stroke.');
    const size = 8, total = examples.reduce((n, list) => n + list.length, 0);
    const mean = examples.map(list => Array.from({ length: size }, (_, j) => list.reduce((s, f) => s + f[j], 0) / list.length));
    const spread = Array.from({ length: size }, () => new Array(size).fill(0));
    examples.forEach((list, c) => list.forEach(f => { for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) spread[i][j] += (f[i] - mean[c][i]) * (f[j] - mean[c][j]) / total; }));
    const ridge = 0.1 * spread.reduce((s, row, i) => s + row[i], 0) / size + 1e-9;
    spread.forEach((row, i) => { row[i] += ridge; });
    const inverse = invert(spread), weights = mean.map(m => inverse.map(row => row.reduce((s, v, j) => s + v * m[j], 0)));
    return { weights, offsets: weights.map((w, c) => -0.5 * w.reduce((s, v, j) => s + v * mean[c][j], 0)) };
}

/** The extra point for a note means: rather call it a note when in doubt. */
export function classify(taught, f) {
    const score = taught.weights.map((w, c) => taught.offsets[c] + (c ? 0 : 1) + w.reduce((s, v, j) => s + v * f[j], 0));
    return score.indexOf(Math.max(...score));
}

/** All strokes of a recording as { at: seconds, kind: 0..3 }. */
export function findStrokes(samples, rate, taught) {
    const x = toRate(samples, rate);
    return onsets(x).map(on => ({ at: on / RATE, kind: classify(taught, features(x, on)) }));
}

/** Changes the recognised strokes by the given dB for thump, slap and scratch. A note stays as it is. */
export function percussion(samples, rate, events, gains, ahead = 0.004) {
    const low = filter(samples, lowPass(180, rate)), high = filter(samples, lowCut(2000, rate));
    const bands = [low, samples.map((v, i) => v - low[i] - high[i]), high], out = new Float32Array(samples.length);
    const fast = Math.exp(-1 / (0.002 * rate)), slow = Math.exp(-1 / (0.03 * rate));
    bands.forEach((band, b) => {
        const wanted = new Float32Array(samples.length);
        for (const { at, kind } of events) if (kind) {
            // In a recording the gain can move shortly before the stroke, so its first knock is caught as well.
            const [shape, hold] = SHAPE[kind], from = Math.max(0, Math.round((at - ahead) * rate));
            wanted.fill(shape[b] * (gains[kind] || 0), from, Math.min(samples.length, Math.round((at + hold) * rate)));
        }
        let level = 0;
        for (let i = 0; i < samples.length; i++) {
            level = wanted[i] + (level - wanted[i]) * (Math.abs(wanted[i]) > Math.abs(level) ? fast : slow);
            out[i] += band[i] * 10 ** (level / 20);
        }
    });
    return out;
}

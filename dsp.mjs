// Pure signal functions used by the tuner, recorder and auto-equalizer. No browser API in this file.
import { FREQUENCIES, EQ_Q, NOTCH, AIR, notchHz } from './protocol.mjs';

export const db = power => 10 * Math.log10(Math.max(power, 1e-20));
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const noteName = midi => `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
export const midiHz = (midi, a4 = 440) => a4 * 2 ** ((midi - 69) / 12);
export const hzToMidi = (hz, a4 = 440) => 69 + 12 * Math.log2(hz / a4);

// Low string first, as MIDI note numbers.
export const TUNINGS = Object.freeze({
    standard: { label: 'Standard · E A D G B E', notes: [40, 45, 50, 55, 59, 64] },
    dropD: { label: 'Drop D · D A D G B E', notes: [38, 45, 50, 55, 59, 64] },
    halfDown: { label: 'Half step down · E♭', notes: [39, 44, 49, 54, 58, 63] },
    dadgad: { label: 'DADGAD', notes: [38, 45, 50, 55, 57, 62] },
    openG: { label: 'Open G · D G D G B D', notes: [38, 43, 50, 55, 59, 62] },
    chromatic: { label: 'Chromatic · any note', notes: null }
});

/** Nearest string (or nearest semitone when notes is null) and the error in cents. */
export function nearestNote(hz, notes, a4 = 440) {
    const exact = hzToMidi(hz, a4);
    const midi = notes ? notes.reduce((best, n) => Math.abs(n - exact) < Math.abs(best - exact) ? n : best) : Math.round(exact);
    return { midi, cents: (exact - midi) * 100 };
}

/** YIN pitch detection. Returns null when the sound is too quiet or has no clear pitch. */
export function detectPitch(samples, sampleRate, { min = 55, max = 1100, threshold = 0.15, gateDb = -65 } = {}) {
    // Halving the rate is enough for guitar fundamentals and makes the search four times cheaper.
    const n = samples.length >> 1, x = new Float32Array(n), rate = sampleRate / 2;
    let mean = 0;
    for (let i = 0; i < n; i++) { x[i] = (samples[2 * i] + samples[2 * i + 1]) / 2; mean += x[i]; }
    mean /= n;
    let energy = 0;
    for (let i = 0; i < n; i++) { x[i] -= mean; energy += x[i] * x[i]; }
    if (db(energy / n) < gateDb) return null;
    const shortest = Math.max(2, Math.floor(rate / max)), longest = Math.min(Math.ceil(rate / min), n >> 1);
    const span = n - longest - 1, d = new Float32Array(longest + 2);
    let sum = 0;
    d[0] = 1;
    for (let lag = 1; lag <= longest + 1; lag++) {
        let diff = 0;
        for (let i = 0; i < span; i++) { const e = x[i] - x[i + lag]; diff += e * e; }
        sum += diff;
        d[lag] = sum ? diff * lag / sum : 1;
    }
    let lag = shortest;
    while (lag <= longest && d[lag] >= threshold) lag++;
    if (lag > longest) return null;
    while (lag < longest && d[lag + 1] < d[lag]) lag++;
    const a = d[lag - 1], b = d[lag], c = d[lag + 1], bend = a - 2 * b + c;
    const shift = bend > 0 ? Math.max(-1, Math.min(1, (a - c) / (2 * bend))) : 0;
    return { hz: rate / refinePeriod(x, lag + shift, rate), clarity: 1 - b };
}

/**
 * Second pass on the lowest partials only. Steel strings are stiff, so their overtones are sharp and pull a
 * one-pass reading of the low strings up by several cents. The lag is doubled each time, so the right period is never lost.
 */
function refinePeriod(x, period, rate) {
    const smooth = lowPass(Math.min(1.5 * rate / period, 0.45 * rate), rate), y = filter(filter(x, smooth), smooth).subarray(x.length >> 3), n = y.length;
    const energy = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) energy[i + 1] = energy[i] + y[i] * y[i];
    const match = lag => {
        let sum = 0;
        for (let i = 0; i < n - lag; i++) sum += y[i] * y[i + lag];
        return 2 * sum / (energy[n - lag] + energy[n] - energy[lag] + 1e-20);
    };
    let best = period;
    for (let k = 1; k * best < n / 2; k *= 2) {
        const middle = Math.round(k * best), reach = Math.max(2, Math.round(0.2 * best)), from = Math.max(1, middle - reach), values = [];
        for (let lag = from; lag <= middle + reach; lag++) values.push(match(lag));
        const top = values.indexOf(Math.max(...values));
        if (top < 1 || top > values.length - 2) break;
        const a = values[top - 1], b = values[top], c = values[top + 1];
        best = (from + top + 0.5 * (a - c) / (a - 2 * b + c - 1e-20)) / k;
    }
    return best;
}

/** In-place radix-2 FFT. */
export function fft(re, im) {
    const n = re.length;
    if (n & (n - 1)) throw new Error('FFT size must be a power of two.');
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let size = 2; size <= n; size *= 2) {
        const half = size / 2, step = -2 * Math.PI / size;
        for (let k = 0; k < half; k++) {
            const c = Math.cos(step * k), s = Math.sin(step * k);
            for (let i = k; i < n; i += size) {
                const j = i + half, tr = re[j] * c - im[j] * s, ti = re[j] * s + im[j] * c;
                re[j] = re[i] - tr; im[j] = im[i] - ti; re[i] += tr; im[i] += ti;
            }
        }
    }
}

export function framePower(samples, start, size, window) {
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let i = 0; i < size && start + i < samples.length; i++) re[i] = samples[start + i] * window[i];
    fft(re, im);
    const power = new Float64Array(size / 2 + 1);
    for (let k = 0; k <= size / 2; k++) power[k] = re[k] * re[k] + im[k] * im[k];
    return power;
}

export const hann = size => Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));

/** Long-term average power spectrum. Frames more than 35 dB below the loudest are pauses and are skipped. */
export function averageSpectrum(samples, sampleRate, size = 8192) {
    const window = hann(size), frames = [];
    for (let start = 0; start + size <= samples.length; start += size / 2) {
        let e = 0;
        for (let i = start; i < start + size; i++) e += samples[i] * samples[i];
        frames.push([start, e]);
    }
    const loudest = Math.max(0, ...frames.map(f => f[1])), used = frames.filter(f => f[1] > loudest * 10 ** -3.5);
    if (!used.length) throw new Error('Nothing was heard. Check the input and play again.');
    const total = new Float64Array(size / 2 + 1);
    for (const [start] of used) framePower(samples, start, size, window).forEach((p, k) => { total[k] += p / used.length; });
    return { power: total, binHz: sampleRate / size };
}

export const FIT_GRID = Object.freeze(Array.from({ length: 49 }, (_, i) => 70 * (7000 / 70) ** (i / 48)));

/** Mean power density in dB around each grid frequency, one third of an octave wide by default. */
export function smoothSpectrum({ power, binHz }, grid = FIT_GRID, octaves = 1 / 3) {
    return grid.map(f => {
        const from = Math.max(1, Math.floor(f * 2 ** (-octaves / 2) / binHz)), to = Math.min(power.length - 1, Math.max(from, Math.ceil(f * 2 ** (octaves / 2) / binHz)));
        let sum = 0;
        for (let k = from; k <= to; k++) sum += power[k];
        return db(sum / (to - from + 1));
    });
}

/** RBJ cookbook coefficients, the same filters as the firmware contract. */
export function peaking(center, gain, q, sampleRate) {
    const w = 2 * Math.PI * center / sampleRate, alpha = Math.sin(w) / (2 * q), A = 10 ** (gain / 40), a0 = 1 + alpha / A, mid = -2 * Math.cos(w) / a0;
    return [(1 + alpha * A) / a0, mid, (1 - alpha * A) / a0, mid, (1 - alpha / A) / a0];
}

export function lowCut(center, sampleRate) {
    const w = 2 * Math.PI * center / sampleRate, c = Math.cos(w), alpha = Math.sin(w) / Math.SQRT2, a0 = 1 + alpha;
    return [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - alpha) / a0];
}

export function lowPass(center, sampleRate) {
    const w = 2 * Math.PI * center / sampleRate, c = Math.cos(w), alpha = Math.sin(w) / Math.SQRT2, a0 = 1 + alpha;
    return [(1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, -2 * c / a0, (1 - alpha) / a0];
}

export function biquadDb([b0, b1, b2, a1, a2], hz, sampleRate) {
    const w = 2 * Math.PI * hz / sampleRate, c = Math.cos(w), s = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    return 20 * Math.log10(Math.hypot(b0 + b1 * c + b2 * c2, b1 * s + b2 * s2) / Math.hypot(1 + a1 * c + a2 * c2, a1 * s + a2 * s2));
}

export function filter(samples, [b0, b1, b2, a1, a2]) {
    const out = new Float32Array(samples.length);
    let z1 = 0, z2 = 0;
    for (let i = 0; i < samples.length; i++) {
        const x = samples[i], y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2; z2 = b2 * x - a2 * y; out[i] = y;
    }
    return out;
}

/** The whole TS EQ applied to a recording, in the order of the firmware contract. */
export function applyEq(samples, s, sampleRate) {
    let out = s.lowCut ? filter(samples, lowCut(s.lowCut, sampleRate)) : Float32Array.from(samples);
    FREQUENCIES.forEach((f, i) => { if (s.bands[i]) out = filter(out, peaking(f, s.bands[i], EQ_Q, sampleRate)); });
    if (s.notch && s.notchDepth) out = filter(out, peaking(notchHz(s.notch), s.notchDepth, NOTCH.q, sampleRate));
    if (s.airNotch && s.airDepth) out = filter(out, peaking(s.airNotch, s.airDepth, AIR.q, sampleRate));
    const gain = 10 ** (s.trim / 20) * (s.invert ? -1 : 1);
    return out.map(v => v * gain);
}

export function solve(matrix, right) {
    const n = right.length, m = matrix.map((row, i) => [...row, right[i]]);
    for (let col = 0; col < n; col++) {
        let pivot = col;
        for (let r = col + 1; r < n; r++) if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
        [m[col], m[pivot]] = [m[pivot], m[col]];
        for (let r = 0; r < n; r++) {
            if (r === col) continue;
            const k = m[r][col] / m[col][col];
            for (let c = col; c <= n; c++) m[r][c] -= k * m[col][c];
        }
    }
    return m.map((row, i) => row[n] / row[i]);
}

/**
 * Auto-EQ: the five gains that bring the pickup spectrum closest to the microphone spectrum.
 * The level difference between the two inputs is unknown, so it is fitted as a free offset.
 */
export function fitEq(targetDb, pickupDb, { grid = FIT_GRID, limit = 6, strength = 1, sampleRate = 48000, noiseDb = null } = {}) {
    // Bands where the microphone barely beats the room noise count less or not at all. The noise is taken off the others.
    const clear = grid.map((hz, i) => hz < 90 ? 0 : noiseDb ? Math.max(0, Math.min(1, (targetDb[i] - noiseDb[i] - 6) / 9)) : 1);
    if (noiseDb) targetDb = targetDb.map((v, i) => clear[i] ? db(10 ** (v / 10) - 10 ** (noiseDb[i] / 10)) : v);
    const peakT = Math.max(...targetDb.filter((_, i) => clear[i])), peakP = Math.max(...pickupDb);
    const weight = clear.map((w, i) => targetDb[i] > peakT - 55 && pickupDb[i] > peakP - 55 ? w : 0);
    if (weight.reduce((a, b) => a + b, 0) < 12) throw new Error('Too little signal to compare. Play louder or closer to the microphone.');
    const difference = grid.map((_, i) => targetDb[i] - pickupDb[i]);
    const shapes = FREQUENCIES.map(f => { const c = peaking(f, 6, EQ_Q, sampleRate); return grid.map(hz => biquadDb(c, hz, sampleRate) / 6); });
    shapes.push(grid.map(() => 1));
    const free = new Set(shapes.map((_, i) => i)), value = shapes.map(() => 0);
    // Bands that hit the limit are held there and the remaining ones are fitted again.
    for (let round = 0; round < FREQUENCIES.length + 1; round++) {
        const active = [...free];
        const rest = difference.map((d, i) => d - value.reduce((sum, v, j) => sum + (free.has(j) ? 0 : v * shapes[j][i]), 0));
        const matrix = active.map(a => active.map(b => shapes[a].reduce((sum, v, i) => sum + weight[i] * v * shapes[b][i], 0) + (a === b && a < 5 ? 0.15 : 0)));
        const right = active.map(a => shapes[a].reduce((sum, v, i) => sum + weight[i] * v * rest[i], 0));
        solve(matrix, right).forEach((v, k) => { value[active[k]] = v; });
        const over = active.filter(a => a < 5 && Math.abs(value[a]) > limit);
        if (!over.length) break;
        for (const a of over) { value[a] = Math.sign(value[a]) * limit; free.delete(a); }
    }
    const bands = value.slice(0, 5).map(v => Math.round(v * strength * 2) / 2 + 0);
    const filters = FREQUENCIES.map((f, i) => peaking(f, bands[i], EQ_Q, sampleRate));
    const gain = grid.map(hz => filters.reduce((sum, c) => sum + biquadDb(c, hz, sampleRate), 0));
    const trim = Math.max(-12, -Math.ceil(Math.max(0, ...gain) * 2) / 2) + 0;
    const spread = values => {
        const total = weight.reduce((a, b) => a + b, 0), mean = values.reduce((s, v, i) => s + v * weight[i], 0) / total;
        return Math.sqrt(values.reduce((s, v, i) => s + weight[i] * (v - mean) ** 2, 0) / total);
    };
    return { bands, trim, gain, offset: value[5], before: spread(difference), after: spread(difference.map((d, i) => d - gain[i])), weight };
}

/** Finds separate knocks and averages their spectra. Used for the tap test on the muted guitar. */
export function tapSpectrum(samples, sampleRate, size = 8192) {
    const hop = Math.round(sampleRate / 200), level = [];
    for (let i = 0; i + hop <= samples.length; i += hop) {
        let e = 0;
        for (let j = i; j < i + hop; j++) e += samples[j] * samples[j];
        level.push(e / hop);
    }
    const loudest = Math.max(0, ...level), quiet = [...level].sort((a, b) => a - b)[level.length >> 2] || 0, starts = [];
    if (loudest < 1e-8) return { taps: 0 };
    let last = -100;
    for (let i = 1; i < level.length; i++) {
        if (level[i] > loudest * 0.03 && level[i] > quiet * 30 && level[i] > level[i - 1] * 4 && i - last > 40) { starts.push(i * hop); last = i; }
    }
    const usable = starts.filter(s => s + size / 2 <= samples.length);
    if (!usable.length) return { taps: 0 };
    // A decaying window keeps the ring of the body and fades the room out.
    const window = Float64Array.from({ length: size }, (_, i) => Math.exp(-4 * i / size) * (i < 32 ? i / 32 : 1));
    const total = new Float64Array(size / 2 + 1);
    for (const start of usable) {
        const p = framePower(samples, Math.max(0, start - hop), size, window), sum = p.reduce((a, b) => a + b, 0) || 1;
        p.forEach((v, k) => { total[k] += v / sum; });
    }
    return { taps: usable.length, power: total, binHz: sampleRate / size };
}

/** The most prominent resonances between two frequencies, strongest first. */
export function resonances({ power, binHz }, { from = 60, to = 600, count = 4 } = {}) {
    const values = Array.from(power, db), found = [];
    for (let k = Math.max(2, Math.ceil(from / binHz)); k <= Math.min(values.length - 3, Math.floor(to / binHz)); k++) {
        if (values[k] < values[k - 1] || values[k] <= values[k + 1]) continue;
        const near = side => { let low = values[k]; for (let j = k; j > 1 && j < values.length - 2 && Math.abs(Math.log2(j / k)) < 0.4; j += side) { if (values[j] > values[k]) break; low = Math.min(low, values[j]); } return low; };
        const prominence = values[k] - Math.max(near(-1), near(1));
        if (prominence < 3) continue;
        const a = values[k - 1], b = values[k], c = values[k + 1], shift = (a - c) / (2 * (a - 2 * b + c) || 1);
        found.push({ hz: (k + shift) * binHz, level: b, prominence });
    }
    return found.sort((a, b) => b.level - a.level).slice(0, count);
}

export const notchCode = hz => Math.max(1, Math.min(NOTCH.maxCode, Math.round(1 + NOTCH.steps * Math.log2(hz / NOTCH.base))));

/** Mono 24-bit PCM WAV file. */
export function encodeWav(samples, sampleRate) {
    const bytes = new Uint8Array(44 + samples.length * 3), view = new DataView(bytes.buffer);
    const text = (at, s) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
    text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVEfmt '); view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 3, true);
    view.setUint16(32, 3, true); view.setUint16(34, 24, true); text(36, 'data'); view.setUint32(40, samples.length * 3, true);
    for (let i = 0, at = 44; i < samples.length; i++, at += 3) {
        const v = Math.round(Math.max(-1, Math.min(1, samples[i])) * 8388607);
        bytes[at] = v; bytes[at + 1] = v >> 8; bytes[at + 2] = v >> 16;
    }
    return bytes;
}

/** Loudest value per column, for drawing a waveform. */
export function peaks(samples, columns) {
    const out = new Float32Array(columns);
    for (let c = 0; c < columns; c++) {
        const end = Math.floor((c + 1) * samples.length / columns);
        for (let i = Math.floor(c * samples.length / columns); i < end; i++) out[c] = Math.max(out[c], Math.abs(samples[i]));
    }
    return out;
}

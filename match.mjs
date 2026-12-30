// Auto-EQ inside the guitar: eight free filters that bring the pickup close to the microphone. Port of dsp/tseq.py. No browser API.
import { biquadDb, db, framePower, hann, peaking, solve } from './dsp.mjs';

const RATE = 48000, LIMIT = 9, LN2 = Math.LN2;
export const SECTIONS = 8;
export const MATCH_BANDS = Object.freeze(Array.from({ length: 48 }, (_, i) => 50 * 2 ** (i / 6))); // a sixth of an octave apart
const clamp = (v, low, high) => Math.max(low, Math.min(high, v));

/** Average level in dB in each band. Frames 30 dB below the loudest are pauses and do not count. */
export function bandLevels(samples, rate, size = 4096) {
    const window = hann(size), gain = window.reduce((s, v) => s + v * v, 0), frames = [];
    for (let at = 0; at + size <= samples.length; at += size / 2) { let e = 0; for (let i = at; i < at + size; i++) e += samples[i] * samples[i]; frames.push([at, e / size]); }
    const loudest = Math.max(1e-20, ...frames.map(f => f[1])), used = frames.filter(f => f[1] > loudest / 1000), power = new Float64Array(size / 2 + 1), bin = rate / size;
    if (!used.length) throw new Error('Nothing was heard. Check the input and play again.');
    for (const [at] of used) framePower(samples, at, size, window).forEach((p, k) => { power[k] += p / used.length / gain; });
    return MATCH_BANDS.map(c => {
        const from = Math.ceil(c * 2 ** (-1 / 12) / bin), to = Math.ceil(c * 2 ** (1 / 12) / bin); let sum = 0;
        for (let k = from; k < to; k++) sum += power[k];
        if (to > from) return db(sum / (to - from));
        const k = Math.floor(c / bin); return db(power[k] + (power[k + 1] - power[k]) * (c / bin - k));
    });
}

const smooth = v => v.map((_, i) => (v[Math.max(0, i - 1)] + v[i] + v[Math.min(v.length - 1, i + 1)]) / 3);

/** Wanted change per band and how far to trust it. noise: the silent room through the microphone, or null. */
export function matchTarget(pickup, microphone, noise = null) {
    const quiet = noise || microphone.map(() => -300), clear = microphone.map((v, i) => db(10 ** (v / 10) - 10 ** (quiet[i] / 10)));
    const wanted = smooth(clear.map((v, i) => v - pickup[i])), weight = microphone.map((v, i) => MATCH_BANDS[i] < 90 || MATCH_BANDS[i] > 8000 ? 0 : clamp((v - quiet[i] - 6) / 9, 0, 1)), total = weight.reduce((a, b) => a + b, 0);
    if (total < 12) throw new Error('Too little signal to compare. Play louder or closer to the microphone.');
    const mean = wanted.reduce((s, v, i) => s + v * weight[i], 0) / total;
    return { wanted: wanted.map(v => clamp(v - mean, -LIMIT, LIMIT)), weight, full: wanted.map(v => v - mean) };
}

const curve = ([f, q, gain]) => { const c = peaking(2 ** f, gain, Math.exp(q), RATE); return MATCH_BANDS.map(hz => biquadDb(c, hz, RATE)); };
const LOW = [Math.log2(60), Math.log(0.5), -LIMIT], HIGH = [Math.log2(10000), Math.log(6), LIMIT];

/** Moves all sections and the level together towards the smallest weighted error (Levenberg-Marquardt inside limits). */
function refine(sections, level, wanted, weight) {
    const n = MATCH_BANDS.length, count = sections.length * 3 + 1, gains = 0.02;
    const cost = (parts, s, l) => MATCH_BANDS.reduce((sum, _, i) => sum + weight[i] * (parts.reduce((a, p) => a + p[i], 0) + l - wanted[i]) ** 2, 0) + s.reduce((a, p) => a + (gains * p[2]) ** 2, 0);
    let parts = sections.map(curve), now = cost(parts, sections, level), damping = 0.01;
    for (let round = 0; round < 60; round++) {
        const slope = [];
        sections.forEach((s, k) => s.forEach((v, j) => { const h = v + 1e-4 > HIGH[j] ? -1e-4 : 1e-4, moved = [...s]; moved[j] += h; const c = curve(moved); slope.push(c.map((x, i) => (x - parts[k][i]) / h)); }));
        slope.push(new Array(n).fill(1));
        const error = MATCH_BANDS.map((_, i) => parts.reduce((a, p) => a + p[i], 0) + level - wanted[i]);
        const right = slope.map((row, a) => -row.reduce((s, v, i) => s + weight[i] * v * error[i], 0) - (a < count - 1 && a % 3 === 2 ? gains ** 2 * sections[a / 3 | 0][2] : 0));
        const matrix = slope.map((x, a) => slope.map((y, b) => x.reduce((s, v, i) => s + weight[i] * v * y[i], 0) + (a === b && a < count - 1 && a % 3 === 2 ? gains ** 2 : 0)));
        let better = false;
        for (let attempt = 0; attempt < 8 && !better; attempt++) {
            const step = solve(matrix.map((row, a) => row.map((v, b) => a === b ? v * (1 + damping) + 1e-9 : v)), right);
            const next = sections.map((s, k) => s.map((v, j) => clamp(v + step[k * 3 + j], LOW[j], HIGH[j]))), l = clamp(level + step[count - 1], -20, 20), p = next.map(curve), c = cost(p, next, l);
            if (c < now) { better = c < now * (1 - 1e-5); sections = next; level = l; parts = p; now = c; damping = Math.max(1e-6, damping / 4); if (!better) return { sections, level, parts }; }
            else damping *= 5;
        }
        if (!better) break;
    }
    return { sections, level, parts };
}

/** Adds one section at a time at the worst remaining error. Returns what the guitar gets: codes [frequency, Q, gain] and a level in dB, and the average difference before and after. full: the wanted change without the limit. */
export function fitMatch({ wanted, weight, full = wanted }, count = SECTIONS) {
    let sections = [], level = 0, parts = [];
    for (let k = 0; k < count; k++) {
        const left = wanted.map((v, i) => v - level - parts.reduce((a, p) => a + p[i], 0)), size = smooth(left).map((v, i) => Math.abs(v) * Math.sqrt(weight[i])), worst = size.indexOf(Math.max(...size));
        ({ sections, level, parts } = refine([...sections, [clamp(Math.log2(MATCH_BANDS[worst]), LOW[0], HIGH[0]), LN2, clamp(left[worst], -5, 5)]], level, wanted, weight));
    }
    const codes = sections.map(([f, q, g]) => [clamp(Math.round(24 * (f - Math.log2(40))) + 1, 1, 192), clamp(Math.round(16 * (q / LN2 + 1)), 0, 58), Math.round(4 * g)]);
    const result = matchCurve(codes), total = weight.reduce((a, b) => a + b, 0), rest = values => Math.sqrt(values.reduce((s, v, i) => s + weight[i] * v * v, 0) / total), loud = Math.min(10, Math.round(level * 2) / 2);
    return { codes, level: loud, before: rest(full), after: rest(result.map((v, i) => v + loud - full[i])) };
}

/** What the sections do at the given frequencies, in dB, without the level. amount from 0 to 1 scales all gains. */
export function matchCurve(codes, amount = 1, grid = MATCH_BANDS) {
    const filters = codes.map(([f, q, g]) => peaking(40 * 2 ** ((f - 1) / 24), g / 4 * amount, 0.5 * 2 ** (q / 16), RATE));
    return grid.map(hz => filters.reduce((sum, c) => sum + biquadDb(c, hz, RATE), 0));
}

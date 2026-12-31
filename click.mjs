// The metronome's click: how it sounds, tapping its tempo, and taking it out of a recording made with a microphone.

/** The click as the audio thread plays it. studio-worklet.js has the same formula. */
export function clickSound(rate, accent) {
    return Float32Array.from({ length: Math.ceil(0.06 * rate) }, (_, i) => { const t = i / rate; return Math.sin(2 * Math.PI * (accent ? 1760 : 1175) * t) * Math.exp(-t * 90) * Math.min(1, t * 2000) * (accent ? 1 : 0.7); });
}

/** Tempo from the times of taps in milliseconds, or null with fewer than two. A pause of 2 seconds begins again. */
export function tapTempo(times) {
    let first = times.length - 1;
    while (first > 0 && times[first] - times[first - 1] < 2000 && times.length - first < 9) first--;
    if (times.length - first < 2) return null;
    const gaps = []; for (let i = first + 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
    const middle = [...gaps].sort((a, b) => a - b)[gaps.length >> 1], good = gaps.filter(g => Math.abs(g - middle) < 0.25 * middle);
    return Math.max(40, Math.min(240, Math.round(60000 * good.length / good.reduce((a, b) => a + b, 0))));
}

const energy = x => { let s = 0; for (const v of x) s += v * v; return s; };
/** n samples of x from a place between two samples, by a cubic curve. */
function read(x, at, n) {
    const out = new Float32Array(n), whole = Math.floor(at), t = at - whole, a = -t * (t - 1) * (t - 2) / 6, b = (t + 1) * (t - 1) * (t - 2) / 2, c = -(t + 1) * t * (t - 2) / 2, d = (t + 1) * t * (t - 1) / 6;
    for (let i = Math.max(0, 1 - whole); i < n && whole + i + 2 < x.length; i++) { const k = whole + i; out[i] = a * x[k - 1] + b * x[k] + c * x[k + 1] + d * x[k + 2]; }
    return out;
}

/** Where the click arrives after it was played, in samples. null if it cannot be heard. */
function findDelay(audio, rate, clicks) {
    const span = Math.round(0.45 * rate), sum = new Float64Array(span);
    for (const accent of [false, true]) {
        const mine = clicks.filter(c => c.accent === accent), sound = clickSound(rate, accent).subarray(0, Math.round(0.03 * rate)), size = span + sound.length, mean = new Float64Array(size);
        if (!mine.length) continue;
        let all = 0;
        for (const { at } of mine) { const part = audio.subarray(at, at + size), w = 1 / (energy(part) + 1e-9); all += w; for (let i = 0; i < part.length; i++) mean[i] += part[i] * w; }
        for (let d = 0; d < span; d++) { let s = 0; for (let i = 0; i < sound.length; i++) s += mean[d + i] * sound[i]; sum[d] += (s / all) * Math.sqrt(mine.length); }
    }
    const size = Array.from(sum, Math.abs), usual = [...size].sort((a, b) => a - b)[size.length >> 1]; let top = 0;
    for (const v of size) top = Math.max(top, v);
    if (top < 8 * usual || top < 1e-9) return null;
    return Math.max(0, size.findIndex(v => v > 0.7 * top) - Math.round(0.003 * rate)); // the first strong arrival, with a little room before it
}

/**
 * Takes the click out of a recording. clicks: {at (sample at which it was played), accent}. The way from the loudspeaker to the microphone is not known,
 * so its sound is learned from the counted bar, where it is heard alone. quiet: the sample at which playing begins. Later clicks refine it, those in quiet moments most.
 * known, instead of a counted bar: what an earlier call learned with the same devices and volume, since: seconds between the two beginnings.
 * Returns {audio, found, learned}. Without an audible click the recording comes back as it was.
 */
export function removeClicks(audio, rate, clicks, { quiet = 0, known = null, since = 0 } = {}) {
    const usable = clicks.filter(c => c.at >= 0 && c.at + 0.1 * rate < audio.length), same = { audio, found: false, learned: known };
    if (!usable.length || (!known && usable[0].at + 0.1 * rate > quiet)) return same;
    const delay = known?.delay ?? findDelay(audio.subarray(0, quiet), rate, usable.filter(c => c.at + 0.1 * rate < quiet));
    if (delay === null) return same;
    const gap = usable.slice(1).reduce((least, c, i) => Math.min(least, c.at - usable[i].at), Infinity), early = Math.round(0.002 * rate), n = Math.round(Math.min(0.3 * rate, Math.max(0.08 * rate, 0.95 * gap))), piece = Math.round(0.005 * rate);
    const list = usable.map(c => ({ ...c, start: c.at + delay - early, move: 0, gain: 1 })).filter(c => c.start > 1 && c.start + n + 3 < audio.length);
    if (!list.length) return same;
    let line = null, way = null, last = 1; const learned = {}, sounds = [true, false].filter(accent => list.some(c => c.accent === accent));
    for (let round = 0; round < 4; round++) {
        for (const accent of sounds) {
            const mine = list.filter(c => c.accent === accent), mean = new Float64Array(n), pieces = Math.ceil(n / piece), weights = new Float64Array(pieces), before = learned[accent]?.sound ?? (known?.[accent]?.sound.length === n ? known[accent].sound : null);
            const add = (part, weigh) => { for (let p = 0; p < pieces; p++) { const w = weigh(p); weights[p] += w; for (let i = p * piece; i < Math.min(n, (p + 1) * piece); i++) mean[i] += part[i] * w; } };
            for (const c of mine) {
                const part = read(audio, c.start + c.move, n).map(v => v / c.gain);
                // What is left without the click is the guitar and the room. The first time only the counted bar counts, and in it the quietest beats: a pickup note may already sound in the last one.
                const loud = new Float64Array(pieces);
                for (let i = 0; i < n; i++) loud[i / piece | 0] += (before ? part[i] - before[i] : part[i]) ** 2 / piece;
                add(part, p => { const around = (loud[Math.max(0, p - 1)] + loud[p] + loud[Math.min(pieces - 1, p + 1)]) / 3 + 1e-10; return before ? 1 / around : c.start + c.move + (p + 1) * piece < quiet ? 1e-6 / around ** 2 : 0; });
            }
            if (known?.[accent]?.sound.length === n) add(known[accent].sound, p => 1 / (known[accent].doubt[p] + 1e-10));
            const doubt = Array.from(weights, w => w ? 1 / w : Infinity), sound = new Float32Array(n);
            // Where the average holds no more than chance leaves over, it is not a click and nothing may be taken out.
            const trust = Array.from({ length: pieces }, (_, p) => { let e = 0, k = 0; for (let i = p * piece; i < Math.min(n, (p + 1) * piece); i++) { if (weights[p]) mean[i] /= weights[p]; e += mean[i] ** 2; k++; } return !weights[p] ? 0 : before ? Math.max(0, 1 - 1.5 * doubt[p] / (e / k + 1e-20)) : 1; });
            for (let i = 0; i < n; i++) { const x = i / piece - 0.5, p = Math.max(0, Math.floor(x)), t = Math.max(0, Math.min(1, x - p)); sound[i] = mean[i] * (trust[p] * (1 - t) + (trust[p + 1] ?? 0) * t); }
            learned[accent] = { sound, doubt };
        }
        // Two sound devices never run at exactly the same speed, so the place moves along a straight line: begin, drift per second, and how the plain click was
        // learned beside the accented one. Every click corrects the three (a Kalman filter). Loud moments of the guitar say little about them.
        const x = known ? [known.line[0] + known.line[1] * since, known.line[1], known.line[2]] : [0, 0, 0], P = [[25, 0, 0], [0, 92, 0], [0, 0, 25]], row = c => [1, c.at / rate, c.accent ? 0 : 1]; let gain = 1, gainDoubt = known ? 0.1 : 0.01;
        line = c => row(c).reduce((sum, v, i) => sum + v * x[i], 0);
        for (const c of list) {
            const { sound } = learned[c.accent], power = energy(sound); if (!power) continue;
            c.move = line(c); // where the clicks before this one say it must be
            const slope = sound.map((_, i) => ((sound[i + 1] || 0) - (sound[i - 1] || 0)) / 2), steep = energy(slope), part = read(audio, c.start + c.move, n), t = c.at / rate; let a = 0, b = 0, e = 0;
            for (let i = 0; i < n; i++) { const r = part[i] - gain * sound[i]; a += r * sound[i]; b += r * slope[i]; e += r * r; }
            const noise = e / n + 1e-12, g = (gainDoubt += 1e-4) / (gainDoubt + noise / power), h = row(c), Ph = P.map(r => r.reduce((sum, v, i) => sum + v * h[i], 0)), sure = Ph.reduce((sum, v, i) => sum + v * h[i], 0) + noise / steep / gain ** 2 + 0.001, off = -Math.max(-6, Math.min(6, b / steep / gain));
            gain = Math.max(0.2, Math.min(5, gain + g * a / power)); gainDoubt *= 1 - g; c.gain = gain;
            for (let i = 0; i < 3; i++) { x[i] += Ph[i] / sure * off; for (let j = 0; j < 3; j++) P[i][j] -= Ph[i] * Ph[j] / sure; }
        }
        for (const c of list) c.move = line(c);
        last = gain; way = x;
    }
    const out = audio.slice();
    for (const c of clicks) {
        // Also the last click, of which the recording holds only a part.
        const at = c.at + delay - early + line(c), first = Math.ceil(at), sound = learned[c.accent]?.sound, gain = list.find(l => l.at === c.at)?.gain ?? last;
        if (!sound) continue;
        const part = read(sound, first - at, n);
        for (let i = Math.max(0, -first); i < n && first + i < out.length; i++) out[first + i] -= part[i] * gain;
    }
    return { audio: out, found: true, learned: { delay, line: way, ...learned } };
}

// As a worker it does the same without holding up the screen.
if (typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope) globalThis.onmessage = ({ data: m }) => {
    const result = removeClicks(m.audio, m.rate, m.clicks, m);
    globalThis.postMessage(result, [result.audio.buffer]);
};

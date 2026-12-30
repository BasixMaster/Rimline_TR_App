// A calculated guitar, so that every screen can be tried without an instrument. What the demo plays aloud is demo-song.mp3. Not a model of the Rimline 610.
import { midiHz, peaking, filter } from './dsp.mjs';

function pluck(out, at, hz, rate, level, seconds = 2.4) {
    const start = Math.round(at * rate), length = Math.min(Math.round(seconds * rate), out.length - start);
    for (let h = 1; h <= 28; h++) {
        const f = hz * h * Math.sqrt(1 + 0.00006 * h * h);
        if (f > 9000) break;
        const amplitude = level * Math.sin(Math.PI * h * 0.21) / h ** 1.25, decay = Math.exp(-(0.9 + 0.35 * h + f / 2500) / rate);
        // Rotating phasor instead of one sine call per sample.
        const c = Math.cos(2 * Math.PI * f / rate), s = Math.sin(2 * Math.PI * f / rate);
        let re = 0, im = amplitude;
        for (let i = 0; i < length; i++) {
            const attack = i < 96 ? i / 96 : 1, release = length - i < 480 ? (length - i) / 480 : 1;
            out[start + i] += re * attack * release;
            const next = (re * c + im * s) * decay; im = (im * c - re * s) * decay; re = next;
        }
    }
}

const PATTERN = [[40, 55, 59, 64, 59, 55, 52, 55], [45, 52, 57, 60, 64, 60, 57, 52], [38, 50, 57, 62, 66, 62, 57, 50], [43, 50, 55, 59, 67, 59, 55, 50]];

/** Eight seconds of picking that loops cleanly. */
export function demoPicking(rate) {
    const length = Math.round(8 * rate), long = new Float32Array(length + Math.round(2.5 * rate));
    PATTERN.flat().forEach((midi, i) => pluck(long, i * 0.25, midiHz(midi), rate, i % 8 ? 0.13 : 0.2));
    const out = long.slice(0, length);
    for (let i = length; i < long.length; i++) out[i - length] += long[i];
    return out;
}

/** The open strings one after another, each slightly out of tune. */
export const DEMO_DETUNE = [-14, 6, -4, 18, -9, 1];
export function demoStrings(rate, notes, a4 = 440) {
    const out = new Float32Array(Math.round(3 * rate * notes.length));
    notes.forEach((midi, i) => pluck(out, i * 3, midiHz(midi, a4) * 2 ** (DEMO_DETUNE[i % 6] / 1200), rate, 0.25, 2.95));
    return out;
}

/** The same playing as a microphone in the room would hear it: fuller low end, less of the piezo's hard upper range. */
export const DEMO_ROOM = Object.freeze([3, 2, 0, -2.5, -4]);
export function demoRoom(rate, playing = demoPicking(rate)) {
    let out = playing;
    [100, 250, 630, 1600, 4000].forEach((f, i) => { out = filter(out, peaking(f, DEMO_ROOM[i], 1, rate)); });
    return out.map(v => v * 0.5);
}

/** Five knocks on a muted body with resonances at 105, 208 and 392 Hz. */
export const DEMO_BODY = Object.freeze([[105, 1, 16], [208, 0.8, 22], [392, 0.35, 34]]);
export function demoTaps(rate) {
    const out = new Float32Array(Math.round(6 * rate));
    for (let tap = 0; tap < 5; tap++) for (const [hz, level, damping] of DEMO_BODY) {
        const start = Math.round((0.5 + tap * 1.05) * rate);
        for (let i = 0; i < rate * 0.4; i++) out[start + i] += 0.3 * level * Math.exp(-damping * i / rate) * Math.sin(2 * Math.PI * hz * i / rate);
    }
    return out;
}

/** Invented strokes for the demo: knock on wood, slap on the strings, scratch over muted strings. Kind 0 is a note. */
export function demoStroke(rate, kind, seed) {
    let state = seed * 7919 + kind * 104729 + 1;
    const random = () => { state = state * 16807 % 2147483647; return state / 2147483647; }, out = new Float32Array(Math.round(0.45 * rate));
    if (!kind) { pluck(out, 0, midiHz(40 + Math.floor(random() * 28)), rate, 0.15 + 0.15 * random(), 0.45); return out; }
    const noise = out.map(() => random() * 2 - 1), level = 0.5 + 0.4 * random(), centre = [0, 300, 2200, 3800][kind] * (0.85 + 0.3 * random()), colour = filter(noise, peaking(centre, 24, 1.2, rate));
    const body = [[105, 16], [208, 22], [392, 34]].map(([hz, damping]) => [hz * (0.97 + 0.06 * random()), damping * 2.2, 0.5 + 0.5 * random()]), hold = [0, 0.012, 0.018, 0.05][kind], wood = [0, 0.55, 0.22, 0.02][kind];
    for (let i = 0; i < out.length; i++) {
        const t = i / rate, start = Math.min(1, t / (kind === 3 ? 0.006 : 0.0006));
        out[i] = level * start * ((kind === 3 ? 0.11 : 0.05) * colour[i] * Math.exp(-t / hold) + wood * body.reduce((s, [hz, d, a]) => s + a * Math.exp(-d * t) * Math.sin(2 * Math.PI * hz * t), 0) / 2);
    }
    return out;
}

/** Calculated playing with strokes. The app uses it when demo-song.mp3 can't be loaded. */
export const DEMO_BEATS = Object.freeze([1, 2, 1, 3, 1, 2, 1, 3]);
export function demoPlaying(rate) {
    const out = demoPicking(rate).map(v => v * 0.6);
    DEMO_BEATS.forEach((kind, i) => demoStroke(rate, kind, 50 + i).forEach((v, k) => { const at = Math.round((0.625 + i) * rate) + k; if (at < out.length) out[at] += v; }));
    return out;
}

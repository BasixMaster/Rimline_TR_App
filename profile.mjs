// Sound profiles of guitars: measure, compare, and read or write as a file. No browser API in this file.
import { averageSpectrum, smoothSpectrum, tapSpectrum, resonances, db, FIT_GRID } from './dsp.mjs';

export const TAP_GRID = Object.freeze(Array.from({ length: 97 }, (_, i) => 60 * 10 ** (i / 96)));
export const BANDS = Object.freeze([['Bass', 70, 200], ['Low mids', 200, 500], ['Mids', 500, 1200], ['High mids', 1200, 3000], ['Treble', 3000, 7001]]);
const FORMAT = 'rimline-sound-profile', tenth = v => Math.round(v * 10) / 10;
const mean = values => values.reduce((a, b) => a + b, 0) / values.length;

function checkLevel(audio) {
    let top = 0;
    for (const v of audio) top = Math.max(top, Math.abs(v));
    if (top < 0.003) throw new Error('Almost nothing is heard in this recording.');
    if (top > 0.999) throw new Error('This recording is too loud and distorted. Record it again with more distance or a lower input level.');
}

/** Which grid frequencies rise clearly above the noise of the room. */
export const audible = p => p.db.map((v, i) => !p.noise || v - p.noise[i] >= 6);

/** Difference b minus a in dB with the level difference taken out, null where one of them does not rise above its room noise. */
export function difference(a, b) {
    const one = audible(a), two = audible(b), ok = FIT_GRID.map((_, i) => one[i] && two[i]);
    if (ok.filter(Boolean).length < 12) throw new Error('Too much room noise in one of the two recordings. Record again in a quiet room.');
    const raw = b.db.map((v, i) => v - a.db[i]), offset = mean(raw.filter((_, i) => ok[i]));
    return { offset, values: raw.map((v, i) => ok[i] ? v - offset : null) };
}
const bandMeans = values => BANDS.map(([, from, to]) => { const inside = values.filter((v, i) => v !== null && FIT_GRID[i] >= from && FIT_GRID[i] < to); return inside.length < 3 ? null : mean(inside); });

/** Average spectrum of playing. noise is a recording of the silent room before it, or null. */
export function measurePlaying(audio, rate, noise = null) {
    checkLevel(audio);
    if (audio.length < 8 * rate) throw new Error('This is too short. Play for at least 10 seconds.');
    const level = part => smoothSpectrum(averageSpectrum(part, rate)).map(tenth), half = audio.length >> 1;
    const result = { seconds: Math.round(audio.length / rate), db: level(audio), noise: noise?.some(v => v) ? level(noise) : null, vary: null };
    // How much two parts of the same playing differ. Smaller differences between two guitars mean nothing.
    try { result.vary = bandMeans(difference({ db: level(audio.subarray(0, half)), noise: result.noise }, { db: level(audio.subarray(half)), noise: result.noise }).values).map(v => v === null ? null : tenth(Math.abs(v))); } catch (error) { throw new Error('The playing is hardly louder than the room. Play louder, or go to a quieter room.', { cause: error }); }
    return result;
}

/** Resonances of the body from knocks. */
export function measureKnocks(audio, rate) {
    checkLevel(audio);
    const spectrum = tapSpectrum(audio, rate), found = spectrum.taps ? resonances(spectrum, { count: 5 }) : [];
    if (spectrum.taps < 3 || !found.length) throw new Error(`${spectrum.taps} clear knocks heard, at least 3 are needed. Knock a little harder in a quiet room.`);
    const values = Array.from(spectrum.power, db), at = hz => { const k = hz / spectrum.binHz, low = Math.floor(k); return values[low] + (values[low + 1] - values[low]) * (k - low); };
    const curve = TAP_GRID.map(at), top = Math.max(...curve, ...found.map(f => f.level));
    return { knocks: spectrum.taps, db: curve.map(v => tenth(Math.max(-60, v - top))), peaks: found.map(f => ({ hz: tenth(f.hz), db: tenth(Math.max(-60, f.level - top)) })) };
}

/** Second guitar compared with the first, for each range: difference in dB, and whether it is more than chance. */
export function compareBands(a, b) {
    const { values } = difference(a, b), means = bandMeans(values);
    return BANDS.map(([name, from, to], i) => {
        const limit = Math.max(1.5, a.vary?.[i] ?? 0, b.vary?.[i] ?? 0);
        return { name, from, to: Math.min(7000, to), db: means[i], limit, sure: means[i] !== null && Math.abs(means[i]) > limit };
    });
}

/** What makes two profiles hard to compare. */
export function doubts(a, b) {
    const out = [];
    if (a.demo !== b.demo) out.push('one of them is the demo guitar');
    if (a.microphone.toLowerCase() !== b.microphone.toLowerCase()) out.push('they were measured with different phones or microphones');
    if (a.distance !== b.distance) out.push('the distance was not the same');
    if (a.processed || b.processed) out.push('one recording was filtered by the device');
    return out;
}

export function writeProfiles(profiles) {
    return JSON.stringify({ format: FORMAT, version: 1, about: 'Levels in dB. playing: average spectrum at playing_hz, a third of an octave wide, not calibrated. knocks: body resonances, 0 dB is the strongest.',
        playing_hz: FIT_GRID.map(tenth), knocks_hz: TAP_GRID.map(tenth), profiles: profiles.map(({ name, date, microphone, distance, note, processed, demo, playing, knocks }) => ({ name, date: new Date(date).toISOString(), microphone, distance_cm: distance, note, processed, demo, playing, knocks })) }, null, 1);
}

/** Reads a file that may come from anywhere, so only known fields with sensible values pass. */
export function readProfiles(text) {
    const bad = () => { throw new Error('This is not a sound profile of this app, or it is damaged.'); };
    let file = null;
    try { file = JSON.parse(text); } catch { bad(); }
    if (file?.format !== FORMAT || !Array.isArray(file.profiles) || !file.profiles.length || file.profiles.length > 100) bad();
    if (file.version !== 1) throw new Error('This profile comes from a newer version of the app. Reload the app and try again.');
    const number = (v, min, max) => typeof v === 'number' && v >= min && v <= max ? v : bad(), list = (v, length, min, max) => Array.isArray(v) && v.length === length ? v.map(x => number(x, min, max)) : bad(), words = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : bad();
    return file.profiles.map(p => {
        if (!p || typeof p !== 'object' || (!p.playing && !p.knocks)) bad();
        const { playing, knocks } = p;
        return { name: words(p.name, 40) || 'Guitar', date: number(Date.parse(p.date), 0, 4e12), microphone: words(p.microphone, 40), distance: number(p.distance_cm, 1, 1000), note: words(p.note, 200), processed: p.processed === true, demo: p.demo === true,
            playing: playing ? { seconds: number(playing.seconds, 1, 1e5), db: list(playing.db, FIT_GRID.length, -300, 300), noise: playing.noise === null ? null : list(playing.noise, FIT_GRID.length, -300, 300),
                vary: Array.isArray(playing.vary) && playing.vary.length === BANDS.length ? playing.vary.map(v => v === null ? null : number(v, 0, 300)) : bad() } : null,
            knocks: knocks ? { knocks: number(knocks.knocks, 1, 1000), db: list(knocks.db, TAP_GRID.length, -60, 0), peaks: Array.isArray(knocks.peaks) && knocks.peaks.length <= 10 ? knocks.peaks.map(k => ({ hz: number(k?.hz, 20, 2000), db: number(k?.db, -60, 0) })) : bad() } : null };
    });
}

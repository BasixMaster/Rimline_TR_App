import { AIR } from './protocol.mjs';
import { averageSpectrum, smoothSpectrum, fitEq, FIT_GRID, tapSpectrum, resonances, notchCode, noteName, hzToMidi } from './dsp.mjs';
import { demoRoom, demoTaps } from './demo-guitar.mjs';
import { guitar } from './app.mjs';
import * as engine from './engine.mjs';
import { bandLevels, fitMatch, matchCurve, matchTarget } from './match.mjs';
import { measurePickup, offers, onOffers, refusal, sendMatch } from './view-match.mjs';
import { fillInputs } from './view-sound.mjs';
import { startGuide, guideOn, guideStep, refreshGuide } from './view-guide.mjs';

const $ = id => document.getElementById(id), NS = 'http://www.w3.org/2000/svg';
const measured = { mic: null, pickup: null };
let running = null, fit = null, rows = null, fine = null;
export const say = (name, text, error = false) => { const n = $(`${name}-status`); n.textContent = text; n.hidden = !text; n.dataset.error = String(error); };

export const SILENT = 3;
const PLAY = 30, GUITAR = 'guitar'; // the guitar measures its own pickup

/** Records one or two inputs. With two, both must hear the same playing at the same time. */
export async function record(names, sources, seconds, demos, starter, hint) {
    if (running) { if (running.starter === starter) running.stop.abort(); return null; }
    const button = $(starter), label = button.textContent, mine = running = { starter, stop: new AbortController() };
    button.textContent = 'Cancel';
    for (const name of names) { $(`${name}-progress`).hidden = false; $(`${name}-progress`).value = 0; say(name, ''); }
    let failed = names[0];
    try {
        if (sources.every(s => s === engine.DEMO)) return await Promise.all(demos.map(async demo => ({ audio: await demo(48000), rate: 48000, demo: true })));
        engine.stopInput(); engine.stopPlay(); engine.loopCommand('loop-stop'); // Nothing else may sound while measuring.
        const results = await Promise.all(names.map(async (name, i) => {
            let top = 0;
            const show = part => { $(`${name}-progress`).value = part; if (hint) say(name, hint(part * seconds)); };
            try {
                if (sources[i] === GUITAR) return await measurePickup(seconds, SILENT, show, mine.stop.signal);
                const result = await engine.capture(sources[i], seconds, (part, level) => { show(part); top = Math.max(top, level); }, mine.stop.signal);
                if (top > 0.985) throw new Error('The recording was too loud and distorted. Lower the input level and record again.');
                if (top < 0.003) throw new Error('Almost nothing was heard. Check the input and record again.');
                return result;
            } catch (error) { if (!mine.stop.signal.aborted) { failed = name; mine.stop.abort(); } throw error; }
        }));
        void lists();
        return results;
    } catch (error) { for (const name of names) say(name, ''); say(failed, error.name === 'AbortError' ? 'Cancelled.' : error.message, error.name !== 'AbortError'); return null; }
    finally { button.textContent = label; for (const name of names) $(`${name}-progress`).hidden = true; running = null; }
}

export const cancelMeasuring = () => running?.stop.abort();
const onGrid = bands => FIT_GRID.map(f => { const x = Math.min(46.999, 6 * Math.log2(f / 50)), k = Math.floor(x); return bands[k] + (bands[k + 1] - bands[k]) * (x - k); });
/** Both sounds in dB on the same grid. If the guitar measured in bands, the microphone is read in the same bands, or their widths would look like a difference. */
function levels() {
    const { mic, pickup } = measured, same = !pickup.audio && !pickup.demo;
    return { mic: same ? onGrid(mic.bands) : mic.db, noise: same ? mic.bandNoise && onGrid(mic.bandNoise) : mic.noise, pickup: pickup.db };
}
const DEMOS = { mic: async rate => demoRoom(rate, await engine.demoSong()), pickup: () => engine.demoSong() };
export const DEMO_ROOM_SOUND = DEMOS.mic;
async function measure(names, starter) {
    const sources = names.map(name => $(`${name}-source`).value);
    if (names.length === 2 && (sources[0] === sources[1] ? sources[0] !== engine.DEMO : sources.includes(engine.DEMO))) { say('pickup', 'Choose two different inputs first, one in each step.', true); return; }
    const results = await record(names, sources, SILENT + PLAY, names.map(n => DEMOS[n]), starter, t => t < SILENT ? 'Stay silent. The app listens to the room.' : 'Now play, all over the neck.');
    results?.forEach((result, i) => {
        const name = names[i], start = result.demo ? 0 : Math.round((SILENT + 0.3) * result.rate);
        try {
            // The guitar sends levels, not sound.
            if (result.levels) { measured[name] = { audio: null, bands: result.levels, bandNoise: null, db: onGrid(result.levels), noise: null, source: GUITAR, demo: false }; say(name, 'Done, measured in the guitar.'); return; }
            // Some phones mute a quiet room completely. Then there is no noise to take off.
            const room = result.audio.subarray(0, Math.round((SILENT - 0.3) * result.rate)), noisy = start && room.some(v => v);
            const level = part => smoothSpectrum(averageSpectrum(part, result.rate));
            measured[name] = { audio: result.audio.slice(start, start + 12 * result.rate), rate: result.rate, db: level(result.audio.subarray(start)), noise: noisy ? level(room) : null, source: sources[i], demo: Boolean(result.demo),
                bands: bandLevels(result.audio.subarray(start), result.rate), bandNoise: noisy ? bandLevels(room, result.rate) : null };
            say(name, result.demo ? 'Done, with the demo guitar.' : result.processed ? 'Done, but this device filters the microphone for phone calls. The result will be less accurate.' : 'Done.');
        } catch (error) { measured[name] = null; say(name, error.message, true); }
    });
    if (results) { fine = null; update(); refreshGuide(); }
}
$('mic-run').addEventListener('click', () => void measure(['mic'], 'mic-run'));
$('pickup-run').addEventListener('click', () => void measure(['pickup'], 'pickup-run'));
$('both-run').addEventListener('click', () => void measure(['mic', 'pickup'], 'both-run'));

function update() {
    const { mic, pickup } = measured;
    if (!mic || !pickup) return;
    $('fit-card').hidden = false;
    fit = null; $('fit-use').disabled = true;
    let problem = '';
    if (mic.demo !== pickup.demo) problem = 'One recording is from the demo guitar and one is real. Record both the same way.';
    else if (!mic.demo && mic.source === pickup.source) problem = 'Both recordings came from the same input. Choose the pickup input in step 2.';
    else try { fit = fitEq(levels().mic, pickup.db, { strength: Number($('strength').value) / 100, noiseDb: levels().noise }); } catch (error) { problem = error.message; }
    if (!problem && !fine && offers().match && !mic.demo) try { const target = matchTarget(pickup.bands, mic.bands, mic.bandNoise); const heard = FIT_GRID.map(f => target.weight[Math.min(47, Math.round(6 * Math.log2(f / 50)))]), total = heard.reduce((a, b) => a + b, 0); fine = { ...fitMatch(target), offset: heard.reduce((s, w, i) => s + w * (levels().mic[i] - pickup.db[i]), 0) / total }; } catch { /* The five bands still work. */ }
    const useFine = Boolean(fit && fine && offers().match);
    $('fine-row').hidden = !useFine; $('fit-after').textContent = useFine ? 'Pickup with Auto-EQ in the guitar' : 'Pickup with this EQ'; $('fit-use').classList.toggle('primary', !useFine); $('fine-note').hidden = true;
    if (useFine) $('fine-summary').textContent = `This guitar can do it more finely, with eight free filters: ${fine.before.toFixed(1)} dB of difference become ${fine.after.toFixed(1)} dB at 100 % strength. The five bands stay free for your taste.`;
    $('fit-summary').textContent = problem || `${mic.demo ? 'Demo result. ' : ''}The two sounds differ by ${fit.before.toFixed(1)} dB on average. With this EQ it is ${fit.after.toFixed(1)} dB. Trust your ears: compare with and without on the TS EQ screen.`;
    $('fit-row').replaceChildren(...(fit ? ['Gain', ...fit.bands.map(b => `${b > 0 ? '+' : ''}${b} dB`)] : ['Gain', '–', '–', '–', '–', '–']).map((text, i) => { const cell = document.createElement(i ? 'td' : 'th'); if (!i) cell.scope = 'row'; cell.textContent = text; return cell; }));
    chart(); $('fit-use').disabled = !fit;
}
$('strength').addEventListener('input', () => { $('strength-value').textContent = `${$('strength').value} %`; update(); });
$('fine-send').addEventListener('click', async () => {
    const note = (text, error) => { $('fine-note').textContent = text; $('fine-note').hidden = false; $('fine-note').dataset.error = String(error); };
    $('fine-send').disabled = true;
    try {
        await sendMatch(fine, Number($('strength').value));
        note(`Auto-EQ is in the guitar and on.${guitar.draft.bands.some(Boolean) ? ' The five bands come on top. Set them to 0 if they came from an earlier Auto-EQ.' : ''}`, false);
    } catch (error) { note(refusal(error), true); }
    finally { $('fine-send').disabled = false; }
});
$('fit-use').addEventListener('click', () => {
    if (fit && guitar.edit({ bands: fit.bands, trim: fit.trim })) { if (guideOn()) guideStep(5); else location.hash = '#eq'; }
    else $('fit-summary').textContent = 'The guitar is busy. Try again in a moment.';
});

const x = f => 46 + 580 * Math.log(f / 70) / Math.log(100), y = v => 14 + 206 * (12 - Math.max(-48, Math.min(12, v))) / 60;
function shape(type, attributes, text) {
    const el = document.createElementNS(NS, type);
    for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
    if (text !== undefined) el.textContent = text;
    $('fit-chart').append(el); return el;
}
function chart() {
    $('fit-chart').replaceChildren(); rows = null; $('fit-tip').hidden = true;
    for (const v of [12, 0, -12, -24, -36, -48]) { shape('line', { x1: 46, x2: 626, y1: y(v), y2: y(v) }); shape('text', { x: 40, y: y(v) + 5, 'text-anchor': 'end' }, v > 0 ? `+${v}` : String(v).replace('-', '−')); }
    for (const f of [100, 250, 630, 1600, 4000]) shape('text', { x: x(f), y: 246, 'text-anchor': 'middle' }, f < 1000 ? `${f} Hz` : `${f / 1000} kHz`);
    if (!fit) return;
    // Both curves are drawn around their common level, because the inputs have different sensitivity.
    const { mic, pickup } = levels(), amount = Number($('strength').value) / 100, inGuitar = fine && offers().match, offset = inGuitar ? fine.offset : fit.offset, level = Math.max(...mic) - 6;
    const gain = inGuitar ? matchCurve(fine.codes, amount, FIT_GRID).map(v => v + fine.level * amount) : fit.gain;
    rows = { mic: mic.map(v => v - level), pickup: pickup.map(v => v + offset - level), after: pickup.map((v, i) => v + offset + gain[i] - level) };
    for (const name of ['pickup', 'after', 'mic']) shape('path', { class: name, d: rows[name].map((v, i) => `${i ? 'L' : 'M'}${x(FIT_GRID[i]).toFixed(1)} ${y(v).toFixed(1)}`).join('') });
    rows.cross = shape('line', { class: 'cross', y1: 14, y2: 220, x1: -9, x2: -9 });
}
$('fit-chart').addEventListener('pointermove', event => {
    if (!rows) return;
    const box = $('fit-chart').getBoundingClientRect(), at = (event.clientX - box.left) / box.width * 640;
    const i = FIT_GRID.reduce((best, f, k) => Math.abs(x(f) - at) < Math.abs(x(FIT_GRID[best]) - at) ? k : best, 0), px = x(FIT_GRID[i]);
    rows.cross.setAttribute('x1', px); rows.cross.setAttribute('x2', px);
    const say = v => `${v.toFixed(1).replace('-', '−')} dB`;
    $('fit-tip').hidden = false; $('fit-tip').textContent = `${Math.round(FIT_GRID[i])} Hz: room ${say(rows.mic[i])}, pickup ${say(rows.pickup[i])}, with EQ ${say(rows.after[i])}`;
});

$('tap-run').addEventListener('click', async () => {
    const [result] = await record(['tap'], [$('mic-source').value], 8, [demoTaps], 'tap-run') || [];
    if (!result) return;
    const taps = tapSpectrum(result.audio, result.rate), found = taps.taps ? resonances(taps) : [];
    $('tap-list').replaceChildren();
    if (taps.taps < 3 || !found.length) { say('tap', `${taps.taps} clear knocks heard, at least 3 are needed. Knock a little harder in a quiet room.`, true); return; }
    say('tap', `${result.demo ? 'Demo result. ' : ''}${taps.taps} knocks used. Strongest first:`);
    $('tap-list').append(...found.map(({ hz, level }) => {
        const li = document.createElement('li'), text = document.createElement('span'), use = document.createElement('button');
        const lower = Math.round((level - found[0].level) * 10) / 10;
        text.textContent = `${Math.round(hz)} Hz, near ${noteName(Math.round(hzToMidi(hz)))}${lower ? ` · ${Math.abs(lower)} dB weaker` : ''}`;
        const near = Math.round(hz), air = () => guitar.airNotch && near >= AIR.min && near <= AIR.max; // Low resonances have their own, wider notch.
        use.type = 'button'; use.textContent = air() ? 'Set air notch here' : 'Set notch here';
        use.addEventListener('click', () => { const low = air(); if (guitar.edit(low ? { airNotch: near, airDepth: AIR.startDepth } : { notch: notchCode(hz), notchDepth: -6 })) { if (guideOn()) say('tap', `${low ? 'Air notch' : 'Notch'} set at ${near} Hz, ${low ? -AIR.startDepth : 6} dB deep. You can change it on the TS EQ screen.`); else location.hash = '#eq'; } });
        li.append(text, use); return li;
    }));
});

async function lists() {
    await fillInputs($('mic-source'), [['demo', 'Demo guitar'], ['', 'Microphone (standard)']]);
    await fillInputs($('pickup-source'), [...(offers().measure ? [[GUITAR, 'The guitar itself, over its connection']] : []), ['demo', 'Demo guitar'], ['', 'Audio input (standard)']]);
}
navigator.mediaDevices?.addEventListener?.('devicechange', () => void lists());
onOffers(() => { fine = null; void lists().then(() => { if (offers().measure && !measured.pickup && !running) $('pickup-source').value = GUITAR; }); update(); });
startGuide(measured, cancelMeasuring);
export function showAuto(on) { if (on) void lists(); else { cancelMeasuring(); if (String(engine.playing()).startsWith('hear-')) engine.stopPlay(); } }

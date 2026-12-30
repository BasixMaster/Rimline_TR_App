// Percussion card on the Record screen: teach the strokes, then change them in a recording.
import { STROKES, RATE, toRate, onsets, features, teach, findStrokes, percussion } from './strokes.mjs';
import { demoStroke } from './demo-guitar.mjs';
import * as engine from './engine.mjs';

const $ = id => document.getElementById(id), KEY = 'rimline-tr-strokes', NEEDED = 10, NAMES = ['Notes', 'Thumps', 'Slaps', 'Scratches'];
let taught = { demo: false, examples: [[], [], [], []] }, learning = null, takes = [], cache = null;
try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved?.examples?.length === 4 && saved.examples.every(l => Array.isArray(l) && l.every(f => f.length === 8 && f.every(Number.isFinite)))) taught = saved;
} catch { /* Not taught yet. */ }
const ready = () => taught.examples.every(l => l.length >= 5);
const tell = (text, error = false) => { $('perc-note').textContent = text; $('perc-note').hidden = !text; $('perc-note').dataset.error = String(error); };

function render() {
    STROKES.forEach((name, kind) => {
        const button = $(`teach-${name}`), n = learning?.kind === kind ? learning.count : taught.examples[kind].length;
        button.lastElementChild.textContent = learning?.kind === kind ? `${n} of ${NEEDED}, tap to cancel` : n ? `${n} learned` : `Play ${NEEDED}`;
        button.setAttribute('aria-pressed', String(learning?.kind === kind)); button.disabled = Boolean(learning && learning.kind !== kind);
    });
    $('perc-apply').hidden = !ready(); $('perc-listen').disabled = $('perc-save').disabled = !takes.length || Boolean(learning);
    $('perc-demo').hidden = !(ready() && taught.demo);
    $('record').disabled = Boolean(learning);
}

function learned(kind, list, demo) {
    // Examples from the demo guitar and from a real one must not be mixed.
    if (taught.demo !== demo) taught = { demo, examples: [[], [], [], []] };
    taught.examples[kind] = list; cache = null;
    try { localStorage.setItem(KEY, JSON.stringify(taught)); } catch { /* Lasts for this visit only. */ }
}

async function learn(kind) {
    if (learning) { learning.cancelled = true; return; }
    const source = engine.source();
    if (!source) { tell('Start a sound source at the top first.', true); return; }
    tell('');
    if (source.id === engine.DEMO) {
        learned(kind, Array.from({ length: NEEDED }, (_, i) => {
            const x = new Float32Array(RATE); x.set(demoStroke(RATE, kind, i + 1), 2000);
            return features(x, onsets(x)[0] ?? 2000);
        }), true);
        render(); return;
    }
    try { engine.startRecording(); } catch (error) { tell(error.message, true); return; }
    const mine = learning = { kind, count: 0, cancelled: false }, began = performance.now();
    render(); tell(`Play ${NEEDED} ${NAMES[kind].toLowerCase()}, about one per second, and let each fade out.`);
    try {
        while (!mine.cancelled && mine.count < NEEDED && performance.now() - began < 45000) {
            await new Promise(resolve => setTimeout(resolve, 400));
            const { audio, rate } = engine.recordedSoFar();
            // The newest onset may still be arriving, so it counts only once 50 ms have followed.
            const x = toRate(audio, rate), found = onsets(x).filter(on => on + RATE / 20 < x.length).length;
            if (found !== mine.count) { mine.count = Math.min(NEEDED, found); render(); }
        }
        const { audio, rate } = await engine.stopRecording();
        if (mine.cancelled) tell('Cancelled.');
        else {
            const x = toRate(audio, rate), list = onsets(x).filter(on => on + RATE / 20 < x.length).slice(0, NEEDED).map(on => features(x, on));
            if (list.length < 5) tell(`Only ${list.length} heard. Play louder or closer to the microphone.`, true);
            else { learned(kind, list, false); tell(''); }
        }
    } finally { learning = null; render(); }
}
STROKES.forEach((name, kind) => $(`teach-${name}`).addEventListener('click', () => void learn(kind)));

const gains = () => [0, ...STROKES.slice(1).map(name => Number($(`perc-${name}`).value))];
for (const name of STROKES.slice(1)) $(`perc-${name}`).addEventListener('input', () => { const v = Number($(`perc-${name}`).value); $(`perc-${name}-value`).textContent = `${v > 0 ? '+' : ''}${v} dB`; });

/** Finds the strokes of the chosen recording once and reports how many of each there are. */
function strokes() {
    const take = takes.find(t => String(t.id) === $('perc-take').value);
    if (!take) return null;
    if (cache?.id !== take.id) cache = { id: take.id, events: findStrokes(take.audio, take.rate, teach(taught.examples)) };
    const count = kind => cache.events.filter(e => e.kind === kind).length;
    tell(`Found ${[1, 2, 3].map(k => `${count(k)} ${(count(k) === 1 ? STROKES[k] : NAMES[k]).toLowerCase()}`).join(', ')}.`);
    return { take, audio: () => percussion(take.audio, take.rate, cache.events, gains()) };
}
let save;
$('perc-listen').addEventListener('click', () => {
    if (engine.playing() === 'percussion') { engine.stopPlay(); return; }
    const found = strokes();
    if (found) void engine.play(found.audio(), found.take.rate, { id: 'percussion' }).catch(error => tell(error.message, true));
});
$('perc-save').addEventListener('click', () => { const found = strokes(); if (found) void save(found.audio(), found.take.rate, `${found.take.name} · percussion`); });
$('perc-take').addEventListener('change', () => { if (ready()) strokes(); });
engine.on('play', id => { $('perc-listen').textContent = id === 'percussion' ? 'Stop' : 'Listen'; });

export function percussionTakes(list, onSave) {
    save = onSave; takes = list;
    const before = $('perc-take').value;
    $('perc-take').replaceChildren(...(takes.length ? takes.map(t => new Option(t.name, t.id)) : [new Option('Make a recording first', '')]));
    if (takes.some(t => String(t.id) === before)) $('perc-take').value = before;
    render();
}
export function leavePercussion() { if (learning) learning.cancelled = true; }
render();

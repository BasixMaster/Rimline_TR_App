// The metronome's controls on the Record screen. The audio thread keeps the time.
import * as engine from './engine.mjs';
import { tapTempo } from './click.mjs';

const $ = id => document.getElementById(id), KEY = 'rimline-tr-metronome', loop = engine.loop, taps = [];
let now = { bpm: 90, beats: 4, count: true, volume: 0.6, clean: true }, on = false;
try {
    const kept = JSON.parse(localStorage.getItem(KEY));
    if (kept && kept.bpm >= 40 && kept.bpm <= 240 && [1, 2, 3, 4, 5, 6, 7].includes(kept.beats) && kept.volume >= 0 && kept.volume <= 1) now = { bpm: Math.round(kept.bpm), beats: kept.beats, count: Boolean(kept.count), volume: kept.volume, clean: Boolean(kept.clean) };
} catch { /* Begins with the usual values. */ }

/** A loop that was recorded to the click keeps its tempo until it is cleared. */
const fixed = () => loop.grid && loop.state !== 'empty' ? loop.grid : null;
function render() {
    const lock = fixed(), bpm = lock ? Math.round(lock.bpm) : now.bpm, beats = lock?.beats ?? now.beats;
    $('metro-on').textContent = on ? 'Stop' : 'Start'; $('metro-on').setAttribute('aria-pressed', String(on));
    $('metro-bpm').value = String(bpm); $('metro-value').textContent = `${bpm} bpm`; $('metro-beats').value = String(beats);
    for (const id of ['less', 'more', 'bpm', 'tap', 'beats']) $(`metro-${id}`).disabled = Boolean(lock);
    $('metro-volume').value = String(now.volume); $('metro-volume-value').textContent = now.volume ? `${Math.round(now.volume * 100)} %` : 'Silent';
    $('metro-clean').checked = now.clean; $('metro-count').checked = now.count || engine.removesClick(); $('metro-count').disabled = engine.removesClick();
    if ($('metro-dots').children.length !== beats) $('metro-dots').replaceChildren(...Array.from({ length: beats }, () => document.createElement('i')));
    if (!on) for (const dot of $('metro-dots').children) dot.className = '';
    const free = on && !lock && !['empty', 'counting', 'recording'].includes(loop.state), note = lock ? 'The loop keeps this tempo. Clear it to change the tempo.' : free ? 'This loop was recorded without the metronome, so the click does not follow it.' : '';
    if ($('metro-note').textContent !== note) $('metro-note').textContent = note;
    $('metro-note').hidden = !note;
}
function set(change) {
    Object.assign(now, change);
    try { localStorage.setItem(KEY, JSON.stringify(now)); } catch { /* Lasts for this visit only. */ }
    render(); send();
}
function send() { engine.setMetronome({ on, ...now }).catch(error => { on = false; render(); $('metro-note').textContent = error.message; $('metro-note').hidden = false; }); }
const tempo = bpm => set({ bpm: Math.max(40, Math.min(240, bpm)) });

$('metro-on').addEventListener('click', () => { on = !on; render(); send(); });
$('metro-less').addEventListener('click', () => tempo(now.bpm - 1)); $('metro-more').addEventListener('click', () => tempo(now.bpm + 1));
$('metro-bpm').addEventListener('input', () => tempo(Number($('metro-bpm').value)));
$('metro-tap').addEventListener('pointerdown', event => { if (event.button === 0) tap(event.timeStamp); });
$('metro-tap').addEventListener('click', event => { if (event.detail === 0) tap(event.timeStamp); }); // keyboard
function tap(at) { taps.push(at); taps.splice(0, taps.length - 9); const bpm = tapTempo(taps); if (bpm) tempo(bpm); }
$('metro-beats').addEventListener('change', () => set({ beats: Number($('metro-beats').value) }));
$('metro-volume').addEventListener('input', () => set({ volume: Number($('metro-volume').value) }));
$('metro-count').addEventListener('change', () => set({ count: $('metro-count').checked }));
$('metro-clean').addEventListener('change', () => set({ clean: $('metro-clean').checked }));

let seen = '';
engine.on('loop', () => { const state = `${loop.state} ${loop.grid?.bpm} ${loop.grid?.beats}`; if (state !== seen) { seen = state; render(); } });
engine.on('input', render);
engine.on('beat', ({ beat }) => { [...$('metro-dots').children].forEach((dot, i) => { dot.className = on && i === beat ? 'now' : ''; }); });
// Other uses of the microphone want silence and stop it.
engine.on('metronome', m => { if (on !== m.on) { on = m.on; render(); } });
render(); void engine.setMetronome({ on, ...now });

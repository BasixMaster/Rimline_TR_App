import { detectPitch, nearestNote, noteName, TUNINGS, midiHz } from './dsp.mjs';
import { deviceTuner } from './view-device.mjs';
import { useMicrophone } from './view-sound.mjs';
import * as engine from './engine.mjs';

const $ = id => document.getElementById(id), NS = 'http://www.w3.org/2000/svg', KEY = 'rimline-tr-tuner';
let settings = { tuning: 'standard', a4: 440 };
try { const s = JSON.parse(localStorage.getItem(KEY)); if (TUNINGS[s?.tuning] && s.a4 >= 430 && s.a4 <= 450) settings = { tuning: s.tuning, a4: s.a4 }; } catch { /* Standard tuning. */ }
$('tuning').replaceChildren(...Object.entries(TUNINGS).map(([id, t]) => new Option(t.label, id)));
$('tuning').value = settings.tuning; $('a4').value = settings.a4;

for (let cents = -50; cents <= 50; cents += 10) {
    const line = document.createElementNS(NS, 'path'), long = cents % 50 === 0;
    line.setAttribute('d', `M160 ${long ? 14 : 20}V34`); line.setAttribute('transform', `rotate(${cents * 1.3} 160 158)`);
    if (!cents) line.setAttribute('class', 'zero');
    $('dial-ticks').append(line);
}

const notes = () => TUNINGS[settings.tuning].notes;
function strings() {
    $('strings').replaceChildren(...(notes() || TUNINGS.standard.notes).map((midi, i) => {
        const button = document.createElement('button');
        button.type = 'button'; button.dataset.midi = midi; button.textContent = noteName(midi); button.setAttribute('aria-label', `String ${6 - i}, ${noteName(midi)}, play tone`);
        button.addEventListener('click', () => engine.referenceTone(midiHz(midi, settings.a4)).catch(error => { $('cents').textContent = error.message; }));
        return button;
    }));
}
function change() {
    const a4 = Math.round(Number($('a4').value));
    settings = { tuning: $('tuning').value, a4: Math.min(450, Math.max(430, a4 || 440)) }; $('a4').value = settings.a4;
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* Lasts for this visit only. */ }
    recent = []; strings(); if (onboard) void deviceTuner.set(true, settings.a4); if (visible) engine.setDemo(notes() || TUNINGS.standard.notes, settings.a4);
}
$('tuning').addEventListener('change', change); $('a4').addEventListener('change', change);

let onboard = false, wanted = false, there = false, visible = false, recent = [], heard = 0, shown = '', timer;
function dial(state, note, cents, pitch, angle = 0) {
    $('dial').dataset.state = state; $('note').textContent = note; $('pitch').textContent = pitch || '\u00a0';
    if (shown !== cents) { shown = cents; $('cents').textContent = cents; }
    $('needle').style.transform = `rotate(${angle}deg)`;
}

function listen() {
    if (onboard) { if (performance.now() - heard > 1500) { dial('idle', '–', 'Listening through the guitar. Play one string', ''); mark(null); } return; }
    const samples = engine.tunerSamples(), now = performance.now();
    if (!samples) { recent = []; dial('idle', '–', 'Turn on the microphone, then play one string', ''); mark(null); return; }
    const found = detectPitch(samples, engine.context().sampleRate);
    if (!found) { if (now - heard > 1500) { recent = []; dial('idle', '–', 'Listening. Play one string', ''); mark(null); } return; }
    // A new string starts a new average. The median drops single wrong readings.
    if (recent.length && Math.abs(1200 * Math.log2(found.hz / recent.at(-1))) > 80) recent = [];
    recent = [...recent, found.hz].slice(-5); heard = now;
    if (recent.length < 2) return;
    reading([...recent].sort((a, b) => a - b)[recent.length >> 1]);
}

function reading(hz) {
    const { midi, cents } = nearestNote(hz, notes(), settings.a4), off = Math.round(cents);
    const state = Math.abs(cents) <= 3 ? 'good' : cents < 0 ? 'low' : 'high';
    dial(state, noteName(midi), state === 'good' ? 'In tune' : `${Math.abs(off)} cents too ${state} · ${state === 'low' ? 'tighten' : 'loosen'}`, `${hz.toFixed(1)} Hz · target ${midiHz(midi, settings.a4).toFixed(1)} Hz`, Math.max(-65, Math.min(65, cents * 1.3)));
    mark(midi);
}
function mark(midi) { for (const button of $('strings').children) button.classList.toggle('active', Number(button.dataset.midi) === midi); }

function useGuitar(on) {
    onboard = on; heard = 0; $('tuner-guitar').checked = on;
    if (on) engine.stopInput();
    micButton();
    void deviceTuner.set(on && visible, settings.a4);
}
$('tuner-guitar').addEventListener('change', () => { wanted = $('tuner-guitar').checked; useGuitar(wanted); });
deviceTuner.listen((kind, value) => {
    if (kind === 'available') {
        const back = value && !there; there = value; $('tuner-guitar-row').hidden = !value;
        if (!value && onboard) { onboard = false; $('tuner-guitar').checked = false; micButton(); }
        if (back && wanted && visible) useGuitar(true); // The guitar ends its tuner when the connection is lost.
    }
    else if (onboard && visible && value) { heard = performance.now(); reading(value.hz); }
});

// The microphone needs one tap, because browsers ask for permission only then.
let failed = '';
function micButton() {
    const now = engine.source();
    $('tuner-mic').hidden = onboard || Boolean(now && now.id !== engine.DEMO);
    $('tuner-mic').textContent = failed ? 'Try the microphone again' : now ? 'Use the microphone instead of the demo' : 'Turn on the microphone';
}
engine.on('input', () => { failed = ''; micButton(); });
$('tuner-mic').addEventListener('click', async () => {
    $('tuner-mic').disabled = true; failed = '';
    try { failed = await useMicrophone() || ''; } finally { $('tuner-mic').disabled = false; micButton(); }
    if (failed) $('source-note').scrollIntoView({ block: 'center' }); // The reason is shown with the sound source.
});

strings(); micButton();
export function showTuner(on) {
    visible = on; clearInterval(timer);
    if (onboard) void deviceTuner.set(on, settings.a4);
    else if (on && wanted && there) useGuitar(true); // Reconnected on the Guitar screen meanwhile.
    if (on) { engine.setDemo(notes() || TUNINGS.standard.notes, settings.a4); timer = setInterval(listen, 80); listen(); }
}

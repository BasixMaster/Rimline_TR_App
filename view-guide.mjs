// Step-by-step guide for Auto-EQ. It shows the cards of the Auto-EQ screen one at a time, with instructions.
import * as engine from './engine.mjs';
import { compare, saveSound } from './view-sound.mjs';

const $ = id => document.getElementById(id), KEY = 'rimline-tr-guide';
const TITLES = ['Get ready', 'Record the guitar in the room', 'Record the pickup', 'Check the suggestion', 'Listen and compare', 'Find howling notes', 'Save and use it'];
let step = 1, on = true, measured = null;
try { on = localStorage.getItem(KEY) !== 'off'; } catch { /* The guide is shown. */ }

/** What is still missing for a step, or an empty string. */
function missing() {
    const none = [!measured.mic && 'the room', !measured.pickup && 'the pickup'].filter(Boolean).join(' and ');
    return (step === 4 || step === 5) && none ? `The recording of ${none} is missing. Go back and record it.` : '';
}

function render(focus = false) {
    $('guide').hidden = $('guide-nav').hidden = !on;
    $('guide-on').setAttribute('aria-pressed', String(on)); $('guide-off').setAttribute('aria-pressed', String(!on));
    for (const text of document.querySelectorAll('.brief')) text.hidden = on; // The guide explains the same in more detail.
    const lack = missing();
    for (const card of document.querySelectorAll('[data-guide]')) card.classList.toggle('not-now', on && Number(card.dataset.guide) !== step);
    for (const text of document.querySelectorAll('[data-guide-text]')) text.hidden = Number(text.dataset.guideText) !== step;
    $('guide-count').textContent = `Step ${step} of ${TITLES.length}${lack ? ` · ${lack}` : ''}`;
    $('guide-title').textContent = TITLES[step - 1]; $('guide-progress').value = step;
    $('guide-back').hidden = step === 1; $('guide-next').hidden = step === 1;
    $('guide-next').textContent = step === TITLES.length ? 'Open TS EQ' : step === 6 ? 'Next or skip' : 'Next';
    $('hear-pickup').disabled = !measured.pickup?.audio; $('hear-guitar').hidden = !measured.pickup || Boolean(measured.pickup.audio); $('hear-room').disabled = !measured.mic;
    if (focus && on) { $('guide').scrollIntoView({ block: 'start' }); $('guide-title').focus({ preventScroll: true }); }
}
function go(next) { engine.stopPlay(); step = Math.max(1, Math.min(TITLES.length, next)); $('guide-saved').hidden = true; render(true); }

let cancel = () => {};
export function startGuide(results, onLeaveStep) {
    measured = results; cancel = onLeaveStep; render(); hearWith(true);
}
export const guideOn = () => on;
export const guideStep = go;
export const refreshGuide = () => render();

function setOn(value) { on = value; try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* Lasts for this visit only. */ } render(); }
$('guide-on').addEventListener('click', () => setOn(true)); $('guide-off').addEventListener('click', () => setOn(false));
$('guide-back').addEventListener('click', () => { cancel(); go(step - 1); });
$('guide-next').addEventListener('click', () => { cancel(); if (step === TITLES.length) location.hash = '#eq'; else go(step + 1); });
for (const [id, value] of [['guide-real', ''], ['guide-demo', 'demo']]) $(id).addEventListener('click', () => { $('mic-source').value = value; $('pickup-source').value = value || ($('pickup-source').querySelector('[value=guitar]') ? 'guitar' : ''); go(2); });

function hearWith(value) { compare(value); $('guide-with').setAttribute('aria-pressed', String(value)); $('guide-without').setAttribute('aria-pressed', String(!value)); }
$('guide-with').addEventListener('click', () => hearWith(true)); $('guide-without').addEventListener('click', () => hearWith(false));
// The room recording is the target, so it always plays without EQ.
for (const [id, name] of [['hear-pickup', 'pickup'], ['hear-room', 'mic']]) $(id).addEventListener('click', async () => {
    const playing = engine.playing() === id;
    engine.stopPlay(); if (playing) return;
    try {
        const { audio, rate } = measured[name]; $('hear-note').hidden = true;
        engine.setEqOn(name === 'pickup' && $('guide-with').getAttribute('aria-pressed') === 'true');
        // Both are brought to the same loudness, because the louder one always seems better.
        const level = Math.sqrt(audio.reduce((s, v) => s + v * v, 0) / audio.length) || 1, top = audio.reduce((m, v) => Math.max(m, Math.abs(v)), 0) || 1, gain = Math.min(0.08 / level, 0.9 / top);
        await engine.play(audio.map(v => v * gain), rate, { repeat: true, id });
    } catch (error) { $('hear-note').textContent = error.message; $('hear-note').hidden = false; }
});
engine.on('play', id => {
    $('hear-pickup').textContent = id === 'hear-pickup' ? 'Stop pickup' : 'Play pickup'; $('hear-room').textContent = id === 'hear-room' ? 'Stop room' : 'Play room';
    $('guide-with').disabled = $('guide-without').disabled = id === 'hear-room';
    if (!id) engine.setEqOn($('guide-with').getAttribute('aria-pressed') === 'true');
});
$('guide-save').addEventListener('click', () => {
    const name = $('guide-name').value.trim();
    if (!name) { $('guide-name').focus(); return; }
    saveSound(name); $('guide-saved').textContent = `Saved. You find “${name}” under My sounds on the TS EQ screen.`; $('guide-saved').hidden = false;
});

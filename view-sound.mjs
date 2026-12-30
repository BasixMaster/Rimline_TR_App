// Sound source bar, and the TS EQ screen: compare, live spectrum and own sounds.
import { guitar } from './app.mjs';
import { validate } from './protocol.mjs';
import * as engine from './engine.mjs';

const $ = id => document.getElementById(id), KEY = 'rimline-tr-sounds';
const select = $('source-select'), toggle = $('source-toggle'), note = $('source-note');

function tell(text, error = false) { note.textContent = text; note.hidden = !text; note.dataset.error = String(error); }

export async function fillInputs(element, first) {
    const list = await engine.inputs(), before = element.value; // Read after waiting: the person may have chosen meanwhile.
    element.replaceChildren(...[...first, ...list.map(d => [d.id, d.label])].map(([value, text]) => new Option(text, value)));
    if ([...element.options].some(o => o.value === before)) element.value = before;
}
const refresh = () => fillInputs(select, [['demo', 'Demo guitar'], ['', 'Microphone (standard)']]);

function render() {
    const now = engine.source();
    toggle.textContent = now ? 'Stop' : 'Start'; toggle.classList.toggle('primary', !now);
    $('hear').checked = engine.hears();
    if (now?.processed) tell('This device filters the microphone for phone calls. Tuning works, but recordings and Auto-EQ will be less accurate.');
}

let busy = false;
async function start() {
    if (busy) return '';
    let failed = '';
    busy = true; toggle.disabled = true; tell('');
    try { await engine.startInput(select.value); await refresh(); }
    catch (error) { failed = error.message; }
    finally { busy = false; toggle.disabled = false; render(); if (failed) tell(failed, true); }
    return failed;
}
/** For the tuner: switch from the demo to the microphone, or keep the audio input that was chosen. */
export function useMicrophone() { if (select.value === 'demo') select.value = ''; return start(); }
toggle.addEventListener('click', () => { if (engine.active()) { engine.stopInput(); tell(''); } else void start(); });
select.addEventListener('change', () => { if (engine.isRecording() || ['recording', 'overdub'].includes(engine.loop.state)) { tell('Finish the recording first. The new input is used after that.'); return; } if (engine.active()) void start(); });
$('hear').addEventListener('change', () => {
    const on = engine.setHear($('hear').checked);
    tell(on && engine.source() && select.value !== 'demo' ? 'Use headphones. A microphone next to a loudspeaker howls.' : '');
});
$('volume').addEventListener('input', () => engine.setVolume(Number($('volume').value)));
engine.on('input', render); engine.on('error', error => { tell(error.message, true); render(); });
navigator.mediaDevices?.addEventListener?.('devicechange', () => void refresh());
void refresh(); render();

let level = 0;
(function meter() {
    const peak = engine.active() && !$('source-bar').hidden ? engine.inputPeak() : 0;
    level = Math.max(peak ? Math.max(0, 1 + 20 * Math.log10(peak) / 60) : 0, level - 0.02);
    $('source-level').style.transform = `scaleX(${level})`; $('source-level').dataset.hot = String(peak > 0.98);
    requestAnimationFrame(meter);
})();

// Compare
export function compare(on) { engine.setEqOn(on); $('eq-on').setAttribute('aria-pressed', String(on)); $('eq-off').setAttribute('aria-pressed', String(!on)); }
$('eq-on').addEventListener('click', () => compare(true)); $('eq-off').addEventListener('click', () => compare(false));

// Own sounds. The path of the guitar is not part of a sound.
let sounds = [];
try { sounds = JSON.parse(localStorage.getItem(KEY) || '[]').filter(s => { try { validate({ ...s.settings, mode: 'eq' }); return typeof s.name === 'string'; } catch { return false; } }); } catch { /* Start with an empty list. */ }
const store = () => { try { localStorage.setItem(KEY, JSON.stringify(sounds)); } catch { tell('This browser does not store sounds.', true); } };
function list(chosen = '') {
    $('own-sounds').replaceChildren(new Option(sounds.length ? 'My sounds' : 'No own sounds yet', ''), ...sounds.map(s => new Option(s.name, s.name)));
    $('own-sounds').value = chosen; $('own-delete').hidden = !chosen;
}
$('own-sounds').addEventListener('change', () => {
    const found = sounds.find(s => s.name === $('own-sounds').value);
    $('own-delete').hidden = !found;
    if (found) guitar.edit({ ...found.settings, mode: guitar.draft.mode });
});
$('own-save').addEventListener('click', () => {
    const name = $('own-name').value.trim();
    if (!name) { $('own-name').focus(); return; }
    saveSound(name); $('own-name').value = '';
});
export function saveSound(name) {
    const { mode, ...settings } = guitar.draft;
    sounds = [...sounds.filter(s => s.name !== name), { name, settings: structuredClone(settings) }];
    store(); list(name);
}
$('own-delete').addEventListener('click', () => { sounds = sounds.filter(s => s.name !== $('own-sounds').value); store(); list(); });
list();

// Live spectrum behind the EQ curve, on the same frequency axis (48–462 of 480 units for 50–8000 Hz).
const canvas = $('live-spectrum'), brush = canvas.getContext('2d');
let visible = false;
function draw() {
    if (!visible) return;
    const box = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    if (canvas.width !== Math.round(box.width * dpr)) { canvas.width = Math.round(box.width * dpr); canvas.height = Math.round(box.height * dpr); }
    brush.clearRect(0, 0, canvas.width, canvas.height);
    const heard = engine.outputSpectrum();
    if (heard) {
        const left = canvas.width * 48 / 480, right = canvas.width * 462 / 480, top = canvas.height * 12 / 170, bottom = canvas.height * 140 / 170;
        brush.fillStyle = getComputedStyle(canvas).color; brush.beginPath(); brush.moveTo(left, bottom);
        for (let x = left; x <= right; x += 2 * dpr) {
            const f = 50 * 160 ** ((x - left) / (right - left)), from = Math.floor(f * 0.97 / heard.binHz), to = Math.max(from + 1, Math.ceil(f * 1.03 / heard.binHz));
            let best = -120;
            for (let k = from; k <= to; k++) best = Math.max(best, heard.bins[k]);
            brush.lineTo(x, bottom - (bottom - top) * Math.max(0, Math.min(1, (best + 95) / 75)));
        }
        brush.lineTo(right, bottom); brush.fill();
    }
    requestAnimationFrame(draw);
}
export function showSound(on) { visible = on; if (on) { engine.setDemo(null); draw(); } }

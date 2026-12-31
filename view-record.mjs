import { applyEq, encodeWav, peaks } from './dsp.mjs';
import { guitar } from './app.mjs';
import * as engine from './engine.mjs';
import { percussionTakes, leavePercussion } from './view-percussion.mjs';
import { startLayers, showLayers } from './view-layers.mjs';
import './view-metronome.mjs';
import { listTakes, saveTake, deleteTake } from './takes.mjs';

const $ = id => document.getElementById(id), loop = engine.loop;
const clock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
let visible = false, playing = null, takes = [], wave = [], awake = null;

function tell(text, error = false) { $('record-note').textContent = text; $('record-note').hidden = !text; $('record-note').dataset.error = String(error); }
async function keepAwake(on) {
    try { if (on) awake ??= await navigator.wakeLock?.request('screen'); else { await awake?.release(); awake = null; } } catch { /* The screen may switch off. */ }
}

// Looper
const LABEL = { empty: 'Record', counting: '…', recording: 'Close loop', playing: 'Play on top', overdub: 'Keep layer', stopped: 'Play' };
function pad() {
    const type = { empty: 'loop-record', counting: 'loop-clear', recording: 'loop-close', playing: 'loop-overdub', overdub: 'loop-play', stopped: 'loop-play' }[loop.state];
    try {
        if (loop.state === 'empty' || loop.state === 'playing') engine.setDemo(null);
        engine.loopCommand(type, Number($('latency').value)); tell('');
    } catch (error) { tell(error.message, true); }
}
function drawLoop() {
    const rate = engine.context()?.sampleRate || 48000, length = loop.length / rate;
    $('loop-pad').dataset.state = loop.state; if (loop.state !== 'counting' || $('loop-pad').dataset.was !== 'counting') $('loop-label').textContent = loop.closing ? 'Ends on the bar' : LABEL[loop.state];
    $('loop-pad').dataset.was = loop.state;
    $('loop-info').textContent = loop.state === 'empty' ? 'Empty' : loop.state === 'counting' ? 'Tap to cancel' : loop.state === 'recording' ? `${length.toFixed(1)} s` : `${length.toFixed(1)} s · ${loop.layers} ${loop.layers === 1 ? 'layer' : 'layers'}${loop.grid?.bars ? ` · ${loop.grid.bars} ${loop.grid.bars === 1 ? 'bar' : 'bars'}` : ''}`;
    $('loop-ring').style.strokeDashoffset = String(100 - (loop.length && loop.state !== 'recording' ? 100 * loop.position / loop.length : 0));
    const filled = !['empty', 'counting', 'recording'].includes(loop.state);
    $('loop-stop').disabled = !filled || loop.state === 'stopped'; $('loop-undo').disabled = loop.layers < 2; $('loop-clear').disabled = loop.state === 'empty'; $('loop-save').disabled = !filled || loop.state === 'overdub';
}
// Pointer down, not click: a loop must start when the finger lands.
$('loop-pad').addEventListener('pointerdown', event => { if (event.button === 0) pad(); });
$('loop-pad').addEventListener('click', event => { if (event.detail === 0) pad(); });
addEventListener('keydown', event => {
    if (event.code !== 'Space' || event.repeat || !visible || event.target.closest('button,input,select,summary,a')) return;
    event.preventDefault(); pad();
});
for (const name of ['stop', 'undo', 'clear']) $(`loop-${name}`).addEventListener('click', () => engine.loopCommand(`loop-${name}`));
$('loop-save').addEventListener('click', async () => { const { audio, rate } = await engine.loopAudio(); await keep(audio, rate, 'Loop'); });
$('latency').addEventListener('input', () => { $('latency-value').textContent = `${$('latency').value} ms`; });
engine.on('loop', drawLoop); drawLoop();
engine.on('beat', ({ beat, counting }) => { if (counting && loop.state === 'counting') $('loop-label').textContent = String(beat + 1); if (counting && engine.isRecording()) $('record-time').textContent = String(beat + 1); });
engine.on('cleaned', id => tell(`The click is removed from layer ${id}.`));
startLayers((audio, rate, kind) => keep(audio, rate, kind));

// Recorder
let stopping = false;
$('record').addEventListener('click', async () => {
    if (stopping) return;
    if (engine.isRecording()) {
        stopping = true;
        tell(engine.removesClick() ? 'Removing the click…' : '');
        const { audio, rate, clean } = await engine.stopRecording();
        stopping = false; recordState(); tell(clean ? 'The click is removed from the recording.' : '');
        if (audio.length) await keep(audio, rate, 'Recording');
        return;
    }
    try { engine.startRecording({ count: true, extraMs: Number($('latency').value) }); wave = []; tell(''); recordState(); } catch (error) { tell(error.message, true); }
});
function recordState() {
    const on = engine.isRecording();
    $('record').textContent = on ? 'Stop' : 'Record'; $('record').dataset.on = String(on); $('source-toggle').disabled = on; void keepAwake(on);
}
async function keep(audio, rate, kind, name) {
    const date = new Date(), take = { name: name || `${kind} ${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`, date: date.getTime(), audio, rate };
    try { await saveTake(take); await navigator.storage?.persist?.(); await load(); }
    catch { takes.unshift({ ...take, id: `unsaved-${take.date}`, unsaved: true }); drawTakes(); tell('This browser has no room for the recording. Save it as a file now.', true); }
}

function paint(canvas, values) {
    const box = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    if (!box.width) return;
    canvas.width = Math.round(box.width * dpr); canvas.height = Math.round(box.height * dpr);
    const brush = canvas.getContext('2d'), top = Math.max(0.05, ...values), step = canvas.width / values.length;
    brush.fillStyle = getComputedStyle(canvas).color;
    values.forEach((v, i) => { const h = Math.max(dpr, v / top * canvas.height * 0.94); brush.fillRect(i * step, (canvas.height - h) / 2, Math.max(1, step - dpr), h); });
}

function button(text, action, label) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = text; if (label) b.setAttribute('aria-label', label);
    b.addEventListener('click', action); return b;
}
function download(take, withEq) {
    const audio = withEq ? applyEq(take.audio, guitar.draft, take.rate) : take.audio, link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([encodeWav(audio, take.rate)], { type: 'audio/wav' }));
    link.download = `${take.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'recording'}${withEq ? '-TS-EQ' : ''}.wav`;
    link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

const repeats = new Set();
function drawTakes() {
    percussionTakes(takes, (audio, rate, name) => keep(audio, rate, '', name));
    if (!takes.length) { const li = document.createElement('li'); li.className = 'hint'; li.textContent = 'No recordings yet.'; $('takes').replaceChildren(li); return; }
    $('takes').replaceChildren(...takes.map(take => {
        const li = document.createElement('li'), name = document.createElement('input'), canvas = document.createElement('canvas'), length = document.createElement('span'), head = document.createElement('div'), row = document.createElement('div');
        name.value = take.name; name.maxLength = 60; name.setAttribute('aria-label', 'Name');
        name.addEventListener('change', async () => { take.name = name.value.trim() || take.name; name.value = take.name; if (!take.unsaved) await saveTake(take).catch(() => tell('The new name was not saved.', true)); });
        length.textContent = clock(take.audio.length / take.rate); head.className = 'take-head'; head.append(name, length);
        canvas.className = 'wave'; canvas.setAttribute('aria-hidden', 'true');
        const start = button(playing === take.id ? 'Stop' : 'Play', async () => {
            if (playing === take.id) engine.stopPlay();
            else await engine.play(take.audio, take.rate, { repeat: repeats.has(take.id), id: take.id }).catch(error => tell(error.message, true));
        });
        const repeat = button('Repeat', () => {
            if (repeats.has(take.id)) repeats.delete(take.id); else repeats.add(take.id);
            repeat.setAttribute('aria-pressed', String(repeats.has(take.id))); if (playing === take.id) engine.setRepeat(repeats.has(take.id));
        });
        repeat.setAttribute('aria-pressed', String(repeats.has(take.id)));
        const remove = button('Delete', async () => {
            if (remove.dataset.sure !== 'true') { remove.dataset.sure = 'true'; remove.textContent = 'Really delete?'; setTimeout(() => { remove.dataset.sure = 'false'; remove.textContent = 'Delete'; }, 3500); return; }
            if (playing === take.id) engine.stopPlay();
            if (!take.unsaved) await deleteTake(take.id);
            takes = takes.filter(t => t !== take); drawTakes();
        });
        row.className = 'actions'; row.append(start, repeat, button('Save file', () => download(take, false)), button('Save with TS EQ', () => download(take, true)), remove);
        li.append(head, canvas, row);
        requestAnimationFrame(() => paint(canvas, peaks(take.audio, 160)));
        return li;
    }));
}
async function load() {
    const unsaved = takes.filter(t => t.unsaved);
    try { takes = [...unsaved, ...await listTakes()]; } catch { takes = unsaved; tell('This browser does not keep recordings in private mode. Save them as files.', true); }
    drawTakes();
}
engine.on('play', id => { playing = id; drawTakes(); });

let frame = 0;
function tick() {
    if (!visible) return;
    if (engine.isRecording()) {
        if (engine.recordedSeconds() >= 0) $('record-time').textContent = clock(engine.recordedSeconds());
        if (++frame % 4 === 0) { wave = [...wave, engine.inputPeak() || 0].slice(-160); paint($('record-wave'), [...new Array(160 - wave.length).fill(0), ...wave]); }
    }
    requestAnimationFrame(tick);
}
export function showRecord(on) { visible = on; if (!on) leavePercussion(); if (on) { engine.setDemo(null); void load(); showLayers(); tick(); } }

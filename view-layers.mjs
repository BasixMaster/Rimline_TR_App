// The list of loop layers on the Record screen: choose one, then change only that one.
import * as engine from './engine.mjs';

const $ = id => document.getElementById(id), loop = engine.loop, rows = new Map();
let chosen = null, keep = null;
const rate = () => engine.context()?.sampleRate || 48000;
const seconds = v => `${v.toFixed(2)} s`, db = v => v <= -40 ? 'Silent' : `${v > 0 ? '+' : ''}${v} dB`.replace('-', '−');
const current = () => loop.list.find(l => l.id === chosen), recording = l => loop.state === 'overdub' && l === loop.list.at(-1);

function draw(canvas, layer) {
    const box = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1, bins = loop.waves.get(layer.id) || [];
    if (!box.width) return;
    canvas.width = Math.round(box.width * dpr); canvas.height = Math.round(box.height * dpr);
    const brush = canvas.getContext('2d'), bars = Math.min(140, Math.floor(box.width / 3)), top = Math.max(0.05, ...bins), step = canvas.width / bars;
    brush.fillStyle = getComputedStyle(canvas).color;
    // Drawn as it is heard: moved by its shift, with the trimmed parts pale.
    for (let i = 0; i < bars; i++) {
        const place = (((i + 0.5) / bars * loop.length - layer.shift) % loop.length + loop.length) % loop.length;
        const first = Math.floor(place / 1024), last = Math.max(first + 1, Math.floor((place + loop.length / bars) / 1024));
        const h = Math.max(dpr, Math.max(0, ...bins.slice(first, last)) / top * canvas.height * 0.94);
        brush.globalAlpha = place >= layer.from && place < layer.to ? 1 : 0.2; brush.fillRect(i * step, (canvas.height - h) / 2, Math.max(1, step - dpr), h);
    }
}

function button(text, action) { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.addEventListener('click', action); return b; }
function row(id) {
    const li = document.createElement('li'), pick = button('', () => { chosen = chosen === id ? null : id; render(); }), canvas = document.createElement('canvas'), name = document.createElement('strong');
    const mute = button('Mute', () => { const l = loop.list.find(x => x.id === id); if (l) engine.setLayer(id, { mute: !l.mute }); }), solo = button('Solo', () => { const l = loop.list.find(x => x.id === id); if (l) engine.setLayer(id, { solo: !l.solo }); });
    name.textContent = `Layer ${id}`; canvas.setAttribute('aria-hidden', 'true'); pick.className = 'layer-pick'; pick.append(name, canvas);
    mute.setAttribute('aria-label', `Mute layer ${id}`); solo.setAttribute('aria-label', `Play only layer ${id}`);
    li.append(pick, mute, solo); return { li, pick, canvas, mute, solo };
}

function render() {
    const list = loop.list;
    if (!current()) chosen = null;
    for (const [id, r] of rows) if (!list.some(l => l.id === id)) { r.li.remove(); rows.delete(id); }
    $('layers').hidden = !list.length;
    const solo = list.some(l => l.solo);
    for (const l of list) {
        if (!rows.has(l.id)) { rows.set(l.id, row(l.id)); $('layer-list').append(rows.get(l.id).li); }
        const r = rows.get(l.id);
        r.pick.setAttribute('aria-expanded', String(l.id === chosen)); r.pick.setAttribute('aria-controls', 'layer-edit'); r.mute.setAttribute('aria-pressed', String(l.mute)); r.solo.setAttribute('aria-pressed', String(l.solo));
        r.mute.disabled = r.solo.disabled = recording(l); r.li.dataset.quiet = String(l.mute || (solo && !l.solo)); draw(r.canvas, l);
    }
    const l = current(), panel = $('layer-edit');
    panel.hidden = !l;
    if (!l) return;
    if (panel.previousElementSibling !== rows.get(l.id).li) rows.get(l.id).li.after(panel);
    const length = loop.length / rate(), busy = recording(l), range = (name, min, max, value, text) => { const input = $(`layer-${name}`); input.min = String(min); input.max = String(max); input.value = String(value); input.setAttribute('aria-valuetext', text); $(`layer-${name}-value`).textContent = text; };
    range('level', -40, 6, l.level ? Math.round(40 * Math.log10(l.level)) / 2 : -40, db(l.level ? Math.round(40 * Math.log10(l.level)) / 2 : -40));
    range('from', 0, length.toFixed(2), l.from / rate(), seconds(l.from / rate())); range('to', 0, length.toFixed(2), l.to / rate(), seconds(l.to / rate()));
    const ms = Math.round(l.shift / rate() * 1000); range('shift', -500, 500, ms, ms ? `${Math.abs(ms)} ms ${ms > 0 ? 'later' : 'earlier'}` : 'As played');
    $('layer-fields').disabled = busy; $('layer-busy').hidden = !busy;
    $('layer-crop').disabled = (l.from === 0 && l.to === loop.length) || loop.state === 'overdub';
}

function change(name, value) {
    const l = current();
    if (!l) return;
    const at = Math.round(value * rate()), gap = Math.round(0.05 * rate());
    // The far end of a slider means the very last sample, also when the length is no round number.
    if (name === 'level') engine.setLayer(l.id, { level: value <= -40 ? 0 : 10 ** (value / 20) });
    else if (name === 'from') engine.setLayer(l.id, { from: Math.min(at, l.to - gap) });
    else if (name === 'to') engine.setLayer(l.id, { to: Math.max(value >= Number($('layer-to').max) ? loop.length : at, l.from + gap) });
    else engine.setLayer(l.id, { shift: Math.round(value * rate() / 1000) });
}
for (const name of ['level', 'from', 'to', 'shift']) {
    const input = $(`layer-${name}`);
    input.addEventListener('input', () => change(name, Number(input.value)));
    // Fingers are too wide for hundredths of a second, so every slider has two step buttons.
    for (const [way, sign] of [['less', -1], ['more', 1]]) $(`layer-${name}-${way}`).addEventListener('click', () => change(name, Math.max(Number(input.min), Math.min(Number(input.max), Number(input.value) + sign * Number(input.step)))));
}
$('layer-reset').addEventListener('click', () => { if (current()) engine.setLayer(chosen, { level: 1, mute: false, solo: false, from: 0, to: loop.length, shift: 0 }); });
$('layer-save').addEventListener('click', async () => { const id = chosen, { audio, rate: r } = await engine.loopAudio(id); await keep?.(audio, r, `Layer ${id}`); });
function twice(element, text, action) {
    let timer = null; const label = element.textContent, back = () => { clearTimeout(timer); timer = null; element.textContent = label; };
    element.addEventListener('click', () => { if (timer) { back(); action(); } else { element.textContent = text; timer = setTimeout(back, 3500); } });
}
twice($('layer-delete'), 'Really delete?', () => { if (current()) engine.deleteLayer(chosen); });
twice($('layer-crop'), 'Really shorten all layers?', () => { if (current()) engine.cropLoop(chosen); });
engine.on('layers', render);
addEventListener('resize', render);
export function startLayers(save) { keep = save; }
export const showLayers = render;

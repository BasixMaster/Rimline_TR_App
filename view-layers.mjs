// A list of loop layers: choose one, then change only that one. Used for the looper of the app and for the one in the guitar.
import * as engine from './engine.mjs';

const $ = id => document.getElementById(id);
export const SILENT = -40;
const seconds = v => `${v.toFixed(2)} s`, db = v => v <= SILENT ? 'Silent' : `${v > 0 ? '+' : ''}${v} dB`.replace('-', '−');
const button = (text, action) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.addEventListener('click', action); return b; };
export function twice(element, text, action) {
    let timer = null; const label = element.textContent, back = () => { clearTimeout(timer); timer = null; element.textContent = label; };
    element.addEventListener('click', () => { if (timer) { back(); action(); } else { element.textContent = text; timer = setTimeout(back, 3500); } });
}

function draw(canvas, layer, length, { values, step: bin }) {
    const box = canvas.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    if (!box.width) return;
    canvas.width = Math.round(box.width * dpr); canvas.height = Math.round(box.height * dpr);
    const brush = canvas.getContext('2d'), bars = Math.min(140, Math.floor(box.width / 3)), top = Math.max(0.05, ...values), step = canvas.width / bars;
    brush.fillStyle = getComputedStyle(canvas).color;
    // Drawn as it is heard: moved by its shift, with the trimmed parts pale.
    for (let i = 0; i < bars; i++) {
        const place = (((i + 0.5) / bars * length - layer.shift / 1000) % length + length) % length;
        const first = Math.floor(place / bin), last = Math.max(first + 1, Math.floor((place + length / bars) / bin));
        const h = Math.max(dpr, Math.max(0, ...values.slice(first, last)) / top * canvas.height * 0.94);
        brush.globalAlpha = place >= layer.from && place < layer.to ? 1 : 0.2; brush.fillRect(i * step, (canvas.height - h) / 2, Math.max(1, step - dpr), h);
    }
}

/**
 * Runs the elements whose ids begin with prefix. The source answers in seconds, dB (SILENT and below: not heard) and ms:
 * list() of {id,mute,solo,level,from,to,shift,busy}, length(), wave(id) as {values,step}, set(id,change), remove(id), and on request crop(id), save(id), fixed().
 */
export function layerList(prefix, source) {
    const el = name => $(`${prefix}-${name}`), rows = new Map(), find = id => source.list().find(l => l.id === id);
    let chosen = null;

    function row(id) {
        const li = document.createElement('li'), pick = button('', () => { chosen = chosen === id ? null : id; render(); }), canvas = document.createElement('canvas'), name = document.createElement('strong');
        const flip = what => () => { const l = find(id); if (l) source.set(id, { [what]: !l[what] }); }, mute = button('Mute', flip('mute')), solo = button('Solo', flip('solo'));
        name.textContent = `Layer ${id}`; canvas.setAttribute('aria-hidden', 'true'); pick.className = 'layer-pick'; pick.append(name, canvas); pick.setAttribute('aria-controls', `${prefix}-edit`);
        mute.setAttribute('aria-label', `Mute layer ${id}`); solo.setAttribute('aria-label', `Play only layer ${id}`);
        li.append(pick, mute, solo); return { li, pick, canvas, mute, solo };
    }

    function render() {
        const list = source.list(), length = source.length(), l = list.find(x => x.id === chosen), panel = el('edit');
        if (!l) chosen = null;
        for (const [id, r] of rows) if (!list.some(x => x.id === id)) { r.li.remove(); rows.delete(id); }
        el('all').hidden = !list.length;
        const solo = list.some(x => x.solo);
        for (const x of list) {
            if (!rows.has(x.id)) { rows.set(x.id, row(x.id)); el('list').append(rows.get(x.id).li); }
            const r = rows.get(x.id);
            r.pick.setAttribute('aria-expanded', String(x.id === chosen)); r.mute.setAttribute('aria-pressed', String(x.mute)); r.solo.setAttribute('aria-pressed', String(x.solo));
            r.mute.disabled = r.solo.disabled = x.busy; r.li.dataset.quiet = String(x.mute || (solo && !x.solo)); draw(r.canvas, x, length, source.wave(x.id));
        }
        panel.hidden = !l;
        if (!l) return;
        if (panel.previousElementSibling !== rows.get(l.id).li) rows.get(l.id).li.after(panel);
        const range = (name, min, max, value, text) => { const input = el(name); input.min = String(min); input.max = String(max); input.value = String(value); input.setAttribute('aria-valuetext', text); el(`${name}-value`).textContent = text; };
        range('level', SILENT, 6, l.level, db(l.level));
        range('from', 0, length.toFixed(2), l.from, seconds(l.from)); range('to', 0, length.toFixed(2), l.to, seconds(l.to));
        range('shift', -500, 500, l.shift, l.shift ? `${Math.abs(l.shift)} ms ${l.shift > 0 ? 'later' : 'earlier'}` : 'As played');
        el('fields').disabled = l.busy; el('busy').hidden = !l.busy;
        if (source.crop) el('crop').disabled = (l.from === 0 && l.to === length) || source.fixed();
    }

    function change(name, value) {
        const l = find(chosen), gap = 0.05;
        if (!l) return;
        if (name === 'from') value = Math.max(0, Math.min(value, l.to - gap));
        // The far end of a slider means the very end, also when the length is no round number.
        if (name === 'to') value = Math.min(source.length(), Math.max(value >= Number(el('to').max) ? source.length() : value, l.from + gap));
        source.set(l.id, { [name]: value });
    }
    for (const name of ['level', 'from', 'to', 'shift']) {
        const input = el(name);
        input.addEventListener('input', () => change(name, Number(input.value)));
        // Fingers are too wide for hundredths of a second, so every slider has two step buttons.
        for (const [way, sign] of [['less', -1], ['more', 1]]) el(`${name}-${way}`).addEventListener('click', () => change(name, Math.max(Number(input.min), Math.min(Number(input.max), Number(input.value) + sign * Number(input.step)))));
    }
    el('reset').addEventListener('click', () => { if (find(chosen)) source.set(chosen, { level: 0, mute: false, solo: false, from: 0, to: source.length(), shift: 0 }); });
    twice(el('delete'), 'Really delete?', () => { if (find(chosen)) source.remove(chosen); });
    if (source.save) el('save').addEventListener('click', () => source.save(chosen));
    if (source.crop) twice(el('crop'), 'Really shorten all layers?', () => { if (find(chosen)) source.crop(chosen); });
    // Also draws the layers when their screen is opened.
    new ResizeObserver(() => requestAnimationFrame(render)).observe(el('list'));
    return render;
}

/** A second, empty copy of the list for another looper, without what only the app's looper can do. */
export function copyLayerList(prefix, into) {
    const copy = $('layer-all').cloneNode(true);
    for (const item of [copy, ...copy.querySelectorAll('*')]) for (const name of ['id', 'for']) if (item.hasAttribute(name)) item.setAttribute(name, item.getAttribute(name).replace(/^layer/, prefix));
    into.append(copy);
    for (const name of ['save', 'crop']) $(`${prefix}-${name}`).remove();
}

const loop = engine.loop, rate = () => engine.context()?.sampleRate || 48000;
/** The layers of the app's looper, oldest first. */
export const appLayers = () => loop.list.map(l => ({ id: l.id, mute: l.mute, solo: l.solo, level: l.level ? Math.max(SILENT, Math.round(40 * Math.log10(l.level)) / 2) : SILENT, from: l.from / rate(), to: l.to / rate(),
    shift: Math.round(l.shift / rate() * 1000), busy: loop.state === 'overdub' && l === loop.list.at(-1) }));
export const appLoop = () => ({ length: loop.length / rate(), recording: loop.state === 'counting' || loop.state === 'recording' || loop.state === 'overdub' });
let keep = null;
const render = layerList('layer', {
    list: appLayers, length: () => loop.length / rate(), wave: id => ({ values: loop.waves.get(id) || [], step: 1024 / rate() }), fixed: () => loop.state === 'overdub',
    set(id, change) {
        const c = { ...change }, samples = v => Math.min(loop.length, Math.round(v * rate()));
        if ('level' in c) c.level = c.level <= SILENT ? 0 : 10 ** (c.level / 20);
        for (const name of ['from', 'to']) if (name in c) c[name] = samples(c[name]);
        if ('shift' in c) c.shift = Math.round(c.shift * rate() / 1000);
        engine.setLayer(id, c);
    },
    remove: engine.deleteLayer, crop: engine.cropLoop,
    async save(id) { const { audio, rate: r } = await engine.loopAudio(id); await keep?.(audio, r, `Layer ${id}`); }
});
engine.on('layers', render);
export function startLayers(save) { keep = save; }
export const showLayers = render;

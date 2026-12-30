// Functions that run inside the guitar: body microphone, looper and tuner. Shown only when its firmware offers them.
import { guitar } from './app.mjs';
import { SILENT, appLayers, appLoop, copyLayerList, layerList } from './view-layers.mjs';

const $ = id => document.getElementById(id), tunerListeners = new Set();
let channel = null, clock = null, since = 0;

function tell(text, error = false) { $('device-note').textContent = text; $('device-note').hidden = !text; $('device-note').dataset.error = String(error); }
async function send(task) {
    tell('');
    try { await task(); return true; }
    catch (error) {
        // Browsers hide the reason of a refused Bluetooth write.
        tell(error instanceof DOMException ? 'The guitar refused this. Hold the button on its panel for 5 seconds, connect within one minute and accept the pairing. The looper also needs the sound path Onboard EQ.' : error.message, true);
        return false;
    } finally { render(); renderLayers(); }
}

// Layers in the guitar. A slider sends faster than the guitar answers, so only the newest value waits here.
const wanted = new Map(), sending = new Set();
const guitarLayers = () => !channel?.layers || !channel.looper?.length || channel.looper.state === 'record' ? [] : channel.layers.list.map(l => ({ id: l.number, mute: l.mute, solo: l.solo, level: l.level ?? SILENT, from: l.from, to: l.to ?? channel.looper.length,
    shift: l.shift, busy: l.recording, ...wanted.get(l.number) }));
const forGuitar = ({ level, from, to, ...rest }) => ({ ...rest, ...(level === undefined ? {} : { level: level <= SILENT ? null : level }), ...(from === undefined ? {} : { from: Math.round(from * 100) / 100 }), ...(to === undefined ? {} : { to: Math.round(to * 100) / 100 }) });
async function setLayer(id, change) {
    wanted.set(id, { ...wanted.get(id), ...change }); renderLayers();
    if (sending.has(id)) return;
    sending.add(id);
    const link = channel;
    while (wanted.has(id) && link === channel) {
        const now = wanted.get(id), done = await send(() => link.setLayer(id, forGuitar(now)));
        if (link === channel && (!done || wanted.get(id) === now)) wanted.delete(id);
    }
    if (link === channel) sending.delete(id);
    renderLayers();
}
copyLayerList('glayer', $('device-layers'));
$('glayer-busy').textContent = 'This layer is being recorded. Tap “Play” first.';
const drawLayers = layerList('glayer', { list: guitarLayers, length: () => channel?.looper?.length || 1, set: setLayer, remove: id => void send(() => channel.deleteLayer(id)),
    // 32 levels in steps of 3 dB, 0 is silence
    wave: id => ({ values: (channel?.layers?.list.find(l => l.number === id)?.wave || []).map(v => v ? 10 ** ((v - 15) * 3 / 20) : 0), step: (channel?.looper?.length || 1) / 32 }) });
function renderLayers() {
    const offered = Boolean(channel?.info?.layers && channel.layers), count = offered ? channel.layers.list.length : 0;
    $('device-layers').hidden = $('device-copy').hidden = $('loop-g-undo').hidden = !offered;
    $('loop-g-undo').disabled = count < 2 && channel?.looper?.state !== 'overdub'; // A layer is listed when it is finished.
    $('loop-g-copy').disabled = !guitarLayers().length;
    drawLayers();
}

async function copySettings() {
    const mine = appLayers(), its = guitarLayers(), app = appLoop(), length = channel.looper.length, link = channel;
    if (!mine.length) { tell('The app’s looper is empty. Record your layers on the Record screen first.', true); return; }
    if (app.recording || its.some(l => l.busy)) { tell('Finish the recording first.', true); return; }
    // Places in the loop mean the same only in loops of the same length.
    const same = Math.abs(app.length - length) <= 0.2, n = Math.min(mine.length, its.length);
    $('loop-g-copy').disabled = true;
    for (let i = 0; i < n; i++) {
        const { level, mute, solo, shift, from, to } = mine[i], end = to >= app.length ? length : Math.min(to, length);
        if (!await send(() => link.setLayer(its[i].id, forGuitar(same ? { level, mute, solo, shift, from: Math.max(0, Math.min(from, end - 0.05)), to: end } : { level, mute, solo })))) return;
    }
    tell(`Settings copied to ${n === 1 ? '1 layer' : `${n} layers`} in the guitar.${mine.length === its.length ? '' : ` The app has ${mine.length} and the guitar ${its.length}, matched in the order you recorded them.`}${same ? '' : ` The loops are ${app.length.toFixed(1)} s and ${length.toFixed(1)} s long, so start, end and timing were left out.`}`);
}
$('loop-g-copy').addEventListener('click', () => void copySettings());

const LABEL = { clear: 'Empty', stop: 'Stopped', record: 'Recording', play: 'Playing', overdub: 'Recording on top' };
function render() {
    const { info, features, looper } = channel || {};
    $('device-card').hidden = !info;
    for (const listener of tunerListeners) listener('available', Boolean(info?.tuner));
    if (!info) { $('mic-light').hidden = true; return; } // Without a connection its state is unknown.
    $('device-version').textContent = `Firmware ${info.version}`;
    $('device-mic-row').hidden = !info.mic || !features;
    if (features) {
        $('device-mic').checked = features.mic; $('device-mix').disabled = !features.mic; $('device-mute').checked = features.mute;
        $('device-mix').value = String(features.mix ?? -49); $('device-mix-value').textContent = features.mix === null ? 'Off' : `${features.mix} dB`;
        $('mic-light').hidden = !features.mic;
    }
    $('device-looper').hidden = !info.looper || !looper;
    if (looper) {
        const running = ['record', 'play', 'overdub'].includes(looper.state), filled = looper.length > 0;
        const at = clock && looper.state !== 'record' && looper.length ? (looper.position + (performance.now() - since) / 1000) % looper.length : looper.position;
        $('device-loop-info').textContent = `${LABEL[looper.state]} · ${looper.length.toFixed(1)} s${channel.layers && looper.state !== 'record' ? ` · ${channel.layers.free.toFixed(1)} s free for more` : ` of ${looper.capacity.toFixed(0)} s`}`;
        $('device-loop-bar').max = looper.state === 'record' ? looper.capacity : looper.length || 1; $('device-loop-bar').value = looper.state === 'record' ? looper.length : running ? at : 0;
        $('loop-g-record').disabled = running; $('loop-g-play').disabled = !(filled || looper.state === 'record') || looper.state === 'play';
        $('loop-g-overdub').disabled = looper.state !== 'play'; $('loop-g-stop').disabled = !running; $('loop-g-clear').disabled = !filled;
    }
}

function extra(kind, value) {
    if (kind === 'tuner') { for (const listener of tunerListeners) listener('reading', value); return; }
    if (kind === 'looper') { since = performance.now(); clearInterval(clock); clock = ['play', 'overdub'].includes(value.state) ? setInterval(render, 100) : null; }
    render(); if (kind !== 'features') renderLayers();
}

guitar.onLink(next => {
    if (channel) channel.onExtra = null;
    channel = next; clearInterval(clock); clock = null; tell(''); wanted.clear(); sending.clear();
    if (channel) channel.onExtra = extra;
    render(); renderLayers();
});

$('device-mic').addEventListener('change', () => { const on = $('device-mic').checked; void send(() => channel.setFeatures(on ? { mic: true } : { mic: false, mix: null, source: channel.features.source > 1 ? 0 : channel.features.source })); });
$('device-mix').addEventListener('input', () => { const v = Number($('device-mix').value); $('device-mix-value').textContent = v < -48 ? 'Off' : `${v} dB`; });
$('device-mix').addEventListener('change', () => { const v = Number($('device-mix').value); void send(() => channel.setFeatures({ mix: v < -48 ? null : v })); });
$('device-mute').addEventListener('change', () => { const mute = $('device-mute').checked; void send(() => channel.setFeatures({ mute })); });
for (const name of ['record', 'play', 'overdub', 'stop', 'undo', 'clear']) $(`loop-g-${name}`).addEventListener('click', () => {
    if (guitar.mode !== 'eq' && ['play', 'overdub'].includes(name)) { tell('The loop is heard only with the sound path Onboard EQ. Choose it on this screen and apply.', true); return; }
    void send(async () => {
        const { state } = await channel.setLooper(name);
        if (name === 'overdub' && state !== name) throw new Error('The guitar has no room for another layer. Delete one first.'); // Bluetooth gives no reason
    });
});

export const deviceTuner = {
    listen(listener) { tunerListeners.add(listener); listener('available', Boolean(channel?.info?.tuner)); },
    set(on, reference) { return channel?.info?.tuner && channel.features?.tuner !== undefined && (on || channel.features.tuner) ? send(() => channel.setFeatures(on ? { tuner: true, reference } : { tuner: false })) : Promise.resolve(false); }
};

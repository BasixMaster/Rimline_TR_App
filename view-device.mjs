// Functions that run inside the guitar: body microphone, looper and tuner. Shown only when its firmware offers them.
import { guitar } from './app.mjs';
import * as engine from './engine.mjs';
import { prepareLoop } from './loop-send.mjs';
import { span } from './view-library.mjs';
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
    $('device-send').hidden = !channel?.info?.loopLoad || !channel.looper;
    for (const name of ['glayer-all', 'device-library']) $(name)?.toggleAttribute('inert', Boolean(transfer));
    if (transfer) for (const name of ['copy', 'undo']) $(`loop-g-${name}`).disabled = true;
    $('loop-g-form').disabled = Boolean(transfer);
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

// Sending the finished loop. The app does the conversion, the guitar only stores it.
let transfer = null, sure = null;
function askAgain(on) { clearTimeout(sure); sure = on ? setTimeout(() => { askAgain(false); tell(''); }, 6000) : null; $('loop-g-send').textContent = on ? 'Yes, replace it' : 'Send loop to the guitar'; }
async function convert(oneMix, room) {
    const mine = appLayers(), recordings = [];
    if (oneMix) recordings.push(await engine.loopAudio());
    else for (const l of mine) recordings.push(await engine.loopAudio(l.id, true));
    const layers = recordings.map(({ audio }, i) => oneMix ? { audio } : { audio, mute: mine[i].mute, solo: mine[i].solo, level: mine[i].level <= SILENT ? null : mine[i].level, from: mine[i].from, to: mine[i].to, shift: mine[i].shift }), { rate } = recordings[0];
    const loop = prepareLoop(layers, rate);
    return loop.total > room && !oneMix ? prepareLoop(layers, rate, { cut: true }) : loop;
}
async function sendLoop() {
    if (transfer) { transfer.abort(); return; }
    const link = channel, oneMix = $('loop-g-form').value === 'mix', layers = appLayers().length;
    if (!layers || appLoop().recording) { tell(layers ? 'Finish the recording in the app first.' : 'The app’s looper is empty. Record a loop on the Record screen first.', true); return; }
    if (['record', 'overdub'].includes(link.looper.state)) { tell('Finish the recording in the guitar first.', true); return; }
    if (!oneMix && layers > 8) { tell('The guitar holds 8 layers. Send the loop as one mix.', true); return; }
    if (appLoop().length > longest() + 0.005) { tell(`A loop in the guitar can be ${longest().toFixed(0)} s long. This one has ${appLoop().length.toFixed(1)} s. Record a shorter one or crop it on the Record screen.`, true); return; }
    if (link.looper.length && !(channel.library?.current) && !sure) { askAgain(true); tell('The guitar already has a loop. The new one replaces it. If the memory is short, the old one is deleted before the transfer starts.'); return; }
    askAgain(false);
    const mine = transfer = new AbortController(), bar = $('loop-g-send-bar'), began = performance.now();
    $('loop-g-send').textContent = 'Cancel'; bar.hidden = false; bar.value = 0; tell('Preparing the sound…'); render(); renderLayers();
    try {
        await new Promise(resolve => setTimeout(resolve, 30)); // lets the screen show it
        const room = Math.round(link.looper.capacity * 100), loop = await convert(oneMix, room);
        if (loop.total > room) throw new Error(`The loop needs ${(loop.total / 100).toFixed(1)} s of memory and the guitar has ${(room / 100).toFixed(0)} s. ${oneMix ? 'Shorten it first.' : 'Send it as one mix, or delete or trim layers.'}`);
        tell(`Sending ${(loop.total / 100).toFixed(1)} s of sound…`);
        const started = performance.now();
        await link.sendLoop(loop, { replace: true, signal: mine.signal, onProgress: v => {
            bar.value = v; const passed = (performance.now() - started) / 1000, left = passed * (1 - v) / v;
            if (passed > 5 && v > 0.02 && v < 1) tell(`Sending ${(loop.total / 100).toFixed(1)} s of sound. About ${left < 60 ? `${Math.ceil(left / 10) * 10} seconds` : `${Math.ceil(left / 60)} minutes`} left.`);
        } });
        tell(`The loop is in the guitar${loop.layers.length > 1 ? `, with ${loop.layers.length} layers` : ''}. It took ${Math.max(1, Math.round((performance.now() - began) / 1000))} s. ${guitar.mode === 'eq' ? 'Press Play here to hear it at the jack.' : 'Choose the sound path Onboard EQ, apply it and press Play to hear it at the jack.'}`);
    } catch (error) { if (link === channel) tell(error.name === 'AbortError' ? 'Cancelled.' : error instanceof DOMException ? 'The guitar refused the loop. Hold the button on its panel for 5 seconds, connect within one minute and accept the pairing.' : error.message, error.name !== 'AbortError'); }
    finally { if (transfer === mine) { transfer = null; bar.hidden = true; askAgain(false); } render(); renderLayers(); }
}
$('loop-g-send').addEventListener('click', () => void sendLoop());

// Without the memory chip one loop may fill the whole memory.
const longest = () => channel.library?.longest || channel.looper.capacity;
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
        $('device-loop-info').textContent = `${LABEL[looper.state]} · ${looper.length.toFixed(1)} s${channel.layers && looper.state !== 'record' ? ` · ${span(channel.library?.free ?? channel.layers.free)} free for more` : ` of ${longest().toFixed(0)} s`}`;
        $('device-loop-bar').max = looper.state === 'record' ? longest() : looper.length || 1; $('device-loop-bar').value = looper.state === 'record' ? looper.length : running ? at : 0;
        $('loop-g-record').disabled = running; $('loop-g-play').disabled = !(filled || looper.state === 'record') || looper.state === 'play';
        $('loop-g-overdub').disabled = looper.state !== 'play'; $('loop-g-stop').disabled = !running; $('loop-g-clear').disabled = !filled;
        if (transfer) for (const name of ['record', 'play', 'overdub', 'clear']) $(`loop-g-${name}`).disabled = true;
    }
}

function extra(kind, value) {
    if (kind === 'tuner') { for (const listener of tunerListeners) listener('reading', value); return; }
    if (kind === 'looper') { since = performance.now(); clearInterval(clock); clock = ['play', 'overdub'].includes(value.state) ? setInterval(render, 100) : null; }
    if (kind === 'match' || kind === 'measure' || kind === 'load' || kind === 'update' || kind === 'library') return;
    render(); if (kind !== 'features') renderLayers();
}

guitar.onLink(next => {
    if (channel) channel.onExtra = null;
    channel = next; clearInterval(clock); clock = null; tell(''); wanted.clear(); sending.clear(); transfer?.abort(); transfer = null; askAgain(false); $('loop-g-send-bar').hidden = true;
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

// Functions that run inside the guitar: body microphone, looper and tuner. Shown only when its firmware offers them.
import { guitar } from './app.mjs';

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
    } finally { render(); }
}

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
        $('device-loop-info').textContent = `${LABEL[looper.state]} · ${looper.length.toFixed(1)} s of ${looper.capacity.toFixed(0)} s`;
        $('device-loop-bar').max = looper.state === 'record' ? looper.capacity : looper.length || 1; $('device-loop-bar').value = looper.state === 'record' ? looper.length : running ? at : 0;
        $('loop-g-record').disabled = running; $('loop-g-play').disabled = !(filled || looper.state === 'record') || looper.state === 'play';
        $('loop-g-overdub').disabled = looper.state !== 'play'; $('loop-g-stop').disabled = !running; $('loop-g-clear').disabled = !filled;
    }
}

function extra(kind, value) {
    if (kind === 'tuner') { for (const listener of tunerListeners) listener('reading', value); return; }
    if (kind === 'looper') { since = performance.now(); clearInterval(clock); clock = ['play', 'overdub'].includes(value.state) ? setInterval(render, 100) : null; }
    render();
}

guitar.onLink(next => {
    if (channel) channel.onExtra = null;
    channel = next; clearInterval(clock); clock = null; tell('');
    if (channel) channel.onExtra = extra;
    render();
});

$('device-mic').addEventListener('change', () => { const on = $('device-mic').checked; void send(() => channel.setFeatures(on ? { mic: true } : { mic: false, mix: null, source: channel.features.source > 1 ? 0 : channel.features.source })); });
$('device-mix').addEventListener('input', () => { const v = Number($('device-mix').value); $('device-mix-value').textContent = v < -48 ? 'Off' : `${v} dB`; });
$('device-mix').addEventListener('change', () => { const v = Number($('device-mix').value); void send(() => channel.setFeatures({ mix: v < -48 ? null : v })); });
$('device-mute').addEventListener('change', () => { const mute = $('device-mute').checked; void send(() => channel.setFeatures({ mute })); });
for (const name of ['record', 'play', 'overdub', 'stop', 'clear']) $(`loop-g-${name}`).addEventListener('click', () => {
    if (guitar.mode !== 'eq' && ['play', 'overdub'].includes(name)) { tell('The loop is heard only with the sound path Onboard EQ. Choose it on this screen and apply.', true); return; }
    void send(() => channel.setLooper(name));
});

export const deviceTuner = {
    listen(listener) { tunerListeners.add(listener); listener('available', Boolean(channel?.info?.tuner)); },
    set(on, reference) { return channel?.info?.tuner && channel.features?.tuner !== undefined && (on || channel.features.tuner) ? send(() => channel.setFeatures(on ? { tuner: true, reference } : { tuner: false })) : Promise.resolve(false); }
};

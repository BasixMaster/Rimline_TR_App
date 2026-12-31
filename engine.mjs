// Sound in and out of the browser. One dry input feeds the tuner, recorder and looper; TS EQ only shapes what is heard.
import { FREQUENCIES, EQ_Q, NOTCH, AIR, notchHz } from './protocol.mjs';
import { demoPlaying, demoStrings } from './demo-guitar.mjs';

export const DEMO = 'demo';
// Phone processing for calls would cut sustained notes and change the measured sound.
const RAW = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
const events = new EventTarget();
const emit = (type, detail) => events.dispatchEvent(new CustomEvent(type, { detail }));
let ctx, nodes, starting, clicks = null, raw = null, skipped = 0, input = null, take = null, chunks = null, recorded = null, exportWaiting = null, eq = null;
export const loop = { state: 'empty', length: 0, layers: 0, position: 0, list: [], waves: new Map(), closing: false, grid: null };
const options = { eqOn: true, hear: null, volume: 0.8, demoNotes: null, a4: 440 };
const metronome = { on: false, bpm: 90, beats: 4, count: true, volume: 0.6, clean: true };

export const on = (type, handler) => events.addEventListener(type, event => handler(event.detail));
export const context = () => ctx;
export const active = () => Boolean(input);
export const isRecording = () => Boolean(chunks);
export const source = () => input && { id: input.id, label: input.label, processed: input.processed };

async function start() {
    if (!window.AudioContext || !window.AudioWorkletNode) throw new Error('This browser is too old for the sound functions.');
    if (!nodes) starting ??= build().finally(() => { starting = null; });
    await starting;
    if (ctx.state !== 'running') await ctx.resume();
}

async function build() {
    const c = new AudioContext({ latencyHint: 'interactive' });
    await c.audioWorklet.addModule(new URL('./studio-worklet.js', import.meta.url));
    const gain = (value, mono) => { const n = new GainNode(c, { gain: value }); if (mono) { n.channelCount = 1; n.channelCountMode = 'explicit'; } return n; };
    const dry = gain(1, true), live = gain(0), eqIn = gain(1), trim = gain(1), out = gain(options.volume);
    const click = gain(0), tuner = new AnalyserNode(c, { fftSize: 8192 }), meter = new AnalyserNode(c, { fftSize: 2048 }), after = new AnalyserNode(c, { fftSize: 8192, smoothingTimeConstant: 0.75 });
    const studio = new AudioWorkletNode(c, 'rimline-studio', { numberOfInputs: 1, numberOfOutputs: 2, outputChannelCount: [1, 1], channelCount: 1, channelCountMode: 'explicit' });
    // Web Audio gives the Q of a high-pass in dB: −3.01 dB is Butterworth.
    const cut = new BiquadFilterNode(c, { type: 'highpass', frequency: 0, Q: 20 * Math.log10(Math.SQRT1_2) });
    const bands = FREQUENCIES.map(frequency => new BiquadFilterNode(c, { type: 'peaking', frequency, Q: EQ_Q, gain: 0 }));
    const notch = new BiquadFilterNode(c, { type: 'peaking', frequency: 200, Q: NOTCH.q, gain: 0 });
    const air = new BiquadFilterNode(c, { type: 'peaking', frequency: 95, Q: AIR.q, gain: 0 });
    dry.connect(tuner); dry.connect(meter); dry.connect(studio); dry.connect(live).connect(eqIn); studio.connect(eqIn); studio.connect(click, 1); click.connect(out);
    [eqIn, cut, ...bands, notch, air, trim, after].reduce((a, b) => a.connect(b));
    after.connect(out).connect(c.destination);
    studio.port.onmessage = event => message(event.data);
    studio.onprocessorerror = () => emit('error', new Error('The sound engine stopped. Reload the page.'));
    ctx = c; nodes = { click, dry, live, eqIn, trim, out, tuner, meter, after, studio, cut, bands, notch, air };
    shape(); tellMetronome();
}

function message(m) {
    if (m.type === 'audio') chunks?.push(m.audio);
    else if (m.type === 'record-skip') skipped = m.samples;
    else if (m.type === 'recorded') { const audio = join(chunks || []), done = recorded, skip = skipped; chunks = null; recorded = null; skipped = 0; void withoutClick(audio, m.clicks, m.began, skip).then(r => done?.(r.audio.slice(skip), r.found)); }
    else if (m.type === 'beat') { const late = 1000 * (ctx.outputLatency || ctx.baseLatency || 0); setTimeout(() => emit('beat', m), late); }
    else if (m.type === 'raw-start') raw = [];
    else if (m.type === 'raw') raw?.push(m.audio);
    else if (m.type === 'raw-end') { const parts = raw || []; raw = null; void cleanLayer(join(parts), m); }
    else if (m.type === 'loop') { Object.assign(loop, { state: m.state, length: m.length, layers: m.layers, position: m.position, closing: m.closing, grid: m.grid }); if (m.state === 'empty' || m.state === 'counting' || m.state === 'recording') { loop.list = []; loop.waves.clear(); } else if (m.list) loop.list = m.list; emit('loop', loop); if (m.list || !loop.list.length) emit('layers', loop); }
    else if (m.type === 'layer-wave') { loop.waves.set(m.id, m.bins); emit('layers', loop); }
    else if (m.type === 'loop-audio') { exportWaiting?.(m.audio); exportWaiting = null; }
}

// Taking the click out of what a microphone heard. What was learned about its sound serves the next layer too, as long as devices and volumes stay the same.
const hearsClick = () => metronome.on && metronome.clean && Boolean(input) && input.id !== DEMO;
let worker = null, queue = Promise.resolve();
function withoutClick(audio, played, began, quiet) {
    const same = { audio, found: false }, key = `${input?.id} ${options.volume} ${metronome.volume}`;
    if (!input || input.id === DEMO || !metronome.clean || !played?.length || !audio.length) return Promise.resolve(same);
    const run = queue.then(() => new Promise(resolve => {
        worker ??= new Worker(new URL('./click.mjs', import.meta.url), { type: 'module' });
        const known = clicks?.key === key ? clicks : null, copy = audio.slice();
        worker.onmessage = ({ data }) => { if (data.found) clicks = { key, began, learned: data.learned }; resolve(data); };
        worker.onerror = event => { event.preventDefault?.(); worker.terminate(); worker = null; resolve(same); };
        worker.postMessage({ audio: copy, rate: ctx.sampleRate, clicks: played, quiet, known: known?.learned, since: known ? (began - known.began) / ctx.sampleRate : 0 }, [copy.buffer]);
    }));
    queue = run; return run;
}
async function cleanLayer(audio, m) {
    const { audio: clean, found } = await withoutClick(audio, m.clicks, m.began, m.first ? Math.max(0, m.start) : 0);
    if (!found) return;
    const data = new Float32Array(m.length), { length, fade } = m;
    if (m.first) for (let q = Math.max(0, -m.start); q < length && m.start + q < clean.length; q++) data[q] = clean[m.start + q] * Math.min(1, q / fade, (length - 1 - q) / fade);
    else for (let i = 0; i < clean.length; i++) data[(((m.position + i - m.shift) % length) + length) % length] += clean[i] * Math.min(1, (i + 1) / fade);
    const bins = []; data.forEach((v, i) => { bins[i >> 10] = Math.max(bins[i >> 10] || 0, Math.abs(v)); });
    if (loop.length === length && loop.list.some(l => l.id === m.id)) loop.waves.set(m.id, bins);
    nodes.studio.port.postMessage({ type: 'layer-data', id: m.id, data }, [data.buffer]); emit('layers', loop); emit('cleaned', m.id);
}

function tellMetronome() {
    if (!nodes) return;
    const { on: running, bpm, beats, count, volume } = metronome;
    nodes.click.gain.setTargetAtTime(running ? volume ** 2 : 0, ctx.currentTime, 0.005);
    // The click can only be learned well while it is heard alone, so a microphone always gets the counted bar.
    nodes.studio.port.postMessage({ type: 'metronome', on: running, bpm, beats, count: count || hearsClick() });
}
/** Starts, stops or changes the metronome: {on, bpm, beats (in a bar, 1: no accent), count (one bar before recording), volume, clean}. */
export async function setMetronome(change) { Object.assign(metronome, change); if (metronome.on) await start(); tellMetronome(); emit('metronome', metronome); }
export const removesClick = hearsClick;

function join(parts) {
    const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) { all.set(part, at); at += part.length; }
    return all;
}

function shape() {
    if (!nodes || !eq) return;
    const now = ctx.currentTime, set = (param, value) => param.setTargetAtTime(value, now, 0.015), used = options.eqOn;
    set(nodes.cut.frequency, used ? eq.lowCut : 0);
    nodes.bands.forEach((node, i) => set(node.gain, used ? eq.bands[i] : 0));
    if (eq.notch) set(nodes.notch.frequency, notchHz(eq.notch));
    set(nodes.notch.gain, used && eq.notch ? eq.notchDepth : 0);
    if (eq.airNotch) set(nodes.air.frequency, eq.airNotch);
    set(nodes.air.gain, used && eq.airNotch ? eq.airDepth : 0);
    set(nodes.trim.gain, used ? 10 ** (eq.trim / 20) * (eq.invert ? -1 : 1) : 1);
}

function hearing() {
    // A live microphone through the loudspeaker howls, so it starts silent. The demo starts audible.
    const audible = options.hear ?? input?.id === DEMO;
    nodes?.live.gain.setTargetAtTime(audible && input ? 1 : 0, ctx.currentTime, 0.01);
    return audible;
}

export function setEq(settings) { eq = settings; shape(); }
export function setEqOn(value) { options.eqOn = value; shape(); }
export function setHear(value) { options.hear = value; return hearing(); }
export function setVolume(value) { options.volume = value; nodes?.out.gain.setTargetAtTime(value, ctx.currentTime, 0.01); }
export const hears = () => options.hear ?? input?.id === DEMO;

export async function inputs() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
        .map((d, i) => ({ id: d.deviceId, label: d.label || `Audio input ${i + 1}` }));
}

// Chrome tells in the message whether the page, the system or a closed prompt refused.
const blocked = text => /system/i.test(text) ? 'The phone or PC blocks the microphone for this browser. Android: Settings, Apps, Chrome, Permissions, Microphone. Windows: Settings, Privacy & security, Microphone.'
    : /dismissed/i.test(text) ? 'The microphone was not allowed. Try again and choose Allow.'
    : 'Chrome or the phone blocks the microphone. Check in this order. 1. Chrome menu ⋮, Settings, Site settings, Microphone: on, and this page not blocked. 2. Android settings, Apps, Chrome, Permissions, Microphone: allowed. On a PC, use the icon left of the web address. Then reload the page and try again.';
export const denied = (error, id) => new Error(error.name === 'NotAllowedError' ? blocked(error.message || '')
    : ['NotFoundError', 'OverconstrainedError'].includes(error.name) ? (id ? 'This audio input is not available. Choose another one.' : 'No microphone was found. Connect one, or check that it is switched on in the sound settings.')
    : error.name === 'NotReadableError' ? 'Another program is using this audio input.' : error.message || 'The audio input could not be opened.');

async function open(id) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This page needs HTTPS or localhost to use a microphone.');
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...RAW, ...(id ? { deviceId: { exact: id } } : {}) } });
        const track = stream.getAudioTracks()[0], set = track.getSettings?.() || {};
        return { stream, track, label: track.label || 'Microphone', delay: set.latency || 0, processed: Boolean(set.echoCancellation || set.noiseSuppression || set.autoGainControl) };
    } catch (error) { throw denied(error, id); }
}

// Recorded steel strings, arranged by tools/demo-song/render.py. The file holds a little of the loop's end before it
// and of its start after it, so the cut is clean however many samples a browser adds while decoding.
const SONG = { file: './demo-song.mp3', rate: 48000, lead: 0.25, seconds: 17.28 };
let song = null, songLoading = null;
/** The demo playing at 48 kHz, or the calculated one if the file can't be loaded. */
export async function demoSong() {
    songLoading ??= (async () => {
        const response = await fetch(new URL(SONG.file, import.meta.url));
        if (!response.ok) throw new Error('The demo sound could not be loaded.');
        const all = (await new OfflineAudioContext(1, 1, SONG.rate).decodeAudioData(await response.arrayBuffer())).getChannelData(0), from = Math.round(SONG.lead * SONG.rate);
        const part = all.slice(from, from + Math.round(SONG.seconds * SONG.rate));
        if (part.length < Math.round(SONG.seconds * SONG.rate)) throw new Error('The demo sound is incomplete.');
        song = part;
    })().catch(() => { songLoading = null; });
    await songLoading;
    return song || demoPlaying(SONG.rate);
}

function demoNode() {
    const recorded = !options.demoNotes && song, sampleRate = recorded ? SONG.rate : ctx.sampleRate;
    const audio = options.demoNotes ? demoStrings(ctx.sampleRate, options.demoNotes, options.a4) : song || demoPlaying(ctx.sampleRate);
    const buffer = new AudioBuffer({ length: audio.length, sampleRate });
    buffer.copyToChannel(audio, 0);
    const node = new AudioBufferSourceNode(ctx, { buffer, loop: true });
    node.start();
    return node;
}

let request = 0;
export async function startInput(id) {
    const mine = ++request;
    await start();
    const opened = id === DEMO ? await demoSong() && null : await open(id);
    if (mine !== request) { opened?.stream.getTracks().forEach(t => t.stop()); return; }
    release();
    if (!opened) input = { id, label: 'Demo guitar', node: demoNode(), delay: 0 };
    else {
        input = { id, ...opened, node: new MediaStreamAudioSourceNode(ctx, { mediaStream: opened.stream }) };
        opened.track.addEventListener('ended', () => { if (input?.track === opened.track) { stopInput(); emit('error', new Error('The audio input was disconnected.')); } });
    }
    input.node.connect(nodes.dry); hearing(); tellMetronome(); emit('input', source());
}

function release() {
    if (!input) return;
    input.node.disconnect();
    if (input.id === DEMO) input.node.stop(); else input.stream.getTracks().forEach(t => t.stop());
    input = null;
}

export function stopInput() { request++; release(); emit('input', null); }

/** The tuner lets the demo guitar play single open strings; other screens use the picking. */
export function setDemo(notes, a4 = 440) {
    if (String(notes) === String(options.demoNotes) && a4 === options.a4) return;
    options.demoNotes = notes; options.a4 = a4;
    if (input?.id !== DEMO || chunks || ['counting', 'recording', 'overdub'].includes(loop.state)) return;
    input.node.disconnect(); input.node.stop(); input.node = demoNode(); input.node.connect(nodes.dry);
}

const scratch = new Float32Array(8192), short = new Float32Array(2048);
export function tunerSamples() { if (!input) return null; nodes.tuner.getFloatTimeDomainData(scratch); return scratch; }
export function inputPeak() {
    if (!input) return null;
    nodes.meter.getFloatTimeDomainData(short);
    let top = 0;
    for (const v of short) top = Math.max(top, Math.abs(v));
    return top;
}
let bins;
export function outputSpectrum() {
    if (!nodes) return null;
    bins ??= new Float32Array(nodes.after.frequencyBinCount);
    nodes.after.getFloatFrequencyData(bins);
    return { bins, binHz: ctx.sampleRate / nodes.after.fftSize };
}

/** count: with the metronome's counted bar before it. */
export function startRecording({ count = false, extraMs = 0 } = {}) {
    if (!input) throw new Error('Start a sound source first.');
    if (chunks || recorded) throw new Error('A recording is already running.');
    if (!count && metronome.on) void setMetronome({ on: false }); // percussion learns from the guitar alone
    chunks = []; skipped = 0; nodes.studio.port.postMessage({ type: 'record', count, delay: delay(extraMs), clean: hearsClick() });
}
export function stopRecording() {
    if (!chunks) return Promise.resolve(null);
    return new Promise(resolve => { recorded = (audio, clean) => resolve({ audio, rate: ctx.sampleRate, clean }); nodes.studio.port.postMessage({ type: 'record-stop' }); });
}
export const recordedSoFar = () => ({ audio: join(chunks || []), rate: ctx.sampleRate });
export const playing = () => take?.id ?? null;
/** Below zero while the metronome counts. */
export const recordedSeconds = () => chunks ? (chunks.reduce((n, c) => n + c.length, 0) - skipped) / ctx.sampleRate : 0;

export const roundTrip = () => ctx ? (ctx.outputLatency || ctx.baseLatency || 0) + ctx.baseLatency + (input?.delay || 0) : 0;
const delay = extraMs => Math.round(Math.max(0, (input.id === DEMO ? 0 : roundTrip()) + extraMs / 1000) * ctx.sampleRate);
export function loopCommand(type, extraMs = 0) {
    if (!nodes) return;
    if ((type === 'loop-record' || type === 'loop-overdub') && !input) throw new Error('Start a sound source first.');
    if (type === 'loop-overdub') {
        const buffer = new Float32Array(loop.length);
        nodes.studio.port.postMessage({ type, buffer, shift: delay(extraMs), clean: hearsClick() }, [buffer.buffer]);
    } else nodes.studio.port.postMessage({ type, ...(type === 'loop-record' && { delay: delay(extraMs), clean: hearsClick() }) });
}
/** Changes one layer: level, mute, solo, from, to and shift, the last three in samples. */
export const setLayer = (id, change) => nodes?.studio.port.postMessage({ type: 'layer-set', id, ...change });
export const deleteLayer = id => nodes?.studio.port.postMessage({ type: 'layer-delete', id });
export const cropLoop = id => nodes?.studio.port.postMessage({ type: 'loop-crop', id });
/** The mix, or one layer. raw: without its trim and timing. */
export function loopAudio(id, raw = false) {
    return new Promise(resolve => { exportWaiting = audio => resolve({ audio, rate: ctx.sampleRate }); nodes.studio.port.postMessage({ type: 'loop-export', id, raw }); });
}

export async function play(audio, rate, { repeat = false, speed = 1, id = null } = {}) {
    await start(); stopPlay();
    const buffer = new AudioBuffer({ length: audio.length, sampleRate: rate });
    buffer.copyToChannel(audio, 0);
    const node = new AudioBufferSourceNode(ctx, { buffer, loop: repeat, playbackRate: speed });
    node.connect(nodes.eqIn); node.start();
    take = { node, id };
    node.onended = () => { if (take?.node === node) { take = null; emit('play', null); } };
    emit('play', id);
}
export function setRepeat(value) { if (take) take.node.loop = value; }
export function stopPlay() { if (!take) return; const { node } = take; take = null; node.stop(); node.disconnect(); emit('play', null); }

let tone = null;
export async function referenceTone(hz) {
    await start();
    tone?.stop(ctx.currentTime + 0.05); tone = null;
    if (!hz) return;
    const node = new OscillatorNode(ctx, { type: 'triangle', frequency: hz }), level = new GainNode(ctx, { gain: 0 });
    node.connect(level).connect(nodes.out);
    level.gain.setTargetAtTime(0.35, ctx.currentTime, 0.02); level.gain.setTargetAtTime(0, ctx.currentTime + 1.6, 0.25);
    node.start(); node.stop(ctx.currentTime + 3); tone = node;
    node.onended = () => { level.disconnect(); if (tone === node) tone = null; };
}

/** Records one input for a fixed time without changing the main sound source. Used by Auto-EQ. */
export async function capture(id, seconds, onProgress, signal) {
    await start(); if (metronome.on) await setMetronome({ on: false });
    const { stream, processed } = await open(id);
    const node = new MediaStreamAudioSourceNode(ctx, { mediaStream: stream });
    const studio = new AudioWorkletNode(ctx, 'rimline-studio', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    const parts = [];
    let count = 0;
    try {
        return await new Promise((resolve, reject) => {
            const stop = () => reject(new DOMException('Stopped.', 'AbortError'));
            if (signal?.aborted) return stop();
            signal?.addEventListener('abort', stop, { once: true });
            stream.getAudioTracks()[0].addEventListener('ended', () => reject(new Error('The audio input was disconnected.')));
            studio.port.onmessage = ({ data }) => {
                if (data.type !== 'audio' || count >= seconds * ctx.sampleRate) return; // Late blocks must not report progress after the end.
                parts.push(data.audio); count += data.audio.length;
                let level = 0;
                for (const v of data.audio) level = Math.max(level, Math.abs(v));
                onProgress?.(Math.min(1, count / (seconds * ctx.sampleRate)), level);
                if (count >= seconds * ctx.sampleRate) resolve({ audio: join(parts), rate: ctx.sampleRate, processed });
            };
            studio.port.postMessage({ type: 'record' });
            // The output of this second recorder is silent, but the browser only runs nodes that lead to an output.
            node.connect(studio).connect(ctx.destination);
        });
    } finally { studio.port.postMessage({ type: 'record-stop' }); node.disconnect(); studio.disconnect(); stream.getTracks().forEach(t => t.stop()); }
}

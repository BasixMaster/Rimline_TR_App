// The screen "My guitar's sound": measures any guitar with a microphone, keeps the result and compares two guitars.
import { FIT_GRID, encodeWav, hzToMidi, noteName } from './dsp.mjs';
import { TAP_GRID, audible, compareBands, difference, doubts, measureKnocks, measurePlaying, readProfiles, writeProfiles } from './profile.mjs';
import { demoTaps } from './demo-guitar.mjs';
import { DEMO_ROOM_SOUND, SILENT, cancelMeasuring, record, say } from './view-autoeq.mjs';
import { deleteProfile, listProfiles, saveProfile } from './takes.mjs';
import { twice } from './view-layers.mjs';
import { fillInputs } from './view-sound.mjs';

const $ = id => document.getElementById(id), NS = 'http://www.w3.org/2000/svg';
const fresh = { knocks: null, playing: null }; // {result, audio, rate, demo, processed}
let profiles = [];
const signed = v => `${v > 0 ? '+' : ''}${v.toFixed(1)}`.replace('-', '−'), note = hz => `${Math.round(hz)} Hz, near ${noteName(Math.round(hzToMidi(hz)))}`;
const make = (type, text, className) => { const el = document.createElement(type); if (text !== undefined) el.textContent = text; if (className) el.className = className; return el; };
const button = (text, action) => { const b = make('button', text); b.type = 'button'; if (action) b.addEventListener('click', action); return b; };
const fileName = text => text.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'guitar';
function download(blob, name) { const link = make('a'); link.href = URL.createObjectURL(blob); link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 30000); }

// Measuring
const KINDS = {
    knocks: { seconds: 14, demo: async rate => demoTaps(rate), hint: t => t < 1 ? 'Listening …' : 'Knock about once per second.', work: (audio, rate) => measureKnocks(audio, rate),
        done: r => `${r.knocks} knocks used. The body rings most at ${note(r.peaks[0].hz)}.` },
    playing: { seconds: SILENT + 30, demo: DEMO_ROOM_SOUND, hint: t => t < SILENT ? 'Stay silent. The app listens to the room.' : 'Now play, all over the neck.',
        work(audio, rate, own) { const start = own ? Math.round((SILENT + 0.3) * rate) : 0; return measurePlaying(audio.subarray(start), rate, own ? audio.subarray(0, Math.round((SILENT - 0.3) * rate)) : null); }, done: r => `${r.seconds} s of playing measured.` }
};
function take(kind, { audio, rate, demo = false, processed = false }, own) {
    try {
        const result = KINDS[kind].work(audio, rate, own && !demo);
        fresh[kind] = { result, audio, rate, demo, processed };
        say(`profile-${kind}`, `${demo ? 'Demo guitar. ' : ''}${KINDS[kind].done(result)}${processed ? ' This device filters the microphone for phone calls, so the result is less accurate.' : ''}`);
    } catch (error) { fresh[kind] = null; say(`profile-${kind}`, error.message, true); }
    ready();
}
function ready() {
    for (const kind of Object.keys(KINDS)) $(`profile-${kind}-wav`).hidden = !fresh[kind] || fresh[kind].demo || fresh[kind].file;
    $('profile-save').disabled = !fresh.knocks && !fresh.playing;
}
for (const kind of Object.keys(KINDS)) {
    $(`profile-${kind}-run`).addEventListener('click', async () => {
        const [result] = await record([`profile-${kind}`], [$('profile-source').value], KINDS[kind].seconds, [KINDS[kind].demo], `profile-${kind}-run`, KINDS[kind].hint) || [];
        if (result) take(kind, result, true);
        void sources();
    });
    $(`profile-${kind}-wav`).addEventListener('click', () => { const { audio, rate } = fresh[kind]; download(new Blob([encodeWav(audio, rate)], { type: 'audio/wav' }), `${fileName($('profile-name').value)}-${kind}.wav`); });
    $(`profile-${kind}-file`).addEventListener('change', async event => {
        const file = event.target.files[0]; event.target.value = '';
        if (!file) return;
        say(`profile-${kind}`, 'Reading the file …');
        try {
            if (file.size > 1e8) throw new Error('This file is too large. Two minutes are enough.');
            const sound = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await file.arrayBuffer()).catch(() => { throw new Error('This file can’t be read. Use a WAV file.'); });
            const length = Math.min(sound.length, 120 * sound.sampleRate), audio = new Float32Array(length);
            for (let c = 0; c < sound.numberOfChannels; c++) { const one = sound.getChannelData(c); for (let i = 0; i < length; i++) audio[i] += one[i] / sound.numberOfChannels; }
            take(kind, { audio, rate: sound.sampleRate }, false);
            if (fresh[kind]) { fresh[kind].file = true; ready(); }
        } catch (error) { fresh[kind] = null; say(`profile-${kind}`, error.message, true); ready(); }
    });
}

$('profile-save').addEventListener('click', async () => {
    const name = $('profile-name').value.trim(), used = [fresh.knocks, fresh.playing].filter(Boolean);
    if (!name) { say('profile-save', 'Give the guitar a name first.', true); $('profile-name').focus(); return; }
    if (used.some(u => u.demo) && used.some(u => !u.demo)) { say('profile-save', 'One recording is from the demo guitar and one is real. Record both the same way.', true); return; }
    const profile = { name, date: Date.now(), microphone: $('profile-microphone').value.trim(), distance: Number($('profile-distance').value), note: $('profile-note').value.trim(), processed: used.some(u => u.processed), demo: used[0].demo, playing: fresh.playing?.result || null, knocks: fresh.knocks?.result || null };
    if (!await keep([profile])) return;
    fresh.knocks = fresh.playing = null; $('profile-name').value = $('profile-note').value = '';
    for (const kind of Object.keys(KINDS)) say(`profile-${kind}`, '');
    ready(); say('profile-save', `${name} is saved.`);
});
async function keep(list) {
    try { for (const profile of list) await saveProfile(profile); await navigator.storage?.persist?.(); await load(); return true; }
    catch { say('profile-save', 'This browser could not save the profile. Private windows don’t keep any.', true); return false; }
}

// Saved guitars
async function load() {
    try { profiles = await listProfiles(); } catch { profiles = []; say('profile-list', 'This browser does not keep profiles in private mode.', true); }
    draw();
}
const day = date => new Date(date).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
function draw() {
    $('profile-all').disabled = !profiles.length;
    $('profile-items').replaceChildren(...(profiles.length ? profiles.map(p => {
        const li = make('li'), head = make('div', undefined, 'take-head'), name = make('input'), row = make('div', undefined, 'actions'), remove = button('Delete');
        name.value = p.name; name.maxLength = 40; name.setAttribute('aria-label', 'Name');
        name.addEventListener('change', async () => { const old = p.name; p.name = name.value.trim() || old; name.value = p.name; await saveProfile(p).catch(() => say('profile-list', 'The new name was not saved.', true)); choices(); compare(); });
        head.append(name, make('span', day(p.date)));
        twice(remove, 'Really delete?', async () => { await deleteProfile(p.id); await load(); });
        row.append(button('Save file', () => save([p], p.name)), remove);
        li.append(head, make('p', [p.demo && 'Demo guitar', p.knocks && `${p.knocks.knocks} knocks`, p.playing && `${p.playing.seconds} s playing`, p.microphone, `${p.distance} cm`, p.note].filter(Boolean).join(' · '), 'hint'), row);
        return li;
    }) : [make('li', 'No guitars saved yet.', 'hint')]));
    choices(); compare();
}
const save = (list, name) => download(new Blob([writeProfiles(list)], { type: 'application/json' }), `${fileName(name)}-sound-profile.json`);
$('profile-all').addEventListener('click', () => save(profiles, 'all-guitars'));
$('profile-open').addEventListener('change', async event => {
    const files = [...event.target.files]; event.target.value = '';
    try {
        const found = [];
        for (const file of files) { if (file.size > 5e6) throw new Error('This is not a sound profile of this app, or it is damaged.'); found.push(...readProfiles(await file.text())); }
        const fresh = found.filter(f => !profiles.some(p => p.name === f.name && p.date === f.date));
        if (await keep(fresh)) say('profile-list', fresh.length ? `Added: ${fresh.map(f => f.name).join(', ')}.` : 'These guitars are already in the list.');
    } catch (error) { say('profile-list', error.message, true); }
});

// Comparing
function choices() {
    const [one, two] = [$('profile-one'), $('profile-two')], before = [one.value, two.value], option = p => new Option(`${p.name} · ${day(p.date)}`, String(p.id));
    one.replaceChildren(...profiles.map(option)); two.replaceChildren(new Option('No second guitar', ''), ...profiles.map(option));
    const has = id => profiles.some(p => String(p.id) === id);
    one.value = has(before[0]) ? before[0] : String(profiles[0]?.id ?? '');
    two.value = has(before[1]) && before[1] !== one.value ? before[1] : String(profiles.find(p => String(p.id) !== one.value)?.id ?? '');
}
for (const id of ['profile-one', 'profile-two']) $(id).addEventListener('change', compare);

/** Draws one or two curves over a logarithmic frequency axis. Returns nothing; the text below it follows the finger. */
function chart(id, grid, curves, { ticks, top, span }) {
    const svg = $(id), from = grid[0], width = Math.log(grid.at(-1) / from), x = f => 46 + 580 * Math.log(f / from) / width, y = v => 14 + 206 * (top - Math.max(top - span, Math.min(top, v))) / span;
    const add = (type, attributes, text) => { const el = document.createElementNS(NS, type); for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v); if (text !== undefined) el.textContent = text; svg.append(el); return el; };
    svg.replaceChildren();
    for (let v = top; v >= top - span; v -= 10) { add('line', { x1: 46, x2: 626, y1: y(v), y2: y(v) }); add('text', { x: 40, y: y(v) + 5, 'text-anchor': 'end' }, String(v).replace('-', '−')); }
    for (const f of ticks) add('text', { x: Math.min(x(f), 626), y: 246, 'text-anchor': f === grid.at(-1) || x(f) > 610 ? 'end' : 'middle' }, f < 1000 ? `${f} Hz` : `${f / 1000} kHz`);
    curves.forEach(({ values }, k) => { let pen = false; add('path', { class: ['mic', 'pickup'][k], d: values.map((v, i) => { if (v === null) { pen = false; return ''; } const step = `${pen ? 'L' : 'M'}${x(grid[i]).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; return step; }).join('') }); });
    const cross = add('line', { class: 'cross', y1: 14, y2: 220, x1: -9, x2: -9 }), tip = $(`${id}-tip`);
    tip.textContent = 'Touch the curve to read values.';
    svg.onpointermove = event => {
        const box = svg.getBoundingClientRect(), at = (event.clientX - box.left) / box.width * 640, i = grid.reduce((best, f, k) => Math.abs(x(f) - at) < Math.abs(x(grid[best]) - at) ? k : best, 0);
        cross.setAttribute('x1', x(grid[i])); cross.setAttribute('x2', x(grid[i]));
        tip.textContent = `${Math.round(grid[i])} Hz: ${curves.filter(c => c.values.some(v => v !== null)).map(c => `${c.name} ${c.values[i] === null ? 'below the room noise' : `${signed(c.values[i])} dB`}`).join(', ')}`;
    };
}
const table = (id, head, rows) => $(id).replaceChildren(...[head, ...rows].map((cells, r) => { const tr = make('tr'); tr.append(...cells.map((text, c) => { const cell = make(r && c ? 'td' : 'th', text); if (!r || !c) cell.scope = r ? 'row' : 'col'; return cell; })); return tr; }));

function compare() {
    const a = profiles.find(p => String(p.id) === $('profile-one').value), b = profiles.find(p => String(p.id) === $('profile-two').value && p !== a), both = [a, b].filter(Boolean);
    $('profile-compare').hidden = !a;
    if (!a) return;
    for (const [i, id] of [['0', 'one'], ['1', 'two']]) for (const key of document.querySelectorAll(`[data-key=${id}]`)) { key.hidden = !both[i]; key.textContent = both[i]?.name || ''; }
    const why = b ? doubts(a, b) : [];
    say('profile-doubt', why.length ? `Compare with care: ${why.join(', and ')}.` : '');

    const played = both.filter(p => p.playing), pair = b && played.length === 2;
    $('profile-played').hidden = !played.length;
    let text = '', bands = null;
    if (played.length) {
        const level = p => { const ok = audible(p.playing), used = p.playing.db.filter((_, i) => ok[i]); return used.reduce((s, v) => s + v, 0) / (used.length || 1); };
        let shift = played.map(level);
        if (pair) try {
            const d = difference(a.playing, b.playing); shift = [shift[0], shift[0] + d.offset]; bands = compareBands(a.playing, b.playing);
            const more = bands.filter(r => r.sure && r.db > 0), less = bands.filter(r => r.sure && r.db < 0), words = list => list.map(r => `${r.name.toLowerCase()} (${signed(r.db)} dB)`).join(', ');
            text = more.length || less.length ? `Compared with ${a.name}, ${b.name} has ${[more.length && `more ${words(more)}`, less.length && `less ${words(less)}`].filter(Boolean).join(' and ')}.` : `${a.name} and ${b.name} sound about the same in balance. No range differs by more than chance.`;
        } catch (error) { text = error.message; }
        const curves = played.map((p, k) => { const ok = audible(p.playing); return { name: p.name, values: p.playing.db.map((v, i) => ok[i] ? v - shift[k] : null) }; }), seen = curves.flatMap(c => c.values.filter(v => v !== null)), highest = Math.ceil(Math.max(...seen) / 10) * 10, lowest = Math.floor(Math.min(...seen) / 10) * 10;
        // A curve keeps its colour, also when only the second guitar was played.
        if (played[0] === b) curves.unshift({ name: a.name, values: FIT_GRID.map(() => null) });
        chart('profile-chart', FIT_GRID, curves, { ticks: [100, 250, 630, 1600, 4000], top: highest, span: Math.max(40, Math.min(80, highest - lowest)) });
    }
    $('profile-words').textContent = b && !pair && played.length ? `Only ${played[0].name} has a playing recording.` : text;
    $('profile-bands').parentElement.hidden = !bands;
    if (bands) table('profile-bands', ['Range', 'Difference', 'Chance'], bands.map(r => [`${r.name}, ${r.from} to ${r.to} Hz`, r.db === null ? 'Too quiet' : `${signed(r.db)} dB`, `±${r.limit.toFixed(1)} dB`]));

    const knocked = both.filter(p => p.knocks);
    $('profile-knocked').hidden = !knocked.length;
    if (!knocked.length) return;
    chart('profile-body', TAP_GRID, both.map(p => ({ name: p.name, values: p.knocks?.db || TAP_GRID.map(() => null) })), { ticks: [60, 100, 200, 300, 600], top: 0, span: 40 });
    table('profile-peaks', ['Resonance', ...knocked.map(p => p.name)], Array.from({ length: Math.max(...knocked.map(p => p.knocks.peaks.length)) }, (_, i) => [i ? `${i + 1}.` : 'Strongest', ...knocked.map(p => { const k = p.knocks.peaks[i]; return k ? `${note(k.hz)}${k.db < -0.05 ? ` (${signed(k.db)} dB)` : ''}` : '–'; })]));
}

const sources = () => fillInputs($('profile-source'), [['', 'Microphone (standard)'], ['demo', 'Demo guitar']]);
navigator.mediaDevices?.addEventListener?.('devicechange', () => void sources());
navigator.userAgentData?.getHighEntropyValues?.(['model']).then(({ model }) => { if (model && !$('profile-microphone').value) $('profile-microphone').value = model.slice(0, 40); }).catch(() => { /* Can be typed in. */ });
ready();
export function showProfile(on) { if (on) { void sources(); void load(); } else cancelMeasuring(); }

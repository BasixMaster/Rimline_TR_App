// Loops that the guitar keeps when it is switched off. The guitar knows only numbers, so their names are kept in this browser, by the id that the guitar gives every saved loop.
import { guitar } from './app.mjs';
import { twice } from './view-layers.mjs';
import { refusal } from './view-match.mjs';

const $ = id => document.getElementById(id), KEY = 'rimline-tr-loop-names';
let channel = null, working = false, chosen = 0, names = {};
try { const stored = JSON.parse(localStorage.getItem(KEY)); if (stored && typeof stored === 'object') names = stored; } catch { /* Without names the loops show their numbers. */ }

const nameOf = loop => (loop.id && typeof names[loop.id] === 'string' && names[loop.id]) || `Loop ${loop.number}`;
function name(loop, text) {
    if (!loop?.id) return;
    delete names[loop.id]; // the newest is last
    if (text && text !== `Loop ${loop.number}`) names[loop.id] = text;
    names = Object.fromEntries(Object.entries(names).slice(-300));
    try { localStorage.setItem(KEY, JSON.stringify(names)); } catch { /* Lasts for this visit only. */ }
}
/** Seconds as people say them. */
export const span = s => s < 120 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min`;
const find = number => channel?.library?.loops.find(l => l.number === number);
function tell(text, error = false) { $('library-note').textContent = text; $('library-note').hidden = !text; $('library-note').dataset.error = String(error); }

function render() {
    const shelf = channel?.info?.library ? channel.library : null, list = $('library-list'), looper = channel?.looper;
    $('device-library').hidden = !shelf;
    if (!shelf) return;
    const { loops, current, places, free } = shelf, busy = working || shelf.busy, recording = ['record', 'overdub'].includes(looper?.state), was = chosen;
    if (!find(chosen)) chosen = current || loops[0]?.number || 0;
    $('library-info').textContent = `${loops.length} of ${places} places used · ${span(free)} of memory free`;
    const texts = loops.map(l => `${nameOf(l)}${l.length ? ` · ${l.length.toFixed(1)} s · ${l.layers === 1 ? '1 layer' : `${l.layers} layers`}` : ''}${l.number === current ? ' · in the looper' : ''}`);
    // An open list must not be rebuilt under the finger.
    if (JSON.stringify(texts) !== list.dataset.texts || [...list.options].some((o, i) => Number(o.value) !== loops[i]?.number)) {
        list.replaceChildren(...loops.map((l, i) => new Option(texts[i], String(l.number)))); list.dataset.texts = JSON.stringify(texts);
    }
    list.value = String(chosen); $('library-row').hidden = !loops.length;
    if (chosen !== was) $('library-name').value = chosen ? nameOf(find(chosen)) : '';
    list.disabled = busy; $('library-open').disabled = busy || recording; $('library-delete').disabled = $('library-rename').disabled = busy;
    $('library-new').disabled = busy || recording || !looper?.length || loops.length >= places; $('library-replace').disabled = busy || recording || !looper?.length;
    $('library-replace').hidden = $('library-rename').hidden = !loops.length;
}

async function work(text, task) {
    const link = channel; working = true; tell(text); render();
    try { const done = await task(link); if (link === channel) tell(done); }
    catch (error) { if (link === channel) tell(refusal(error), true); }
    finally { working = false; render(); }
}
const typed = () => $('library-name').value.trim();
function save(number, text) {
    const before = find(number);
    void work('Saving…', async link => {
        await link.useLibrary('save', number);
        if (before) name(before, '');
        const loop = link.library.loops.find(l => l.number === number); name(loop, text); chosen = number; $('library-name').value = nameOf(loop);
        return `Saved as “${nameOf(loop)}”. It stays in the guitar when you switch it off.`;
    });
}
$('library-new').addEventListener('click', () => {
    const used = channel.library.loops, free = Array.from({ length: channel.library.places }, (_, i) => i + 1).find(n => !used.some(l => l.number === n)), text = typed();
    save(free, used.some(l => nameOf(l) === text) ? '' : text); // two loops with one name would be a trap
});
twice($('library-replace'), 'Really replace?', () => { if (find(chosen)) save(chosen, typed()); });
$('library-rename').addEventListener('click', () => { const loop = find(chosen); name(loop, typed()); $('library-name').value = nameOf(loop); tell('Renamed.'); render(); });
twice($('library-delete'), 'Really delete?', () => {
    const loop = find(chosen); if (!loop) return;
    void work('Deleting…', async link => { const was = nameOf(loop); await link.useLibrary('delete', loop.number); name(loop, ''); return `“${was}” is deleted.`; });
});

let sure = null;
function askAgain(on) { clearTimeout(sure); sure = on ? setTimeout(() => { askAgain(false); tell(''); }, 6000) : null; $('library-open').textContent = on ? 'Yes, open it' : 'Open'; }
$('library-open').addEventListener('click', () => {
    const loop = find(chosen); if (!loop) return;
    if (channel.looper?.length && !channel.library.current && !sure) { askAgain(true); tell('The loop in the looper is not saved. Opening another one deletes it.'); return; }
    askAgain(false);
    void work('Opening…', async link => { await link.useLibrary('open', loop.number); return `“${nameOf(loop)}” is in the looper. ${guitar.mode === 'eq' ? 'Press Play to hear it.' : 'Choose the sound path Onboard EQ, apply it and press Play to hear it.'}`; });
});
$('library-list').addEventListener('change', () => { chosen = Number($('library-list').value); $('library-name').value = nameOf(find(chosen)); askAgain(false); tell(''); render(); });

guitar.onLink(next => {
    channel = next; chosen = 0; askAgain(false); tell(''); $('library-name').value = '';
    next?.onAdded?.add(kind => { if (kind === 'library' || kind === 'looper') render(); });
    render();
});

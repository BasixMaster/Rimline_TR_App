// Auto-EQ that works inside the guitar: eight free filters, switched and mixed in here. Shown only when the firmware offers it.
import { guitar } from './app.mjs';
import { twice } from './view-layers.mjs';

const $ = id => document.getElementById(id), listeners = new Set();
let channel = null, wanted = null, sending = false;

export const refusal = error => error instanceof DOMException && error.name !== 'AbortError' ? 'The guitar refused this. Hold the button on its panel for 5 seconds, connect within one minute and accept the pairing.' : error.message;
function tell(text, error = false) { $('match-note').textContent = text; $('match-note').hidden = !text; $('match-note').dataset.error = String(error); }

function render() {
    const offered = Boolean(channel?.info?.match && channel.match), m = offered ? { ...channel.match, ...wanted } : null, on = Boolean(m?.present);
    $('match-card').hidden = !offered;
    if (!offered) return;
    $('match-state').textContent = !on ? 'The guitar has no Auto-EQ yet. Record the room and the pickup, then send the result.' : m.stored ? 'Saved in the guitar.' : 'Not saved yet. The guitar saves it by itself after 5 seconds in the sound path Direct.';
    $('match-on').disabled = $('match-delete').disabled = !on; $('match-amount').disabled = !on || !m.on;
    $('match-on').checked = on && m.on; $('match-amount').value = String(m.amount); $('match-amount-value').textContent = `${m.amount} %`;
    $('match-path').hidden = !on || !m.on || guitar.mode === 'eq';
}

// A slider sends faster than the guitar answers, so only the newest value waits here.
async function change(value) {
    wanted = { ...wanted, ...value }; render();
    if (sending) return;
    sending = true;
    const link = channel;
    try { while (wanted && link === channel) { const now = wanted; await link.setMatch(now); if (wanted === now) wanted = null; } tell(''); }
    catch (error) { if (link === channel) { wanted = null; tell(refusal(error), true); } }
    finally { sending = false; render(); }
}
$('match-on').addEventListener('change', () => void change({ on: $('match-on').checked }));
$('match-amount').addEventListener('input', () => void change({ amount: Number($('match-amount').value) }));
twice($('match-delete'), 'Really delete?', () => { channel.deleteMatch().then(() => tell('Deleted.'), error => tell(refusal(error), true)).finally(render); });

/** Puts a result of fitMatch() into the guitar and switches it on. amount in percent. */
export async function sendMatch({ codes, level }, amount) { await channel.sendMatch({ codes, level }); await channel.setMatch({ on: true, amount }); tell(''); render(); }

/** What the connected guitar can do: {match, measure}. */
export const offers = () => ({ match: Boolean(channel?.info?.match), measure: Boolean(channel?.info?.measure) });
export function onOffers(listener) { listeners.add(listener); listener(); }

/** The guitar measures its own pickup. wait: seconds before it starts. */
export async function measurePickup(seconds, wait, progress, signal) {
    const link = channel, start = performance.now();
    if (!link?.info?.measure) throw new Error('The guitar is not connected.');
    const until = async end => { while (performance.now() - start < end * 1000) { signal.throwIfAborted(); if (link.closed) throw new Error('The connection to the guitar was lost.'); progress((performance.now() - start) / seconds / 1000); await new Promise(resolve => setTimeout(resolve, 100)); } };
    let running = false;
    try {
        await until(wait); running = true; await link.startMeasure(); await until(seconds);
        const result = await link.stopMeasure(); running = false;
        if (result.over) throw new Error('The pickup was too loud and distorted. Play more softly and measure again.');
        if (result.seconds < 5) throw new Error('The guitar heard too little. Play without long pauses and measure again.');
        return result;
    } catch (error) { throw error instanceof DOMException && error.name !== 'AbortError' ? new Error(refusal(error)) : error; }
    finally { if (running && !link.closed) link.cancelMeasure().catch(() => {}); }
}

guitar.onLink(next => { channel = next; wanted = null; tell(''); next?.onAdded?.add(kind => { if (kind === 'match') render(); }); render(); for (const l of listeners) l(); });
guitar.onDraft(() => render());

// Firmware update of the guitar. The guitar keeps its running version until the new one has arrived, was checked and has started.
import { guitar } from './app.mjs';
import { compareVersions, readFirmware } from './firmware-file.mjs';
import { refusal } from './view-match.mjs';

const $ = id => document.getElementById(id);
let channel = null, file = null, sending = null, installed = null; // installed: {version, before} while the guitar restarts

function tell(text, error = false) { $('update-note').textContent = text; $('update-note').hidden = !text; $('update-note').dataset.error = String(error); }
function render() {
    const info = channel?.info, offered = Boolean(info?.update && channel.update), trial = offered && channel.update.state === 'trial', ready = Boolean(file && offered && !sending && !trial);
    $('update-now').textContent = offered ? `The guitar has firmware ${info.version}${trial ? ', on trial' : ''}.` : installed ? 'The guitar restarts. Wait about 20 seconds, then connect again.'
        : info ? `The guitar has firmware ${info.version}. Updates from the app need 0.5 or newer. The first step to 0.5 goes through the programming plug inside the guitar.` : 'Connect the guitar to update it.';
    $('update-choose').hidden = !offered || trial; $('update-file').disabled = Boolean(sending);
    $('update-send').hidden = !offered || trial; $('update-send').disabled = !ready && !sending; $('update-send').textContent = sending ? 'Cancel' : 'Update the guitar';
    $('update-trial').hidden = !trial;
}

$('update-file').addEventListener('change', async () => {
    const chosen = $('update-file').files[0]; file = null; tell('');
    if (chosen) try {
        if (chosen.size > 1 << 20) throw new Error('This file is too large to be firmware for the guitar.');
        const bytes = new Uint8Array(await chosen.arrayBuffer()), about = readFirmware(bytes), now = channel?.info?.version;
        if (channel?.info && about.board !== channel.info.board) throw new Error('This firmware is for another circuit board.');
        file = { bytes, ...about };
        const order = now ? compareVersions(about.version, now) : 1;
        tell(`Version ${about.version}, ${Math.round(about.size / 1024)} kB.${order < 0 ? ' It is older than the version in the guitar.' : order ? '' : ' The guitar already has this version.'}`);
    } catch (error) { tell(error.message, true); }
    render();
});

async function send() {
    if (sending) { sending.abort(); return; }
    const link = channel, mine = sending = new AbortController(), bar = $('update-bar'), { bytes, version, board } = file;
    bar.hidden = false; bar.value = 0; render();
    try {
        if (board !== link.info.board) throw new Error('This firmware is for another circuit board.');
        if (guitar.mode !== 'direct') throw new Error('Choose the sound path Direct on this screen and apply it first. The guitar keeps sounding through its analog path during the update.');
        tell('Sending. Stay near the guitar and keep this screen open.');
        await link.sendUpdate(bytes, { signal: mine.signal, onProgress: v => { bar.value = v; } });
        installed = { version, before: link.info.version };
        await link.installUpdate().catch(error => { if (!link.closed) throw error; }); // the restart can be faster than the answer
        tell(`Version ${version} is in the guitar and it restarts now. Wait about 20 seconds, then connect again.`);
    } catch (error) {
        installed = null;
        tell(error.name === 'AbortError' ? 'Cancelled. The guitar keeps its version.' : `${refusal(error)}${link.closed ? ' Connect again and press Update: it goes on where it stopped.' : ''}`, error.name !== 'AbortError');
    } finally { sending = null; bar.hidden = true; render(); }
}
$('update-send').addEventListener('click', () => void send());
$('update-keep').addEventListener('click', async () => {
    $('update-keep').disabled = true;
    try { await channel.keepUpdate(); tell(`The guitar keeps firmware ${channel.info.version}.`); } catch (error) { tell(refusal(error), true); }
    finally { $('update-keep').disabled = false; render(); }
});

guitar.onLink(next => {
    channel = next;
    if (next?.info && installed) {
        const { version, before } = installed; installed = null;
        if (next.info.version !== version) tell(`The new version did not start. The guitar went back to ${next.info.version === before ? before : next.info.version}.`, true);
        else { file = null; $('update-file').value = ''; tell(''); }
    }
    next?.onAdded?.add(kind => { if (kind === 'update') render(); });
    render();
});

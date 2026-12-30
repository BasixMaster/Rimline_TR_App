const BIN = 1024; // one loudness value for the drawing of a layer per 1024 samples

// Runs in the audio thread: hands the dry input to the recorder and plays the looper, sample by sample.
class Studio extends AudioWorkletProcessor {
    constructor() {
        super();
        this.recording = false; this.chunk = new Float32Array(4096); this.fill = 0;
        this.loop = 'empty'; this.base = []; this.length = 0; this.layers = []; this.next = 1; this.bins = []; this.position = 0; this.shift = 0; this.ramp = 0; this.since = 0; this.max = sampleRate * 120; this.fade = Math.round(sampleRate / 200);
        this.port.onmessage = event => this.command(event.data);
    }

    command(m) {
        if (m.type === 'record') { this.recording = true; this.fill = 0; }
        else if (m.type === 'record-stop' && this.recording) { this.recording = false; this.flush(); this.port.postMessage({ type: 'recorded' }); }
        else if (m.type === 'loop-record') { this.base = []; this.length = 0; this.layers = []; this.next = 1; this.bins = []; this.position = 0; this.loop = 'recording'; this.report(); }
        else if (this.layer(m)) this.report(true);
        else if (m.type === 'loop-close' && this.loop === 'recording') this.close(m.then);
        else if (m.type === 'loop-overdub' && this.loop !== 'empty' && this.loop !== 'recording') {
            // The buffer is made outside the audio thread. The shift puts the new layer where the player heard it.
            this.finish(); this.settle(); this.add(m.buffer); this.bins = []; this.shift = m.shift; this.ramp = 0; this.loop = 'overdub'; this.report(true);
        }
        else if (m.type === 'loop-play' && this.length) { this.finish(); if (this.loop === 'stopped') this.position = 0; this.loop = 'playing'; this.report(); }
        else if (m.type === 'loop-stop' && this.length) { this.finish(); this.loop = 'stopped'; this.settle(); this.position = 0; this.report(true); }
        else if (m.type === 'loop-undo' && this.kept().length > 1) { this.remove(this.kept().at(-1)); this.report(true); }
        else if (m.type === 'loop-clear') { this.clear(); this.report(true); }
        else if (m.type === 'loop-export') this.port.postMessage({ type: 'loop-audio', audio: this.mix(m.id ? this.layers.filter(l => l.id === m.id).map(l => ({ ...l, mute: false, level: 1, solo: false, ...(m.raw ? { from: 0, to: this.length, shift: 0, wanted: null } : {}) })) : this.kept()), purpose: m.purpose });
    }

    // Every layer keeps its own recording untouched. Volume, trim and shift are applied while playing, so all can be taken back.
    add(data) { const l = { id: this.next++, data, level: 1, mute: false, solo: false, from: 0, to: data.length, shift: 0, gain: 1, wanted: null, gone: false }; this.layers.push(l); return l; }
    kept() { return this.layers.filter(l => !l.gone); }
    layer(m) {
        const l = this.layers.find(each => each.id === m.id && !each.gone);
        if (!l || this.loop === 'recording') return false;
        const busy = this.loop === 'overdub' && l === this.kept().at(-1);
        if (m.type === 'layer-delete') this.remove(l);
        else if (busy) return false;
        else if (m.type === 'layer-set') {
            for (const name of ['level', 'mute', 'solo']) if (name in m) l[name] = m[name];
            const now = l.wanted || l, place = { from: m.from ?? now.from, to: m.to ?? now.to, shift: m.shift ?? now.shift };
            place.from = Math.max(0, Math.min(this.length - this.fade * 4, Math.round(place.from))); place.to = Math.max(place.from + this.fade * 4, Math.min(this.length, Math.round(place.to))); place.shift = Math.round(place.shift) % this.length;
            // While it sounds, the layer goes quiet for some milliseconds before it moves, so nothing clicks.
            if (place.from !== l.from || place.to !== l.to || place.shift !== l.shift) l.wanted = place; else l.wanted = null;
            if (this.loop === 'stopped') this.settle();
        }
        else if (m.type === 'loop-crop' && this.loop !== 'overdub') this.crop(l);
        else return false;
        return true;
    }
    remove(l) {
        if (this.kept().length < 2) { this.clear(); return; }
        if (this.loop === 'overdub' && l === this.kept().at(-1)) { this.loop = 'playing'; this.bins = []; }
        l.gone = true; if (this.loop === 'stopped') this.settle();
    }
    clear() { this.layers = []; this.base = []; this.length = 0; this.position = 0; this.next = 1; this.bins = []; this.loop = 'empty'; }
    settle() {
        this.layers = this.kept(); const solo = this.layers.some(l => l.solo);
        for (const l of this.layers) { if (l.wanted) Object.assign(l, l.wanted); l.wanted = null; l.gain = this.target(l, solo); }
    }
    target(l, solo) { return l.gone || l.wanted || l.mute || (solo && !l.solo) ? 0 : l.level; }
    /** One sample of a layer at a place in the loop, before its volume. */
    at(l, position) {
        let q = position - l.shift; if (q < 0) q += this.length; else if (q >= this.length) q -= this.length;
        if (l.from === 0 && l.to === this.length) return l.data[q];
        return q < l.from || q >= l.to ? 0 : l.data[q] * Math.min(1, (q - l.from) / this.fade, (l.to - 1 - q) / this.fade);
    }
    /** Shortens the whole loop to the part that this layer plays. */
    crop(l) {
        this.settle();
        const length = l.to - l.from, start = l.from + l.shift, all = this.length, edge = Math.min(this.fade, length >> 2);
        if (length === all) return;
        const cut = this.layers.map(each => { const data = new Float32Array(length); for (let i = 0; i < length; i++) data[i] = this.at(each === l ? { ...each, from: 0, to: all } : each, (((start + i) % all) + all) % all) * Math.min(1, i / edge, (length - 1 - i) / edge); return data; });
        this.length = length; this.position = 0;
        this.layers.forEach((each, i) => { Object.assign(each, { data: cut[i], from: 0, to: length, shift: 0 }); const bins = []; cut[i].forEach((v, k) => { bins[k / BIN | 0] = Math.max(bins[k / BIN | 0] || 0, Math.abs(v)); }); this.port.postMessage({ type: 'layer-wave', id: each.id, bins }); });
    }
    finish() { if (this.loop === 'overdub') this.port.postMessage({ type: 'layer-wave', id: this.kept().at(-1).id, bins: Array.from(this.bins, v => v || 0) }); }

    mix(layers) {
        const out = new Float32Array(this.length);
        const solo = layers.some(l => l.solo);
        for (const l of layers) { const level = this.target({ ...l, wanted: null }, solo), placed = { ...l, ...l.wanted }; if (level) for (let i = 0; i < this.length; i++) out[i] += this.at(placed, i) * level; }
        return out;
    }

    close(then) {
        const joined = new Float32Array(this.length);
        let at = 0;
        for (const part of this.base) { joined.set(part, at); at += part.length; }
        this.base = [];
        if (this.length < sampleRate / 5) { this.length = 0; this.loop = 'empty'; this.report(); return; }
        const edge = Math.min(this.fade, joined.length >> 2); // 5 ms fade so the seam does not click
        for (let i = 0; i < edge; i++) { joined[i] *= i / edge; joined[joined.length - 1 - i] *= i / edge; }
        const l = this.add(joined); this.port.postMessage({ type: 'layer-wave', id: l.id, bins: Array.from(this.bins, v => v || 0) });
        this.position = 0; this.loop = then === 'stop' ? 'stopped' : 'playing'; this.report(true);
    }

    report(changed) {
        this.since = 0; const kept = this.kept();
        this.port.postMessage({ type: 'loop', state: this.loop, length: this.length, layers: kept.length, position: this.position, ...(changed && { list: kept.map(({ id, level, mute, solo, from, to, shift, wanted }) => ({ id, level, mute, solo, from, to, shift, ...wanted })) }) });
    }
    flush() { if (this.fill) this.port.postMessage({ type: 'audio', audio: this.chunk.slice(0, this.fill) }); this.fill = 0; }

    process(inputs, outputs) {
        const out = outputs[0][0], input = inputs[0][0], size = out.length;
        if (this.recording) for (let i = 0; i < size; i++) {
            this.chunk[this.fill++] = input ? input[i] : 0;
            if (this.fill === this.chunk.length) this.flush();
        }
        if (this.loop === 'recording') {
            const part = input ? input.slice() : new Float32Array(size); let top = 0;
            for (const v of part) top = Math.max(top, Math.abs(v));
            const bin = this.length / BIN | 0; this.bins[bin] = Math.max(this.bins[bin] || 0, top); this.base.push(part); this.length += size;
            if (this.length >= this.max) this.close('play');
        } else if (this.loop === 'playing' || this.loop === 'overdub') {
            const top = this.layers[this.layers.length - 1].data, solo = this.layers.some(l => l.solo), step = 1 / this.fade; let removed = false;
            for (let i = 0; i < size; i++) {
                let v = 0;
                for (const l of this.layers) {
                    const target = this.target(l, solo);
                    if (l.gain !== target) l.gain = l.gain < target ? Math.min(target, l.gain + step) : Math.max(target, l.gain - step);
                    if (l.gain) v += this.at(l, this.position) * l.gain;
                    else if (l.wanted) { Object.assign(l, l.wanted); l.wanted = null; } else if (l.gone) removed = true;
                }
                out[i] = v;
                if (this.loop === 'overdub' && input) {
                    this.ramp = Math.min(1, this.ramp + 1 / this.fade);
                    const q = (((this.position - this.shift) % this.length) + this.length) % this.length, bin = q / BIN | 0;
                    top[q] += input[i] * this.ramp; this.bins[bin] = Math.max(this.bins[bin] || 0, Math.abs(top[q]));
                }
                if (++this.position >= this.length) this.position = 0;
            }
            if (removed) this.layers = this.kept();
        }
        this.since += size;
        if (this.since > sampleRate / 20 && this.loop !== 'empty' && this.loop !== 'stopped') this.report();
        return true;
    }
}
registerProcessor('rimline-studio', Studio);

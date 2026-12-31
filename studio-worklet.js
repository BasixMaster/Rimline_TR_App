const BIN = 1024; // one loudness value for the drawing of a layer per 1024 samples

// Runs in the audio thread: hands the dry input to the recorder and plays the looper, sample by sample.
class Studio extends AudioWorkletProcessor {
    constructor() {
        super();
        this.recording = false; this.chunk = new Float32Array(4096); this.fill = 0;
        this.loop = 'empty'; this.base = []; this.length = 0; this.layers = []; this.next = 1; this.bins = []; this.position = 0; this.shift = 0; this.ramp = 0; this.since = 0; this.max = sampleRate * 120; this.fade = Math.round(sampleRate / 200);
        // Metronome. time: samples since the bar began. grid: the beats that a loop was recorded to. tail: what is still to come of a first layer.
        this.metro = { on: false, beat: sampleRate / 2, beats: 4, count: true }; this.time = 0; this.beat = -1; this.click = 1; this.quiet = Infinity; this.accent = false; this.skip = 0; this.heard = 0; this.clicks = null; this.raw = null; this.grid = null; this.goal = 0; this.lead = 0; this.late = 0; this.tail = 0; this.place = 0;
        this.port.onmessage = event => this.command(event.data);
    }

    command(m) {
        if (this.tail && /^(loop|layer)-/.test(m.type)) this.endTail();
        if (m.type === 'metronome') this.setMetronome(m);
        else if (m.type === 'record') {
            // A loop that counts, records or plays keeps the beat. Otherwise one bar is counted, and the recording begins where the player hears beat one.
            // The counted bar is recorded too: there the click is heard alone, which helps to take it out afterwards.
            this.fill = this.heard = this.skip = 0; this.began = globalThis.currentFrame || 0; this.recording = true; this.clicks = this.before();
            if (m.count && this.metro.on && this.metro.count && (this.loop === 'empty' || this.loop === 'stopped')) { const wait = this.restart(m.clean); this.skip = Math.round(wait + this.metro.beat * this.metro.beats + (m.delay || 0)); this.port.postMessage({ type: 'record-skip', samples: this.skip }); }
        }
        else if (m.type === 'record-stop' && this.recording) { this.recording = false; this.flush(); this.port.postMessage({ type: 'recorded', clicks: this.clicks, began: this.began }); this.clicks = null; }
        else if (m.type === 'loop-record') {
            this.clear(); this.loop = 'recording';
            if (this.metro.on) {
                const { beat, beats, count } = this.metro;
                this.grid = { beat, beats, total: 0 }; this.lead = m.delay || 0; this.late = 0; this.goal = 0; const wait = this.restart(count && m.clean);
                if (count) { this.loop = 'counting'; this.count = Math.round(wait + beat * beats); }
                if (m.clean) this.listen({ first: true, start: (count ? this.count : 0) + this.lead });
            }
            this.report();
        }
        else if (m.type === 'layer-data') this.replace(m);
        else if (this.layer(m)) this.report(true);
        else if (m.type === 'loop-close' && this.loop === 'recording') {
            if (!this.grid) this.close(m.then);
            else if (!this.goal) { // The loop ends at the nearest bar, which may still be to come.
                const bar = this.grid.beat * this.grid.beats; this.bars = Math.max(1, Math.min(this.most(), Math.round((this.length + this.late) / bar))); this.goal = Math.round(this.bars * bar);
                if (this.length + this.late >= this.goal) this.closeGrid(); else this.report();
            }
        }
        else if (m.type === 'loop-overdub' && this.loop !== 'empty' && this.loop !== 'recording') {
            // The buffer is made outside the audio thread. The shift puts the new layer where the player heard it.
            this.finish(); this.settle(); this.add(m.buffer); this.bins = []; this.shift = m.shift; this.ramp = 0; this.loop = 'overdub'; this.report(true);
            if (this.metro.on && m.clean) this.listen({ position: this.position, shift: m.shift });
        }
        else if (m.type === 'loop-play' && this.length) { this.finish(); if (this.loop === 'stopped') { this.position = 0; this.beat = -1; } this.loop = 'playing'; this.report(); }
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
        if (!l || this.loop === 'recording' || this.loop === 'counting') return false;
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
        if (this.loop === 'overdub' && l === this.kept().at(-1)) { this.loop = 'playing'; this.bins = []; this.raw = null; }
        l.gone = true; if (this.loop === 'stopped') this.settle();
    }
    clear() { this.raw = this.grid = null; this.goal = this.tail = 0; this.layers = []; this.base = []; this.length = 0; this.position = 0; this.next = 1; this.bins = []; this.loop = 'empty'; }
    settle() {
        this.layers = this.kept(); const solo = this.layers.some(l => l.solo);
        for (const l of this.layers) { if (l.fresh) { l.data = l.fresh; l.fresh = null; } if (l.wanted) Object.assign(l, l.wanted); l.wanted = null; l.gain = this.target(l, solo); }
    }
    target(l, solo) { return l.gone || l.wanted || l.mute || (solo && !l.solo) ? 0 : l.level; }
    /** One sample of a layer at a place in the loop, before its volume. */
    at(l, position) {
        let q = position - l.shift; if (q < 0) q += this.length; else if (q >= this.length) q -= this.length;
        const v = l.fresh ? l.data[q] + (l.fresh[q] - l.data[q]) * l.blend : l.data[q];
        if (l.from === 0 && l.to === this.length) return v;
        return q < l.from || q >= l.to ? 0 : v * Math.min(1, (q - l.from) / this.fade, (l.to - 1 - q) / this.fade);
    }
    /** Shortens the whole loop to the part that this layer plays. */
    crop(l) {
        this.settle();
        const length = l.to - l.from, start = l.from + l.shift, all = this.length, edge = Math.min(this.fade, length >> 2);
        if (length === all) return;
        const cut = this.layers.map(each => { const data = new Float32Array(length); for (let i = 0; i < length; i++) data[i] = this.at(each === l ? { ...each, from: 0, to: all } : each, (((start + i) % all) + all) % all) * Math.min(1, i / edge, (length - 1 - i) / edge); return data; });
        this.length = length; this.position = 0; this.grid = null;
        this.layers.forEach((each, i) => { Object.assign(each, { data: cut[i], from: 0, to: length, shift: 0 }); const bins = []; cut[i].forEach((v, k) => { bins[k / BIN | 0] = Math.max(bins[k / BIN | 0] || 0, Math.abs(v)); }); this.port.postMessage({ type: 'layer-wave', id: each.id, bins }); });
    }
    finish() { if (this.loop === 'overdub') this.deliver(this.kept().at(-1).id); if (this.loop === 'overdub') this.port.postMessage({ type: 'layer-wave', id: this.kept().at(-1).id, bins: Array.from(this.bins, v => v || 0) }); }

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

    setMetronome({ on, bpm, beats, count }) {
        if (on && !this.metro.on) this.restart();
        this.metro = { on, beat: 60 * sampleRate / bpm, beats, count };
    }
    /** Begins a bar. alone: after a short pause, so that no earlier click is still on its way to the microphone while the counted bar is learned from. Returns the pause. */
    restart(alone) { const wait = alone ? Math.max(0, Math.round(sampleRate / 2) - this.quiet - 1) : 0; this.time = 0 - wait; this.beat = -1; return wait; }
    /** The click just before a recording: its sound may still arrive in it. */
    before() { return this.quiet < sampleRate / 2 ? [{ at: -this.quiet - 1, accent: this.accent }] : []; }
    /** The most bars that fit into the memory. */
    most() { return Math.max(1, Math.floor(this.max / (this.grid.beat * this.grid.beats))); }

    /**
     * Closes a loop that was recorded to the metronome. The player hears the click late, and the sound comes in late. Both together are the lead:
     * the recording moves forward by it, and its last piece is still on the way while the loop already plays.
     */
    closeGrid() {
        const length = this.goal, joined = new Float32Array(this.length), data = new Float32Array(length); let at = 0;
        for (const part of this.base) { joined.set(part, at); at += part.length; }
        const lead = Math.min(this.lead, length >> 1) - this.late; // late: samples that passed between beat one and the first recorded one
        for (let q = Math.max(0, -lead); q < length && q + lead < joined.length; q++) data[q] = joined[q + lead];
        for (let i = 0; i < this.fade; i++) data[i] *= i / this.fade;
        const now = this.length + this.late;
        if (this.raw) this.raw.about.start += lead + this.late - this.lead;
        this.grid.total = this.bars * this.grid.beats; this.base = []; this.length = length; this.goal = 0; this.position = (now - length) % length;
        if (this.time > this.grid.beat * this.grid.beats - 2) this.beat = -1;
        this.add(data); this.place = joined.length - lead; this.tail = Math.max(0, length - this.place); this.loop = 'playing'; this.report(true);
        if (!this.tail) this.endTail();
    }
    endTail() {
        const l = this.layers[0], bins = []; this.tail = 0;
        for (let i = 0; i < this.fade; i++) l.data[l.data.length - 1 - i] *= i / this.fade;
        l.data.forEach((v, i) => { bins[i / BIN | 0] = Math.max(bins[i / BIN | 0] || 0, Math.abs(v)); });
        this.port.postMessage({ type: 'layer-wave', id: l.id, bins }); this.report(true); this.deliver(l.id);
    }

    /** Hands the input to the page as well, with the times of the clicks. The page takes the click out and sends the layer back. */
    listen(about) { this.raw = { about: { ...about, began: globalThis.currentFrame || 0 }, n: 0, clicks: this.before(), fill: 0, chunk: new Float32Array(4096) }; this.port.postMessage({ type: 'raw-start' }); }
    hand() { const r = this.raw; if (r.fill) this.port.postMessage({ type: 'raw', audio: r.chunk.slice(0, r.fill) }); r.fill = 0; }
    deliver(id) { if (!this.raw) return; this.hand(); this.port.postMessage({ type: 'raw-end', id, length: this.length, fade: this.fade, clicks: this.raw.clicks, ...this.raw.about }); this.raw = null; }
    replace({ id, data }) {
        const l = this.layers.find(each => each.id === id && !each.gone);
        if (!l || data.length !== l.data.length || data.length !== this.length) return; // meanwhile deleted or shortened
        if (this.loop === 'stopped') l.data = data; else { l.fresh = data; l.blend = 0; }
    }

    /** The click has its own output, so it is never recorded. While a loop with a grid plays, its place in the loop is the clock. */
    tick(out, size, from) {
        const follows = this.grid?.total && (this.loop === 'playing' || this.loop === 'overdub'), { beat, beats } = this.grid || this.metro, length = follows ? this.length / this.grid.total : beat, bar = length * beats;
        for (let i = 0; i < size; i++) {
            if (follows) { const p = (from + i) % this.length; if (!p) this.beat = -1; this.time = p % bar; }
            else if (this.time >= bar) { this.time -= bar; this.beat = -1; }
            const now = Math.max(-1, Math.min(beats - 1, Math.floor(this.time / length))); this.quiet++;
            if (now !== this.beat) {
                this.beat = now;
                if (this.metro.on) { this.click = this.quiet = 0; this.accent = !now && beats > 1; this.port.postMessage({ type: 'beat', beat: now, beats, counting: this.loop === 'counting' || (this.recording && this.heard < this.skip) });
                    if (this.recording) this.clicks.push({ at: this.heard + i, accent: this.accent }); if (this.raw) this.raw.clicks.push({ at: this.raw.n + i, accent: this.accent }); }
            }
            if (this.click < 0.06) { if (out) out[i] = Math.sin(2 * Math.PI * (this.accent ? 1760 : 1175) * this.click) * Math.exp(-this.click * 90) * Math.min(1, this.click * 2000) * (this.accent ? 1 : 0.7); this.click += 1 / sampleRate; }
            this.time++;
        }
    }

    report(changed) {
        this.since = 0; const kept = this.kept();
        this.port.postMessage({ type: 'loop', state: this.loop, length: this.length, layers: kept.length, position: this.position, closing: this.goal > 0, grid: this.grid && { bpm: 60 * sampleRate / this.grid.beat, beats: this.grid.beats, bars: this.grid.total / this.grid.beats }, ...(changed && { list: kept.map(({ id, level, mute, solo, from, to, shift, wanted }) => ({ id, level, mute, solo, from, to, shift, ...wanted })) }) });
    }
    flush() { if (this.fill) this.port.postMessage({ type: 'audio', audio: this.chunk.slice(0, this.fill) }); this.fill = 0; }

    process(inputs, outputs) {
        const out = outputs[0][0], input = inputs[0][0], size = out.length, from = this.position;
        this.tick(outputs[1]?.[0], size, from);
        if (this.recording) this.heard += size;
        if (this.raw) {
            const r = this.raw; r.n += size;
            for (let i = 0; i < size; i++) { r.chunk[r.fill++] = input ? input[i] : 0; if (r.fill === r.chunk.length) this.hand(); }
        }
        if (this.recording) for (let i = 0; i < size; i++) {
            this.chunk[this.fill++] = input ? input[i] : 0;
            if (this.fill === this.chunk.length) this.flush();
        }
        if (this.loop === 'recording') {
            const part = input ? input.slice() : new Float32Array(size); let top = 0;
            for (const v of part) top = Math.max(top, Math.abs(v));
            const bin = this.length / BIN | 0; this.bins[bin] = Math.max(this.bins[bin] || 0, top); this.base.push(part); this.length += size;
            if (this.grid) {
                if (!this.goal && this.length + this.late >= this.most() * this.grid.beat * this.grid.beats) { this.bars = this.most(); this.goal = Math.round(this.bars * this.grid.beat * this.grid.beats); }
                if (this.goal && this.length + this.late >= this.goal) this.closeGrid();
            } else if (this.length >= this.max) this.close('play');
        } else if (this.loop === 'counting') {
            this.count -= size;
            if (this.count <= 0) { this.late = -this.count; this.loop = 'recording'; this.report(); }
        } else if (this.loop === 'playing' || this.loop === 'overdub') {
            const top = this.layers[this.layers.length - 1].data, solo = this.layers.some(l => l.solo), step = 1 / this.fade; let removed = false;
            for (const l of this.layers) if (l.fresh && (l.blend += size * step) >= 1) { l.data = l.fresh; l.fresh = null; }
            for (let i = 0; i < size; i++) {
                let v = 0;
                for (const l of this.layers) {
                    const target = this.target(l, solo);
                    if (l.gain !== target) l.gain = l.gain < target ? Math.min(target, l.gain + step) : Math.max(target, l.gain - step);
                    if (l.gain) v += this.at(l, this.position) * l.gain;
                    else if (l.wanted) { Object.assign(l, l.wanted); l.wanted = null; } else if (l.gone) removed = true;
                }
                out[i] = v;
                if (this.tail) { this.layers[0].data[this.place++] = input ? input[i] : 0; if (!--this.tail) this.endTail(); }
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

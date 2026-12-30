// Runs in the audio thread: hands the dry input to the recorder and plays the looper, sample by sample.
class Studio extends AudioWorkletProcessor {
    constructor() {
        super();
        this.recording = false; this.chunk = new Float32Array(4096); this.fill = 0;
        this.loop = 'empty'; this.base = []; this.length = 0; this.layers = []; this.position = 0; this.shift = 0; this.ramp = 0; this.since = 0; this.max = sampleRate * 120; this.fade = Math.round(sampleRate / 200);
        this.port.onmessage = event => this.command(event.data);
    }

    command(m) {
        if (m.type === 'record') { this.recording = true; this.fill = 0; }
        else if (m.type === 'record-stop' && this.recording) { this.recording = false; this.flush(); this.port.postMessage({ type: 'recorded' }); }
        else if (m.type === 'loop-record') { this.base = []; this.length = 0; this.layers = []; this.position = 0; this.loop = 'recording'; this.report(); }
        else if (m.type === 'loop-close' && this.loop === 'recording') this.close(m.then);
        else if (m.type === 'loop-overdub' && this.loop !== 'empty' && this.loop !== 'recording') {
            // The buffer is made outside the audio thread. The shift puts the new layer where the player heard it.
            this.layers.push(m.buffer); this.shift = m.shift; this.ramp = 0; this.loop = 'overdub'; this.report();
        }
        else if (m.type === 'loop-play' && this.length) { if (this.loop === 'stopped') this.position = 0; this.loop = 'playing'; this.report(); }
        else if (m.type === 'loop-stop' && this.length) { this.loop = 'stopped'; this.position = 0; this.report(); }
        else if (m.type === 'loop-undo' && this.layers.length > 1) { this.layers.pop(); if (this.loop === 'overdub') this.loop = 'playing'; this.report(); }
        else if (m.type === 'loop-clear') { this.layers = []; this.base = []; this.length = 0; this.position = 0; this.loop = 'empty'; this.report(); }
        else if (m.type === 'loop-export') this.port.postMessage({ type: 'loop-audio', audio: this.mix(), purpose: m.purpose });
    }

    mix() {
        const out = new Float32Array(this.length);
        for (const layer of this.layers) for (let i = 0; i < this.length; i++) out[i] += layer[i];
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
        this.layers = [joined]; this.position = 0; this.loop = then === 'stop' ? 'stopped' : 'playing'; this.report();
    }

    report() { this.since = 0; this.port.postMessage({ type: 'loop', state: this.loop, length: this.length, layers: this.layers.length, position: this.position }); }
    flush() { if (this.fill) this.port.postMessage({ type: 'audio', audio: this.chunk.slice(0, this.fill) }); this.fill = 0; }

    process(inputs, outputs) {
        const out = outputs[0][0], input = inputs[0][0], size = out.length;
        if (this.recording) for (let i = 0; i < size; i++) {
            this.chunk[this.fill++] = input ? input[i] : 0;
            if (this.fill === this.chunk.length) this.flush();
        }
        if (this.loop === 'recording') {
            this.base.push(input ? input.slice() : new Float32Array(size)); this.length += size;
            if (this.length >= this.max) this.close('play');
        } else if (this.loop === 'playing' || this.loop === 'overdub') {
            const top = this.layers[this.layers.length - 1];
            for (let i = 0; i < size; i++) {
                let v = 0;
                for (const layer of this.layers) v += layer[this.position];
                out[i] = v;
                if (this.loop === 'overdub' && input) {
                    this.ramp = Math.min(1, this.ramp + 1 / this.fade);
                    top[(((this.position - this.shift) % this.length) + this.length) % this.length] += input[i] * this.ramp;
                }
                if (++this.position >= this.length) this.position = 0;
            }
        }
        this.since += size;
        if (this.since > sampleRate / 20 && this.loop !== 'empty' && this.loop !== 'stopped') this.report();
        return true;
    }
}
registerProcessor('rimline-studio', Studio);

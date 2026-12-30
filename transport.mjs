import { SERVICE, SETTINGS, METER, FEATURES, LOOPER, TUNER, INFO, LAYERS, decodeFeatures, encodeFeatures, decodeLooper, encodeLooper, decodeLayers, encodeLayer, decodeTuner, decodeInfo, decodeSettings, decodeMeter, encodeSettings, fromHex, toHex, sameSettings } from './protocol.mjs';

const DEFAULT_TIMEOUT = 3500;

// Error numbers of the firmware. Over Bluetooth the browser hides them.
const REFUSED = { 3: 'The guitar is busy. Try again.', 4: 'The guitar reports a hardware problem.', 5: 'This needs the sound path Onboard EQ.', 7: 'The guitar has no room for another layer. Delete one first.' };

export function parseUsbId(input) {
    const match = /^(?:0x)?([a-f0-9]{4})$/i.exec(input.trim());
    if (!match) throw new Error('Enter the four-digit hexadecimal USB IDs from your firmware release.');
    return Number.parseInt(match[1],16);
}

export function serialLines() {
    const decoder = new TextDecoder();
    let line = '';
    let discard = false;
    return bytes => {
        const lines=[];
        for (const char of decoder.decode(bytes,{stream:true})) {
            if (char === '\n') {
                if (!discard) lines.push(line.replace(/\r$/, ''));
                line=''; discard=false;
            } else if (!discard) {
                if (line.length < 96) line += char;
                else { line=''; discard=true; }
            }
        }
        return lines;
    };
}

// A confirmed application state is required separately from a transport ACK.
class Channel {
    constructor({onState, onMeter, onDisconnect, timeout=DEFAULT_TIMEOUT}) {
        this.onState=onState;
        this.onMeter=onMeter;
        this.onDisconnect=onDisconnect;
        this.timeout=timeout;
        this.transaction=0;   // follows the guitar until the first command, then counts by itself
        this.counting=false;
        this.waiting=null;
        this.closed=false;
        this.turn=Promise.resolve();
        this.info=null;       // null: firmware without the added messages
        this.features=null;
        this.looper=null;
        this.layers=null;     // {max,free,recording,list}, the list from oldest to newest
        this.layerFrames=new Map();
        this.onExtra=null;    // (kind, value) for features, looper, layers and tuner
    }

    follow(transaction) { if (!this.counting) this.transaction=transaction; }
    // Old states keep their old number, so following them could hand out a number twice.
    nextId() { this.counting=true; return this.transaction=(this.transaction+1)&255; }

    settle(message,kind,value) {
        const pending=this.waiting;
        if (!pending?.match(message,kind)) return;
        this.waiting=null;
        clearTimeout(pending.timer);
        pending.resolve(value);
    }

    extra(kind,message) {
        if (kind==='tuner') { this.onExtra?.('tuner',message); return; }
        this[kind]=message[kind];
        this.follow(message.transaction);
        this.settle(message,kind,message[kind]);
        this.onExtra?.(kind,message[kind]);
    }

    // The frames of one report can arrive mixed with those of the next, so each one counts by itself.
    layerMessage(message) {
        const {summary,layer,wave}=message, known=this.layerFrames;
        if (summary) { this.summary=summary; for (const n of known.keys()) if (!summary.order.includes(n)) known.delete(n); }
        else if (layer) known.set(layer.number,{...layer,wave:known.get(layer.number)?.wave??null});
        else if (known.has(wave.number)) known.set(wave.number,{...known.get(wave.number),wave:wave.levels});
        if (this.summary) {
            const {max,free,recording,order}=this.summary;
            this.layers={max,free,recording,list:order.filter(n=>known.has(n)).map(n=>known.get(n))};
        }
        this.settle(message,'layers',this.layers);
        this.onExtra?.('layers',this.layers);
    }

    // One command at a time: Bluetooth refuses a second one while the first is running.
    inTurn(task) {
        const run=this.turn.then(task);
        this.turn=run.catch(()=>{});
        return run;
    }

    exchange(kind,encode,answers=()=>true) {
        return this.inTurn(async()=>{
            const id=this.nextId();
            const payload=encode(id);
            const pending=this.waitFor((message,from)=>from===kind&&message.transaction===id&&answers(message));
            try { return (await Promise.all([this.send(payload,kind),pending]))[1]; }
            catch (error) { this.fail(error); throw error; }
        });
    }

    setFeatures(change) { return this.exchange('features',id=>encodeFeatures({...this.features,...change},id)); }
    setLooper(state,level=this.looper?.level??0) { return this.exchange('looper',id=>encodeLooper({state,level},id)); }
    reportLayers() { return this.exchange('layers',id=>encodeLayer({number:0,command:'report'},id),m=>m.summary); }

    /** Bluetooth gives no reason for a refusal: the guitar then only reports what it still has. */
    async setLayer(number,change) {
        let wanted;
        await this.exchange('layers',id=>{
            const now=this.layerFrames.get(number);
            if (!now) throw new Error('The guitar no longer has this layer.');
            wanted={...now,...change};
            if (wanted.to!==null && wanted.to>=(this.looper?.length??0)) wanted.to=null;
            return encodeLayer(wanted,id);
        },m=>m.layer?.number===number || (m.summary && !m.summary.order.includes(number)));
        const got=this.layerFrames.get(number);
        if (!got || ['mute','solo','level','from','to','shift'].some(name=>got[name]!==wanted[name])) throw new Error('The guitar did not accept this change.');
        return got;
    }

    async deleteLayer(number) {
        const others=this.layers?.list.some(l=>l.number!==number); // The only layer goes a moment later, with the loop.
        const {list}=await this.exchange('layers',id=>encodeLayer({number,command:'delete'},id),m=>m.summary);
        if (others && list.some(l=>l.number===number)) throw new Error('The guitar did not delete this layer.');
    }

    waitFor(match) {
        if (this.waiting || this.closed) throw new Error('The guitar connection is busy or closed.');
        return new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>this.fail(new Error('No confirmed reply. Reconnect to read the guitar’s current state.')),this.timeout);
            this.waiting={match,resolve,reject,timer};
        });
    }

    fail(error) {
        if (!this.waiting) return;
        const pending=this.waiting;
        this.waiting=null;
        clearTimeout(pending.timer);
        pending.reject(error);
    }

    state(message) {
        this.follow(message.transaction);
        this.settle(message,'settings',message.settings);
        this.onState?.(message.settings);
    }

    disconnected(error) {
        if (this.closed) return;
        this.closed=true;
        this.fail(error);
        this.onDisconnect?.(error);
    }

    apply(settings) { return this.inTurn(()=>this.applyNow(settings)); }

    async applyNow(settings) {
        const id=this.nextId();
        const payload=encodeSettings(settings,id);
        const pending=this.waitFor((message,from)=>from==='settings'&&message.transaction===id);
        let confirmed;
        try {
            [,confirmed]=await Promise.all([this.send(payload),pending]);
        } catch (error) {
            this.fail(error);
            throw error;
        }
        if (!sameSettings(settings,confirmed)) throw new Error('The guitar reported different settings. Your edit is retained for review.');
        return confirmed;
    }
}

class BleChannel extends Channel {
    constructor(device,options) {
        super(options);
        this.device=device;
        this.extras=[];
        this.disconnectHandler=()=>this.disconnected(new Error('Bluetooth disconnected. Your draft is still here.'));
        this.settingsHandler=event=>{
            try { this.state(decodeSettings(event.target.value)); }
            catch (error) { this.fail(error); }
        };
        this.meterHandler=event=>{
            try { this.onMeter?.(decodeMeter(event.target.value)); }
            catch { this.onMeter?.(null); }
        };
    }

    async open() {
        this.device.addEventListener('gattserverdisconnected',this.disconnectHandler);
        const server=await this.device.gatt.connect();
        const service=await server.getPrimaryService(SERVICE);
        this.settings=await service.getCharacteristic(SETTINGS);
        if (typeof this.settings.writeValueWithResponse!=='function') throw new Error('This browser cannot write confirmed Bluetooth settings.');
        this.meter=await service.getCharacteristic(METER);
        this.settings.addEventListener('characteristicvaluechanged',this.settingsHandler);
        this.meter.addEventListener('characteristicvaluechanged',this.meterHandler);
        await this.settings.startNotifications();
        const initial=decodeSettings(await this.settings.readValue());
        this.state(initial);
        await this.meter.startNotifications();
        this.onMeter?.(decodeMeter(await this.meter.readValue()));
        await this.openExtras(service);
        return initial.settings;
    }

    async openExtras(service) {
        try { this.info=decodeInfo(await (await service.getCharacteristic(INFO)).readValue()); }
        catch { return; } // Older firmware: settings and meter only.
        const decode={features:decodeFeatures,looper:decodeLooper,tuner:decodeTuner};
        for (const [kind,id,used] of [['features',FEATURES,true],['looper',LOOPER,this.info.looper],['tuner',TUNER,this.info.tuner],['layers',LAYERS,this.info.looper&&this.info.layers]]) {
            if (!used) continue;
            const characteristic=await service.getCharacteristic(id);
            const handler=event=>{ try { if (kind==='layers') this.layerMessage(decodeLayers(event.target.value)); else this.extra(kind,decode[kind](event.target.value)); } catch (error) { if (kind!=='tuner') this.fail(error); } };
            characteristic.addEventListener('characteristicvaluechanged',handler);
            this.extras.push({kind,characteristic,handler});
            await characteristic.startNotifications();
            if (kind==='layers') this.layerMessage(decodeLayers(await characteristic.readValue()));
            else if (kind!=='tuner') this[kind]=decode[kind](await characteristic.readValue())[kind];
        }
        // Asking needs a paired phone. Without layers there is nothing to ask for.
        if (this.summary?.order.length) this.reportLayers().catch(()=>{});
    }

    send(payload,kind='settings') {
        const target=kind==='settings'?this.settings:this.extras.find(e=>e.kind===kind).characteristic;
        return target.writeValueWithResponse(payload);
    }

    async close() {
        this.closed=true;
        this.fail(new Error('Bluetooth connection closed.'));
        this.settings?.removeEventListener('characteristicvaluechanged',this.settingsHandler);
        this.meter?.removeEventListener('characteristicvaluechanged',this.meterHandler);
        for (const {characteristic,handler} of this.extras) characteristic.removeEventListener('characteristicvaluechanged',handler);
        this.device.removeEventListener('gattserverdisconnected',this.disconnectHandler);
        if (this.device.gatt?.connected) this.device.gatt.disconnect();
    }
}

class SerialChannel extends Channel {
    constructor(port,options) {
        super(options);
        this.port=port;
        this.split=serialLines();
        this.encoder=new TextEncoder();
    }

    async open() {
        await this.port.open({baudRate:115200,flowControl:'none'});
        this.opened=true;
        this.reader=this.port.readable.getReader();
        this.writer=this.port.writable.getWriter();
        this.loop=this.read();
        const ask=async(line,kind)=>{
            const pending=this.waitFor((_,from)=>from===kind);
            return (await Promise.all([this.write(line),pending]))[1];
        };
        const initial=await ask('EQ1 GET\n','settings');
        try {
            await ask('EQ1 GET INFO\n','info');
            await ask('EQ1 GET FEATURES\n','features');
            if (this.info.looper) await ask('EQ1 GET LOOPER\n','looper');
        } catch { if (!this.features) this.info=null; } // Older firmware: settings and meter only.
        if (this.closed) throw new Error('USB was disconnected.');
        if (this.info?.looper && this.info.layers) this.reportLayers().catch(()=>{});
        return initial;
    }

    send(payload) { return this.write(`EQ1 SET ${toHex(payload)}\n`); }
    write(line) { return this.writer.write(this.encoder.encode(line)); }

    async read() {
        try {
            while (!this.closed) {
                const {value,done}=await this.reader.read();
                if (done || this.closed) break;
                for (const line of this.split(value)) this.receive(line);
            }
            if (!this.closed) this.disconnected(new Error('USB was disconnected. Your draft is still here.'));
        } catch {
            if (!this.closed) this.disconnected(new Error('USB stopped responding. Reconnect to try again.'));
        }
    }

    receive(line) {
        try {
            if (line.startsWith('EQ1 STATE ')) this.state(decodeSettings(fromHex(line.slice(10))));
            else if (line.startsWith('EQ1 METER ')) this.onMeter?.(decodeMeter(fromHex(line.slice(10))));
            else if (line.startsWith('EQ1 INFO ')) this.extra('info',{transaction:this.transaction,info:decodeInfo(fromHex(line.slice(9)))});
            else if (line.startsWith('EQ1 FEATURES ')) this.extra('features',decodeFeatures(fromHex(line.slice(13))));
            else if (line.startsWith('EQ1 LOOPER ')) this.extra('looper',decodeLooper(fromHex(line.slice(11))));
            else if (/^EQ1 (LAYER|WAVE) /.test(line)) this.layerMessage(decodeLayers(fromHex(line.split(' ')[2])));
            else if (line.startsWith('EQ1 TUNER ')) this.extra('tuner',decodeTuner(fromHex(line.slice(10))));
            else if (line.startsWith('EQ1 ERR ')) this.fail(new Error(REFUSED[Number(line.slice(8))]||'The guitar declined this command.'));
        } catch (error) { this.fail(error); }
    }

    async close() {
        this.closed=true;
        this.fail(new Error('USB connection closed.'));
        if (this.reader) {
            try { await this.reader.cancel(); } catch { /* Driver may already be gone. */ }
            await this.loop;
            this.reader.releaseLock();
        }
        this.writer?.releaseLock();
        if (this.opened) {
            try { await this.port.close(); } catch { /* Driver may already be gone. */ }
            this.opened=false;
        }
    }
}

export async function connectBluetooth(bluetooth,options) {
    const device=await bluetooth.requestDevice({filters:[{services:[SERVICE]}]});
    const channel=new BleChannel(device,options);
    try { return {channel,settings:await channel.open(),name:device.name||'Guitar'}; }
    catch (error) { await channel.close(); throw error; }
}

export async function connectUSB(serial,options,filter) {
    const port=await serial.requestPort({filters:[filter]});
    const {usbVendorId,usbProductId}=port.getInfo();
    if (usbVendorId!==filter.usbVendorId || usbProductId!==filter.usbProductId) throw new Error('The selected port does not match the USB IDs.');
    const channel=new SerialChannel(port,options);
    try { return {channel,settings:await channel.open(),name:'USB-C guitar'}; }
    catch (error) { await channel.close(); throw error; }
}

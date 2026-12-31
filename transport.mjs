import { crc32 } from './loop-send.mjs';
import { SERVICE, SETTINGS, METER, FEATURES, LOOPER, TUNER, INFO, LAYERS, MATCH, MEASURE, LOAD, LOAD_DATA, decodeMatch, encodeMatch, encodeSections, decodeMeasure, encodeMeasure, decodeLoad, encodeLoad, encodeSound, UPDATE, UPDATE_DATA, decodeUpdate, encodeUpdate, encodeFirmware, LIBRARY, decodeLibrary, encodeLibrary, decodeFeatures, encodeFeatures, decodeLooper, encodeLooper, decodeLayers, encodeLayer, decodeTuner, decodeInfo, decodeSettings, decodeMeter, encodeSettings, fromHex, toHex, sameSettings } from './protocol.mjs';

const DEFAULT_TIMEOUT = 3500;

// Error numbers of the firmware. Over Bluetooth the browser hides them.
const REFUSED = { 3: 'The guitar is busy. Try again.', 4: 'The guitar reports a hardware problem.', 5: 'This needs the sound path Onboard EQ.', 7: 'The guitar has no room for another layer. Delete one first.', 8: 'The loop arrived damaged. Send it again.' };
const AHEAD=48; // blocks on the way to the guitar at most; it allows 64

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
        this.obeyed=false;    // the guitar has carried out a command, so over Bluetooth this phone is paired
        this.turn=Promise.resolve();
        this.info=null;       // null: firmware without the added messages
        this.features=null;
        this.looper=null;
        this.layers=null;     // {max,free,recording,list}, the list from oldest to newest
        this.layerFrames=new Map();
        this.match=null;      // {present,on,stored,amount,number,level,codes}
        this.measure=null;    // {state,seconds,loudest,over,levels}
        this.load=null;
        this.update=null;     // {state,error,next,total,version}
        this.library=null;    // {busy,error,current,places,longest,free,loops}, loops with {number,length,layers,id}
        this.places=new Map();
        this.onAdded=new Set(); // more listeners like onExtra, for the same messages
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
        this.obeyed=true;
        pending.resolve(value);
    }

    extra(kind,message) {
        if (kind==='tuner') { this.tell('tuner',message); return; }
        this[kind]=message[kind];
        this.follow(message.transaction);
        this.settle(message,kind,message[kind]);
        this.tell(kind,message[kind]);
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
        this.tell('layers',this.layers);
    }

    matchMessage(message) {
        const {control,part,sections}=message;
        if (control) this.match={...control,codes:control.present&&this.match?.number===control.number?this.match.codes:null};
        else {
            this.halves={...this.halves,[part]:sections};
            const [a,b]=[this.halves[1],this.halves[2]];
            if (this.match?.present && a && b && a.number===this.match.number && b.number===a.number) this.match={...this.match,codes:[...a.codes,...b.codes]};
        }
        this.settle(message,'match',this.match);
        this.tell('match',this.match);
    }

    measureMessage(message) {
        const {status,part,levels}=message;
        if (status) this.measure={...status,levels:null};
        else { this.levels={...this.levels,[part]:levels}; if (part===3 && this.measure && this.levels[1] && this.levels[2]) { this.measure={...this.measure,levels:[1,2,3].flatMap(n=>this.levels[n])}; this.levels={}; } }
        this.settle(message,'measure',this.measure);
        this.tell('measure',this.measure);
    }

    libraryMessage(message) {
        const {part,status,loops}=message;
        if (status) this.shelf=status;
        else for (const {number,...known} of loops) this.places.set(number,{...this.places.get(number),...known});
        if (this.shelf) { const {used,...rest}=this.shelf; this.library={...rest,loops:used.map(number=>({number,length:0,layers:0,id:0,...this.places.get(number)}))}; }
        this.settle(message,'library',this.library);
        if (part===6 || !part) this.tell('library',this.library);
    }

    tell(kind,value) { this.onExtra?.(kind,value); for (const listener of this.onAdded) listener(kind,value); }

    /** One message of the added functions, in whatever way it came. */
    take(kind,data) {
        if (kind==='layers') this.layerMessage(decodeLayers(data));
        else if (kind==='match') this.matchMessage(decodeMatch(data));
        else if (kind==='measure') this.measureMessage(decodeMeasure(data));
        else if (kind==='library') this.libraryMessage(decodeLibrary(data));
        else {
            this.extra(kind,{features:decodeFeatures,looper:decodeLooper,tuner:decodeTuner,load:decodeLoad,update:decodeUpdate}[kind](data));
        }
    }

    // One command at a time: Bluetooth refuses a second one while the first is running.
    inTurn(task) {
        const run=this.turn.then(task);
        this.turn=run.catch(()=>{});
        return run;
    }

    exchange(kind,encode,answers=()=>true,wait=this.timeout) {
        return this.inTurn(async()=>{
            const id=this.nextId();
            const payload=encode(id);
            const pending=this.waitFor((message,from)=>from===kind&&message.transaction===id&&answers(message),wait);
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

    reportMatch() { return this.exchange('match',id=>encodeMatch({command:'report'},id),m=>m.control); }

    /** Both halves take effect together. on and amount stay as they are in the guitar. */
    async sendMatch({codes,level}) {
        const number=((this.match?.number??0)+1)&255, profile={codes,level,number};
        this.halves={};
        await this.exchange('match',id=>encodeSections(1,profile,id),m=>m.control);
        await this.exchange('match',id=>encodeSections(2,profile,id),m=>m.part===2||(m.control&&m.control.number!==number));
        if (this.match?.number!==number || String(this.match.codes)!==String(codes) || this.match.level!==level) throw new Error('The guitar did not accept the Auto-EQ. Try again.');
        return this.match;
    }

    async setMatch(change) {
        const wanted={on:this.match.on,amount:this.match.amount,...change};
        await this.exchange('match',id=>encodeMatch(wanted,id),m=>m.control);
        if (this.match.on!==wanted.on || this.match.amount!==wanted.amount) throw new Error('The guitar did not accept this change.');
    }

    async deleteMatch() {
        await this.exchange('match',id=>encodeMatch({command:'delete'},id),m=>m.control);
        if (this.match.present) throw new Error('The guitar did not delete the Auto-EQ.');
    }

    async startMeasure() {
        this.levels={};
        const now=await this.exchange('measure',id=>encodeMeasure('start',id),m=>m.status);
        if (now.state!=='measuring') throw new Error('The guitar cannot measure now. It needs free loop memory: delete a layer or clear its loop, then try again.');
    }
    /** Ends a measurement. Returns the 48 band levels in dB, with how much was heard. */
    async stopMeasure() {
        const now=await this.exchange('measure',id=>encodeMeasure('stop',id),m=>m.part===3||(m.status&&m.status.state!=='ready'));
        if (!now?.levels) throw new Error('The guitar heard nothing. Play louder, or check the pickup.');
        return now;
    }
    cancelMeasure() { return this.exchange('measure',id=>encodeMeasure('cancel',id),m=>m.status); }

    loadStep(step) { return this.exchange('load',id=>encodeLoad(step,id)); }

    /**
     * Sends a loop from prepareLoop(). The guitar keeps its old loop until all has arrived, or deletes it first when replace is set and the memory is short.
     * onProgress gets a value from 0 to 1.
     */
    async sendLoop({blocks,layers,total},{replace=false,onProgress,signal}={}) {
        const packets=layers.flatMap(l=>l.blocks).map((block,i)=>encodeSound(i,block)), crc=packets.reduce((c,p)=>crc32(p.subarray(4),c),0);
        const stopped=()=>{ if (signal?.aborted) throw new DOMException('Cancelled.','AbortError'); };
        const why=code=>new Error(code===7?'The guitar has no room for this loop. Delete a saved loop, or send it as one mix.':REFUSED[code]||'The guitar did not accept the loop. Try again.');
        if (['record','play','overdub'].includes(this.looper?.state)) await this.setLooper('stop');
        stopped();
        let state=await this.loadStep({command:'begin',layers:layers.length,replace,blocks,total});
        if (state.state!=='layers') throw why(state.error); // over Bluetooth the reason is known since firmware 0.5
        try {
            for (const [i,layer] of layers.entries()) {
                state=await this.loadStep({command:'layer',...layer,number:i+1});
                if (state.layers!==i+1) throw why(state.error);
            }
            state=await this.pump('load',state,packets,()=>this.loadStep({command:'report'}),{onProgress,signal});
            stopped();
            if (state.state!=='complete') throw why(state.error);
            state=await this.loadStep({command:'finish',crc});
            if (state.state!=='nothing' || state.error) throw why(state.error);
            onProgress?.(1);
        } catch (error) {
            if (!this.closed && state.state!=='nothing') await this.loadStep({command:'cancel'}).catch(()=>{});
            throw error;
        }
    }

    /** Sends numbered packets and repeats lost ones, until the guitar no longer waits for data. Returns its last state. */
    async pump(kind,state,packets,report,{onProgress,signal}={}) {
        const total=packets.length;
        let sent=state.next, got=sent, wake=null, stuck=0;
        const listener=(from,news)=>{
            if (from!==kind) return;
            state=news;
            // A number that is no regular report, or the same one again, means that a packet was lost: go on from there.
            if (news.state==='data' && news.next<sent && (news.next%16 || news.next===got)) { sent=news.next; if (news.next===got) stuck++; }
            if (news.next>got) stuck=0;
            got=news.next; if (news.state==='data') onProgress?.(got/total); wake?.();
        };
        this.onAdded.add(listener);
        try {
            while (state.state==='data') {
                if (signal?.aborted) throw new DOMException('Cancelled.','AbortError');
                if (this.closed) throw new Error('The connection to the guitar was lost.');
                if (stuck>4) throw new Error('The guitar no longer takes the data. Move closer, check its sound path and try again.');
                if (sent<total && sent-got<AHEAD) { const n=sent++; await this.inTurn(()=>this.sendData(packets[n],kind)); continue; }
                const before=got;
                await new Promise(resolve=>{ const timer=setTimeout(resolve,this.timeout/2); wake=()=>{ clearTimeout(timer); resolve(); }; signal?.addEventListener('abort',wake,{once:true}); });
                wake=null;
                if (got!==before || state.state!=='data' || signal?.aborted || this.closed) continue;
                stuck++;
                sent=(await report()).next;
            }
            return state;
        } finally { this.onAdded.delete(listener); }
    }

    /** Saves, opens or deletes a saved loop, or only asks. The guitar first says that it works, and reports again at the end. */
    async useLibrary(command,number=0) {
        const why=code=>new Error({2:command==='save'?'The looper in the guitar is empty.':'There is no saved loop with this number.',3:'The guitar is busy. Finish the recording and try again in a moment.',4:'The memory chip in the guitar does not answer.',
            7:'The guitar has no memory left. Delete a saved loop first.',8:'This saved loop is damaged.'}[code]||'The guitar did not accept this. Try again.');
        if (command==='open' && ['play','record','overdub'].includes(this.looper?.state)) await this.setLooper('stop');
        const now=await this.exchange('library',id=>encodeLibrary({command,number},id),m=>m.part===6&&(!this.library.busy||this.library.error),20000).catch(error=>{ throw error.code?why(error.code):error; });
        if (command!=='report' && now.error) throw why(now.error);
        return now;
    }

    updateStep(step,wait) { return this.exchange('update',id=>encodeUpdate(step,id),()=>true,wait); }

    /** Sends a firmware file and has it checked. After a lost connection, calling it again with the same file goes on where it stopped. */
    async sendUpdate(file,{onProgress,signal}={}) {
        const why=code=>new Error({3:'An update cannot begin now. Decide about the version on trial first.',4:'This firmware is for another circuit board.',5:'Choose the sound path Direct, stop the looper and close the tuner, then try again.',8:'The firmware arrived damaged. Send it again.'}[code]||'The guitar did not accept the update. Choose the sound path Direct, stop the looper and the tuner, then try again.');
        const packets=Array.from({length:Math.ceil(file.length/128)},(_,i)=>encodeFirmware(i,file)), crc=crc32(file);
        const step=(...what)=>this.updateStep(...what).catch(error=>{ throw error.code?why(error.code):error; });
        // A refused begin still reports how the transfer before it ended, so that number says nothing here.
        let state=await step({command:'begin',size:file.length,crc});
        if (!['data','complete','checked'].includes(state.state) || state.total!==packets.length) throw why(state.state==='trial'?3:0);
        try {
            state=await this.pump('update',state,packets,()=>this.updateStep({command:'report'}),{onProgress,signal});
            if (signal?.aborted) throw new DOMException('Cancelled.','AbortError');
            if (state.state==='complete') state=await step({command:'check'},20000);
            if (state.state!=='checked') throw why(state.error);
            onProgress?.(1);
        } catch (error) {
            // Only a wish ends the transfer. After a disturbance it can go on.
            if (error.name==='AbortError' && !this.closed) await this.updateStep({command:'cancel'}).catch(()=>{});
            throw error;
        }
    }
    /** The guitar answers and restarts half a second later. */
    installUpdate() { return this.updateStep({command:'install'}); }
    async keepUpdate() { if ((await this.updateStep({command:'keep'})).state==='trial') throw new Error('The guitar did not keep the new version. Try again.'); }

    waitFor(match,wait=this.timeout) {
        if (this.waiting || this.closed) throw new Error('The guitar connection is busy or closed.');
        return new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>this.fail(new Error('No confirmed reply. Reconnect to read the guitar’s current state.')),wait);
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
        this.data={};
        this.disconnectHandler=()=>this.disconnected(new Error(`Bluetooth disconnected. Your draft is still here.${this.obeyed?'':' A phone that is not paired can only look, for one minute. To pair it, hold the button on the guitar’s panel for 5 seconds, connect within one minute and change something.'}`));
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
        for (const [kind,id,used] of [['features',FEATURES,true],['looper',LOOPER,this.info.looper],['tuner',TUNER,this.info.tuner],['layers',LAYERS,this.info.looper&&this.info.layers],
            ['match',MATCH,this.info.match],['measure',MEASURE,this.info.measure],['load',LOAD,this.info.loopLoad],['update',UPDATE,this.info.update],['library',LIBRARY,this.info.library]]) {
            if (!used) continue;
            const characteristic=await service.getCharacteristic(id);
            const handler=event=>{ try { this.take(kind,event.target.value); } catch (error) { if (kind!=='tuner') this.fail(error); } };
            characteristic.addEventListener('characteristicvaluechanged',handler);
            this.extras.push({kind,characteristic,handler});
            await characteristic.startNotifications();
            if (kind!=='tuner') this.take(kind,await characteristic.readValue());
        }
        if (this.info.loopLoad) this.data.load=await service.getCharacteristic(LOAD_DATA);
        if (this.info.update) this.data.update=await service.getCharacteristic(UPDATE_DATA);
        // Asking needs a paired phone. Without layers there is nothing to ask for.
        if (this.summary?.order.length) this.reportLayers().catch(()=>{});
        if (this.match?.present) this.reportMatch().catch(()=>{});
        if (this.library?.loops.length) this.useLibrary('report').catch(()=>{});
    }

    sendData(packet,kind) { return this.data[kind].writeValueWithoutResponse(packet); }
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
        if (this.info?.update) await this.updateStep({command:'report'}).catch(()=>{});
        if (this.info?.match) this.reportMatch().catch(()=>{});
        if (this.info?.library) this.useLibrary('report').catch(()=>{});
        return initial;
    }

    sendData(packet) { return this.write(`EQ1 DATA ${toHex(packet)}\n`); }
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
            else if (line.startsWith('EQ1 ERR ')) this.fail(Object.assign(new Error(REFUSED[Number(line.slice(8))]||'The guitar declined this command.'),{code:Number(line.slice(8))}));
            else { const [,name,hex]=line.split(' '), kind=/^EQ1 /.test(line)&&{FEATURES:'features',LOOPER:'looper',LAYER:'layers',WAVE:'layers',TUNER:'tuner',MATCH:'match',MEASURE:'measure',LOAD:'load',UPDATE:'update',LIBRARY:'library'}[name]; if (kind) this.take(kind,fromHex(hex)); }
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

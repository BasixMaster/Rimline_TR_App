import { defaults, validate, sameSettings, PRESETS, FREQUENCIES, MODE_LABELS, AIR, notchHz, responseDb } from './protocol.mjs';
import { connectBluetooth, connectUSB, parseUsbId } from './transport.mjs';

const key = 'rimline-eq1-demo';
const byId = id => document.getElementById(id);
const elements = Object.fromEntries(['mode-indicator','device-name','battery','connect-ble','connect-usb','usb-vid','usb-pid',
    'disconnect','demo','link-status','path-settings','eq-settings','curve-grid','curve-path','curve-caption','bands','trim',
    'trim-value','low-cut','low-cut-value','notch','notch-value','notch-depth','notch-depth-value','air-notch','air-notch-value','air-depth','air-depth-value','air-note','body','body-value','invert','apply','revert','audio-status','peak','peak-value','meter-status','spectral','clip','browser-help'].map(id=>[id,byId(id)]));
const modes = Array.from(elements['path-settings'].querySelectorAll('input'));
const presetButtons = Array.from(elements['eq-settings'].querySelectorAll('[data-preset]'));
const support = { ble:window.isSecureContext && typeof navigator.bluetooth?.requestDevice==='function',
    usb:window.isSecureContext && typeof navigator.serial?.requestPort==='function' };
const formatGain = value => `${value>0?'+':''}${value} dB`;
const bandLabel = value => value>=1000?`${value/1000} kHz`:`${value} Hz`;
const listeners = new Set(),linkListeners = new Set();
let announced=null;
const state = {context:'demo',phase:'idle',deviceName:'No guitar connected',link:null,request:0,confirmed:loadDemo(),
    draft:null,deviceDraft:null,telemetry:null,telemetryAt:0};
state.draft=validate(state.confirmed);

function loadDemo() {
    try { const text=localStorage.getItem(key);return text?validate(JSON.parse(text)):defaults(); }
    catch { return defaults(); }
}

function saveDemo() {
    try { localStorage.setItem(key,JSON.stringify(state.confirmed)); return true; }
    catch { return false; }
}

const bandInputs=[],bandOutputs=[],spectral=[];
FREQUENCIES.forEach((frequency,i)=>{
    const label=bandLabel(frequency);
    const slider=document.createElement('label');
    slider.className='slider';slider.htmlFor=`band-${i}`;
    const text=document.createElement('span');text.textContent=label;
    const input=document.createElement('input');
    Object.assign(input,{id:`band-${i}`,type:'range',min:'-12',max:'12',step:'0.5',value:'0'});
    input.setAttribute('aria-label',`${label} gain`);
    const output=document.createElement('output');output.htmlFor=input.id;output.textContent='0 dB';
    slider.append(text,input,output);elements.bands.append(slider);
    bandInputs.push(input);bandOutputs.push(output);
    input.addEventListener('input',()=>{state.draft.bands[i]=Number(input.value);renderControls();});

    const row=document.createElement('div');row.className='spectral-row';
    const meterLabel=document.createElement('label');meterLabel.htmlFor=`level-${i}`;meterLabel.textContent=label;
    const meter=document.createElement('meter');Object.assign(meter,{id:`level-${i}`,min:-72,max:0,value:-72});
    const meterValue=document.createElement('output');meterValue.setAttribute('aria-live','off');meterValue.textContent='—';
    row.append(meterLabel,meter,meterValue);elements.spectral.append(row);spectral.push([meter,meterValue]);
});

const NS='http://www.w3.org/2000/svg';
const left=48,right=462,top=12,bottom=140,low=50,high=8000;
const gx=f=>left+(right-left)*Math.log(f/low)/Math.log(high/low);
const gy=value=>top+(bottom-top)*(24-value)/48;
function gridItem(type,attrs,text) {
    const el=document.createElementNS(NS,type);
    for(const [name,value] of Object.entries(attrs))el.setAttribute(name,String(value));
    if(text!==undefined)el.textContent=text;
    elements['curve-grid'].append(el);
}
for(const value of [-24,-12,0,12,24]) {
    const y=gy(value);
    gridItem('line',{x1:left,x2:right,y1:y,y2:y,class:value===0?'zero':''});
    gridItem('text',{x:44,y:y+5,'text-anchor':'end'},`${value>0?'+':''}${value}`);
}
for(const value of [100,250,630,1600,4000]) {
    const x=gx(value);
    gridItem('line',{x1:x,x2:x,y1:top,y2:bottom});
    gridItem('text',{x,y:163,'text-anchor':'middle'},bandLabel(value));
}

function renderCurve() {
    const points=Array.from({length:601},(_,i)=>{
        const f=low*(high/low)**(i/600);
        return `${i?'L':'M'}${gx(f).toFixed(2)} ${gy(Math.min(24,Math.max(-24,responseDb(f,state.draft)))).toFixed(2)}`;
    });
    elements['curve-path'].setAttribute('d',points.join(' '));
    elements['curve-caption'].textContent=state.draft.mode==='eq'?'Predicted EQ, trim, low cut and notches. The graph shows the draft settings.':`EQ preview. ${MODE_LABELS[state.draft.mode]} uses the analog output.`;
}

function notice(text,error=false) {
    elements['link-status'].textContent=text;
    elements['link-status'].dataset.error=String(error);
}

// Older firmware has no air notch. Without a guitar everything can be tried.
const airAvailable=()=>!state.link||Boolean(state.link.channel.info?.airNotch);
const fitGuitar=settings=>validate(airAvailable()?settings:{...settings,airNotch:0,airDepth:0});

function dirty() { return !sameSettings(state.draft,state.confirmed); }

function renderControls() {
    for(const input of modes)input.checked=input.value===state.draft.mode;
    for(const [i,input] of bandInputs.entries()) {
        input.value=String(state.draft.bands[i]);
        input.setAttribute('aria-valuetext',formatGain(state.draft.bands[i]));
        bandOutputs[i].textContent=formatGain(state.draft.bands[i]);
    }
    elements.trim.value=String(state.draft.trim);
    elements.trim.setAttribute('aria-valuetext',formatGain(state.draft.trim));
    elements['trim-value'].textContent=formatGain(state.draft.trim);
    const show=(id,value,text)=>{elements[id].value=String(value);elements[id].setAttribute('aria-valuetext',text);elements[`${id}-value`].textContent=text;};
    show('low-cut',state.draft.lowCut||15,state.draft.lowCut?`${state.draft.lowCut} Hz`:'Off');
    show('notch',state.draft.notch,state.draft.notch?`${Math.round(notchHz(state.draft.notch))} Hz`:'Off');
    show('notch-depth',state.draft.notchDepth,formatGain(state.draft.notchDepth));
    show('air-notch',state.draft.airNotch||AIR.min-1,state.draft.airNotch?`${state.draft.airNotch} Hz`:'Off');
    show('air-depth',state.draft.airDepth,formatGain(state.draft.airDepth));
    elements['air-notch'].disabled=!airAvailable();elements['air-depth'].disabled=!state.draft.airNotch;elements['air-note'].hidden=airAvailable();
    show('body',state.draft.body,formatGain(state.draft.body));
    elements['notch-depth'].disabled=!state.draft.notch;elements.invert.checked=state.draft.invert;
    for(const button of presetButtons)button.setAttribute('aria-pressed',String(PRESETS[button.dataset.preset].every((v,i)=>state.draft.bands[i]===v)));
    const busy=state.phase!=='idle';
    elements['path-settings'].disabled=busy;elements['eq-settings'].disabled=busy;
    const live=Boolean(state.link);
    elements.apply.disabled=busy||!dirty()||(!live&&state.context!=='demo');
    elements.revert.disabled=busy||!dirty();
    elements['connect-ble'].disabled=!support.ble||busy||live;
    elements['connect-usb'].disabled=!support.usb||busy||live;
    elements['usb-vid'].disabled=busy||live;elements['usb-pid'].disabled=busy||live;
    elements.disconnect.hidden=!live;
    elements.disconnect.disabled=state.phase==='closing';
    elements.demo.hidden=state.context==='demo';elements.demo.disabled=busy;
    elements['mode-indicator'].dataset.mode=state.context;
    elements['mode-indicator'].textContent=live?state.link.kind:state.context==='demo'?'Demo':'Disconnected';
    elements['device-name'].textContent=state.deviceName;
    const path=MODE_LABELS[state.confirmed.mode];
    const label=state.context==='demo'?'Demo active path':live?'Confirmed active path':'Last confirmed path';
    elements['audio-status'].textContent=`${label} · ${path}${dirty()?' · Draft changes':''}`;
    renderCurve();
    for(const listener of listeners)listener(state.draft);
    const channel=state.link?.channel??null;
    if(channel!==announced){announced=channel;for(const listener of linkListeners)listener(channel);}
}

// The other screens read the draft and may put values into it. Nothing reaches the guitar before Apply.
export const guitar = {
    get draft() { return state.draft; },
    get busy() { return state.phase!=='idle'; },
    edit(change) { if(state.phase!=='idle')return false;state.draft=fitGuitar({...state.draft,...change});render();return true; },
    get airNotch() { return airAvailable(); },
    get mode() { return state.confirmed.mode; },
    onDraft(listener) { listeners.add(listener);listener(state.draft); },
    onLink(listener) { linkListeners.add(listener);listener(announced); }
};

function renderMeter() {
    const demo=state.context==='demo';
    const analyzing=state.confirmed.mode!=='direct';
    const sample=demo&&analyzing?{valid:true,clip:false,peak:-16,bands:[-27,-22,-25,-31,-35]}:
        Date.now()-state.telemetryAt<2500?state.telemetry:null;
    const valid=Boolean(sample?.valid)&&(demo||state.link)&&analyzing;
    const peak=valid&&sample.peak!==-128?sample.peak:null;
    elements.peak.value=peak===null?-72:Math.max(-72,peak);
    elements['peak-value'].textContent=peak===null?'—':`${peak} dBFS`;
    for (const [i,[meter,output]] of spectral.entries()) {
        const level=valid&&sample.bands[i]!==-128?sample.bands[i]:null;
        meter.value=level===null?-72:Math.max(-72,level);
        output.textContent=level===null?'—':`${level} dBFS`;
    }
    elements.clip.hidden=!(valid&&sample.clip);
    elements['meter-status'].textContent=demo?(valid?'Demo · invented example levels':'Demo · digital meter rests in Direct mode'):
        !state.link?'Connect the guitar to read live levels.':!analyzing?'Direct mode · digital meter is idle':valid?'Live · digitized input levels':'Waiting for a current meter reading…';
    const power=state.telemetry;
    let battery='Battery · waiting';
    if (demo) battery='Demo battery · 78%';
    else if (!state.link) battery='Battery · unavailable';
    else if (power) battery=`${power.charging?'Charging':'Battery'} · ${power.battery===null?(power.millivolts?`${(power.millivolts/1000).toFixed(2)} V`:'level unavailable'):`${power.battery}%`}`;
    if(elements.battery.textContent!==battery)elements.battery.textContent=battery;
}

function render() { renderControls();renderMeter(); }

function reportState(settings) {
    const wasDirty=dirty();
    state.confirmed=validate(settings);
    if(!wasDirty)state.draft=validate(settings);
    render();
}

async function disconnect(message, error=false) {
    const old=state.link;
    if(!old) return;
    const thisRequest=++state.request;
    state.link=null;
    state.phase='closing';state.context='device';state.deviceName='Guitar disconnected';
    state.deviceDraft=dirty()?validate(state.draft):null;
    state.telemetry=null;state.telemetryAt=0;
    notice(message,error);render();
    try { await old.channel.close(); }
    finally { if(thisRequest===state.request){state.phase='idle';render();} }
}

async function connect(kind) {
    if(state.phase!=='idle'||state.link||!(kind==='Bluetooth'?support.ble:support.usb))return;
    let filter;
    if(kind==='USB-C'){
        try { filter={usbVendorId:parseUsbId(elements['usb-vid'].value),usbProductId:parseUsbId(elements['usb-pid'].value)}; }
        catch(error){notice(error.message,true);return;}
    }
    const request=++state.request;
    state.phase='connecting';notice(`Choose your guitar in the ${kind} prompt.`);renderControls();
    let provisional=null;
    const callbacks={onState:settings=>{
        if(request===state.request&&state.link)reportState(settings);
    },onMeter:sample=>{
        if(request!==state.request)return;
        provisional=sample;
        if(state.link){state.telemetry=sample;state.telemetryAt=Date.now();renderMeter();}
    },onDisconnect:error=>{
        if(request===state.request&&state.link)void disconnect(error.message,true);
    }};
    try {
        const open=kind==='Bluetooth'?await connectBluetooth(navigator.bluetooth,callbacks):await connectUSB(navigator.serial,callbacks,filter);
        if(request!==state.request){await open.channel.close();return;}
        if(open.channel.closed)throw new Error('The guitar disconnected during setup.');
        state.link={...open,kind};state.context='device';state.deviceName=open.name;
        state.confirmed=validate(open.settings);
        state.draft=fitGuitar(state.deviceDraft||open.settings);
        state.telemetry=provisional;state.telemetryAt=Date.now();
        notice(dirty()?'Connected. Review the retained draft before applying.':`Connected over ${kind}.`);
    } catch(error) {
        notice(error.name==='NotFoundError'?'Connection cancelled.':error.message||'Could not connect to the guitar.',error.name!=='NotFoundError');
    } finally {
        if(request===state.request){state.phase='idle';render();}
    }
}

async function apply() {
    if(!dirty()||state.phase!=='idle')return;
    const desired=validate(state.draft);
    if(state.context==='demo'){
        state.confirmed=desired;
        notice(saveDemo()?'Demo settings applied and saved on this device.':'Demo settings applied for this session.');render();return;
    }
    if(!state.link)return;
    const request=state.request;
    state.phase='applying';notice('Waiting for the guitar to confirm…');renderControls();
    try {
        const confirmed=await state.link.channel.apply(desired);
        if(request!==state.request)return;
        state.confirmed=validate(confirmed);state.draft=validate(confirmed);state.deviceDraft=null;
        notice('Settings confirmed by the guitar.');
    } catch(error) {
        if(request===state.request)await disconnect(state.link?.kind==='Bluetooth'&&error instanceof DOMException?'The guitar refused the change. Hold the button on its panel for 5 seconds, connect within one minute and accept the pairing.':error.message||'Could not confirm changes. Reconnect to read guitar settings.',true);
    } finally {
        if(request===state.request){state.phase='idle';render();}
    }
}

for(const mode of modes)mode.addEventListener('change',()=>{if(mode.checked){state.draft.mode=mode.value;renderControls();}});
for(const button of presetButtons)button.addEventListener('click',()=>{state.draft.bands=[...PRESETS[button.dataset.preset]];renderControls();});
elements.trim.addEventListener('input',()=>{state.draft.trim=Number(elements.trim.value);renderControls();});
elements['low-cut'].addEventListener('input',()=>{const value=Number(elements['low-cut'].value);state.draft.lowCut=value<20?0:value;renderControls();});
elements.notch.addEventListener('input',()=>{
    const value=Number(elements.notch.value);
    if(value&&!state.draft.notch)state.draft.notchDepth=-12;
    if(!value)state.draft.notchDepth=0;
    state.draft.notch=value;renderControls();
});
elements['notch-depth'].addEventListener('input',()=>{state.draft.notchDepth=Number(elements['notch-depth'].value);renderControls();});
elements['air-notch'].addEventListener('input',()=>{
    const value=Number(elements['air-notch'].value),on=value>=AIR.min;
    if(on&&!state.draft.airNotch)state.draft.airDepth=AIR.startDepth;
    if(!on)state.draft.airDepth=0;
    state.draft.airNotch=on?value:0;renderControls();
});
elements['air-depth'].addEventListener('input',()=>{state.draft.airDepth=Number(elements['air-depth'].value);renderControls();});
elements.body.addEventListener('input',()=>{state.draft.body=Number(elements.body.value);renderControls();});
elements.invert.addEventListener('change',()=>{state.draft.invert=elements.invert.checked;renderControls();});
elements.revert.addEventListener('click',()=>{state.draft=validate(state.confirmed);if(state.context==='device')state.deviceDraft=null;notice('Draft reverted.');render();});
elements.apply.addEventListener('click',()=>void apply());
elements['connect-ble'].addEventListener('click',()=>void connect('Bluetooth'));
elements['connect-usb'].addEventListener('click',()=>void connect('USB-C'));
elements.disconnect.addEventListener('click',()=>void disconnect('Guitar disconnected. Unsent settings are retained as a draft.'));
elements.demo.addEventListener('click',async()=>{
    if(state.phase!=='idle')return;
    if(state.link)await disconnect('Guitar disconnected.');
    state.context='demo';state.deviceName='No guitar connected';state.confirmed=loadDemo();state.draft=validate(state.confirmed);
    notice('Demo mode. Changes stay on this device.');render();
});

if(!window.isSecureContext) elements['browser-help'].textContent='Live connections require HTTPS or localhost. Demo controls are available here.';
else if(!support.ble&&!support.usb)elements['browser-help'].textContent='This browser offers demo mode. To control the guitar, use Chrome on Android, or Chrome or Edge on a PC. On an iPhone or iPad this needs a separate app.';
else if(support.ble&&!support.usb)elements['browser-help'].textContent='Bluetooth is available in this browser. For control over USB-C, use Chrome or Edge on a PC.';
else if(!support.ble&&support.usb)elements['browser-help'].textContent='USB-C is available in this browser. Bluetooth is not.';
render();
setInterval(()=>{if(state.link&&state.telemetry)renderMeter();},1000);

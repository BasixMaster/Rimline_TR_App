// Entry point: screens, theme, offline support and installation.
import { guitar } from './app.mjs';
import * as engine from './engine.mjs';
import { showSound } from './view-sound.mjs';
import { showTuner } from './view-tuner.mjs';
import { showRecord } from './view-record.mjs';
import { showAuto } from './view-autoeq.mjs';
import { showProfile } from './view-profile.mjs';
import './view-update.mjs';

const $ = id => document.getElementById(id);
const views = [...document.querySelectorAll('[data-view]')], tabs = [...document.querySelectorAll('[data-tab]')];
const withSource = new Set(['eq', 'tuner', 'record']), withDraft = new Set(['guitar', 'eq']);
const screens = { eq: showSound, tuner: showTuner, record: showRecord, auto: showAuto, profile: showProfile };
let current = null;

function show() {
    const name = views.some(v => v.dataset.view === location.hash.slice(1)) ? location.hash.slice(1) : 'guitar';
    if (name === current) return;
    screens[current]?.(false);
    current = name;
    for (const view of views) view.hidden = view.dataset.view !== name;
    for (const tab of tabs) { if (tab.dataset.tab === name) tab.setAttribute('aria-current', 'page'); else tab.removeAttribute('aria-current'); }
    $('source-bar').hidden = !withSource.has(name);
    document.title = `${tabs.find(t => t.dataset.tab === name).textContent} · Rimline TR`;
    draftBar(); screens[name]?.(true); scrollTo(0, 0);
}

function draftBar() { $('submit-bar').hidden = !withDraft.has(current) || ($('apply').disabled && $('revert').disabled); }

guitar.onDraft(settings => { engine.setEq(settings); draftBar(); });
addEventListener('hashchange', show);
show();

$('theme').addEventListener('click', () => {
    const root = document.documentElement, dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem('rimline-tr-theme', root.dataset.theme); } catch { /* Lasts for this visit only. */ }
});

if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('./sw.js').catch(() => { /* The app still works online. */ });

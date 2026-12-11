'use strict';
// Cliente do celular: desenha a grade e envia os toques para o host.
// Roda no navegador do celular ou dentro do app Android (que expõe window.FBTDeckApp).
const $ = (id) => document.getElementById(id);
const vibrate = (p) => {
  if (window.FBTDeckApp) window.FBTDeckApp.vibrate(Array.isArray(p) ? p[0] : p);
  else if (navigator.vibrate) navigator.vibrate(p);
};
const deckEl = $('deck');
const TOKEN_KEY = 'fbtdeck-token';
let token = null;
try { token = localStorage.getItem(TOKEN_KEY); } catch {}
// Veio do QR code da configuração: o endereço traz o token (#t=...). Guarda e limpa da barra.
{
  const m = /(?:^#|&)t=([^&]+)/.exec(location.hash);
  if (m) {
    token = decodeURIComponent(m[1]);
    try { localStorage.setItem(TOKEN_KEY, token); } catch {}
    history.replaceState(null, '', location.pathname + location.search);
  }
}

let ws = null, layout = null, opened = false, failures = 0, lastPong = 0;
const els = new Map(); // id -> elemento da tecla

// ---------- pareamento ----------
function showPair(msg = '') {
  $('pair').hidden = false;
  $('pairMsg').textContent = msg;
  setTimeout(() => $('pin').focus(), 50);
}
$('pairForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('pairMsg').textContent = '';
  try {
    const r = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: $('pin').value }) });
    const j = await r.json();
    if (!r.ok) return showPair(j.error || 'Erro');
    token = j.token;
    try { localStorage.setItem(TOKEN_KEY, token); } catch {}
    $('pair').hidden = true;
    failures = 0;
    connect();
  } catch { showPair('Não foi possível falar com o PC.'); }
});
$('repair').onclick = () => { try { localStorage.removeItem(TOKEN_KEY); } catch {} if (ws) ws.close(); token = null; showPair(); };

// ---------- conexão ----------
function connect() {
  if (!token) return showPair();
  opened = false;
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?t=${encodeURIComponent(token)}`);
  ws.onopen = () => { opened = true; failures = 0; lastPong = Date.now(); setConn(true); };
  ws.onmessage = (e) => handle(JSON.parse(e.data));
  ws.onclose = () => {
    setConn(false);
    if (!opened && ++failures >= 3) $('repair').hidden = false;
    if (token) setTimeout(connect, Math.min(5000, 500 * (failures + 1)));
  };
}
function setConn(on) { $('dot').classList.toggle('on', on); if (on) $('repair').hidden = true; }
setInterval(() => {
  if (!ws || ws.readyState !== 1) return;
  if (Date.now() - lastPong > 30000) return ws.close(); // conexão "zumbi": reconecta
  ws.send('{"type":"ping"}');
}, 10000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && (!ws || ws.readyState > 1)) connect();
});
const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));

function handle(m) {
  if (m.type === 'layout') { layout = m; build(); pager(); }
  else if (m.type === 'key') { const el = els.get(m.key.id); if (el) paint(el, m.key); }
  else if (m.type === 'feedback') feedback(m.id, m.kind);
  else if (m.type === 'pong') lastPong = Date.now();
}

// ---------- grade ----------
function build() {
  deckEl.textContent = '';
  els.clear();
  deckEl.style.gridTemplateColumns = `repeat(${layout.cols}, var(--k))`;
  deckEl.style.gridAutoRows = 'var(--k)';
  for (const k of layout.keys) {
    const el = document.createElement('div');
    el.className = 'key';
    el.dataset.id = k.id;
    el.innerHTML = '<img alt=""><div class="t"></div>';
    bindTouch(el);
    els.set(k.id, el);
    paint(el, k);
    deckEl.appendChild(el);
  }
  resize();
}

function resize() {
  if (!layout) return;
  const r = deckEl.getBoundingClientRect();
  const gapRatio = 0.12;
  const kW = r.width / (layout.cols + (layout.cols + 1) * gapRatio);
  const kH = r.height / (layout.rows + (layout.rows + 1) * gapRatio);
  const k = Math.floor(Math.min(kW, kH));
  deckEl.style.setProperty('--k', k + 'px');
  deckEl.style.gap = Math.round(k * gapRatio) + 'px';
  document.documentElement.style.setProperty('--k', k + 'px');
  for (const el of els.values()) if (el._view) paintTitle(el, el._view);
}
window.addEventListener('resize', resize);

function assetUrl(src) {
  return src && src.startsWith('/asset/') ? `${src}?t=${encodeURIComponent(token)}` : src;
}

function paint(el, k) {
  el._view = k;
  el.classList.toggle('empty', !!(k.empty || k.missing));
  el.style.backgroundColor = k.bg || '';
  const img = el.firstChild;
  const src = assetUrl(k.image) || '';
  if (img.getAttribute('src') !== src) { if (src) img.src = src; else img.removeAttribute('src'); }
  img.style.visibility = src ? 'visible' : 'hidden';
  paintTitle(el, k);
}

function paintTitle(el, k) {
  const t = el.children[1];
  t.textContent = k.show === false ? '' : (k.title || '');
  t.className = 't ' + (k.align || 'bottom');
  const keyPx = parseFloat(getComputedStyle(deckEl).getPropertyValue('--k')) || 72;
  t.style.fontSize = ((k.size || 12) * keyPx / 84).toFixed(1) + 'px';
  t.style.color = k.color || '#fff';
}

function feedback(id, kind) {
  const el = els.get(id);
  if (!el) return;
  const f = document.createElement('div');
  f.className = 'fb ' + kind;
  f.textContent = kind === 'ok' ? '✓' : '!';
  el.appendChild(f);
  setTimeout(() => f.remove(), 1000);
  if (kind === 'alert') vibrate([60]);
}

// ---------- toques (multitoque, cada tecla segue seu próprio dedo) ----------
function bindTouch(el) {
  let pointer = null;
  const up = (e) => {
    if (pointer !== e.pointerId) return;
    pointer = null;
    el.classList.remove('pressed');
    send({ type: 'release', id: el.dataset.id });
  };
  el.addEventListener('pointerdown', (e) => {
    if (pointer !== null || el.classList.contains('empty')) return;
    pointer = e.pointerId;
    try { el.setPointerCapture(e.pointerId); } catch {}
    el.classList.add('pressed');
    vibrate(10);
    send({ type: 'press', id: el.dataset.id });
  });
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
}
document.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------- páginas ----------
function pager() {
  $('pager').hidden = !(layout.pages > 1);
  $('pg').textContent = `${layout.page + 1}/${layout.pages}`;
}
$('prev').onclick = () => send({ type: 'page', page: (layout.page - 1 + layout.pages) % layout.pages });
$('next').onclick = () => send({ type: 'page', page: (layout.page + 1) % layout.pages });

// ---------- dentro do app Android ----------
const inApp = !!window.FBTDeckApp;
if (inApp) {
  $('fs').hidden = true; // o app já é tela cheia
  $('switchPc').hidden = false;
  $('switchPc').onclick = () => window.FBTDeckApp.openLauncher();
}

// ---------- tela cheia (navegador do celular) ----------
const AUTO_FS_KEY = 'fbtdeck-autofs';
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
const canFs = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled) && !inApp;
const isIOS = /iP(hone|od|ad)/.test(navigator.platform) || (navigator.userAgent.includes('Mac') && 'ontouchend' in document);
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;
let autoFs = store.get(AUTO_FS_KEY, '1') === '1';

async function enterFs() {
  const el = document.documentElement;
  try {
    if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  } catch {}
  keepAwake();
}
async function exitFs() {
  try { if (document.exitFullscreen) await document.exitFullscreen(); else if (document.webkitExitFullscreen) document.webkitExitFullscreen(); } catch {}
}

function toast(text, ms = 3000) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

if (!canFs) $('fs').hidden = true;
$('fs').onclick = () => (fsElement() ? exitFs() : enterFs());

// Tela cheia automática: o navegador só permite entrar em tela cheia a partir de um toque.
document.addEventListener('pointerdown', () => {
  if (canFs && autoFs && !fsElement() && $('sheet').hidden && $('pair').hidden) enterFs();
}, true);
if (canFs && autoFs && !fsElement()) setTimeout(() => toast('Toque na tela para entrar em tela cheia'), 800);

// Painel de opções
$('opts').hidden = inApp;
$('opts').onclick = () => {
  $('fsOpts').hidden = !canFs;
  $('iosTip').hidden = !(isIOS && !standalone);
  $('autoFs').checked = autoFs;
  $('sheet').hidden = false;
};
$('fsNow').onclick = () => { $('sheet').hidden = true; enterFs(); };
$('autoFs').onchange = () => { autoFs = $('autoFs').checked; store.set(AUTO_FS_KEY, autoFs ? '1' : '0'); };
$('sheetClose').onclick = () => ($('sheet').hidden = true);
$('sheetRepair').onclick = () => { $('sheet').hidden = true; $('repair').onclick(); };
if (isIOS && !standalone && !store.get('fbtdeck-iostip', '')) {
  store.set('fbtdeck-iostip', '1');
  setTimeout(() => $('opts').onclick(), 1200); // mostra a dica uma vez no iPhone
}

// ---------- tela sempre ligada ----------
let wakeLock = null;
async function keepAwake() {
  try { if (!wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.onrelease = () => (wakeLock = null); } } catch {}
}
document.addEventListener('visibilitychange', () => !document.hidden && keepAwake());

connect();

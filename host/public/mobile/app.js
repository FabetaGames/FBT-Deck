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
  if (m.type === 'layout') { layout = m; build(); pager(); if (slideDir) slideIn(); }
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
// ---------- toques e arrastar para trocar de página ----------
// Cada dedo é seguido separadamente (multitoque). Com "arrastar para trocar de página" ligado e mais de
// uma página, o botão só é acionado quando o dedo NÃO arrasta: no toque rápido (press+release ao soltar)
// ou ao segurar parado por 150 ms (press na hora; release ao soltar, para ações de "segurar").
const HOLD_MS = 150, SLOP = 12, SWIPE_MIN = 60;
const touches = new Map(); // pointerId -> estado
let swipeLock = false;      // só um arrasto de página por vez
const swipeActive = () => swipeEnabled && layout && layout.pages > 1;

function keyAt(target) {
  const el = target && target.closest ? target.closest('.key') : null;
  return el && !el.classList.contains('empty') ? el : null;
}
function doPress(t) {
  if (!t.key || t.pressed) return;
  t.pressed = true;
  vibrate(10);
  send({ type: 'press', id: t.key.dataset.id });
}
function endTouch(t, cancelled) {
  clearTimeout(t.timer);
  if (t.key) t.key.classList.remove('pressed');
  if (t.swiping) {
    swipeLock = false;
    const dx = t.lastX - t.x;
    if (!cancelled && Math.abs(dx) >= SWIPE_MIN) {
      slideOut(dx < 0 ? 1 : -1);
      return;
    }
    deckEl.style.transition = 'transform .15s';
    deckEl.style.transform = '';
    return;
  }
  if (!t.key) return;
  if (!t.pressed && !cancelled) doPress(t);                 // toque rápido
  if (t.pressed) send({ type: 'release', id: t.key.dataset.id });
}
deckEl.addEventListener('pointerdown', (e) => {
  const key = keyAt(e.target);
  const t = { id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, key, pressed: false, swiping: false, timer: null };
  touches.set(e.pointerId, t);
  try { deckEl.setPointerCapture(e.pointerId); } catch {}
  if (key) key.classList.add('pressed');
  if (!swipeActive()) { doPress(t); return; }               // sem arrastar: aciona na hora, como antes
  if (key) t.timer = setTimeout(() => { if (!t.swiping) doPress(t); }, HOLD_MS);
});
deckEl.addEventListener('pointermove', (e) => {
  const t = touches.get(e.pointerId);
  if (!t || t.pressed || !swipeActive()) return;
  const dx = e.clientX - t.x, dy = e.clientY - t.y;
  t.lastX = e.clientX;
  if (!t.swiping && Math.abs(dx) > SLOP && Math.abs(dx) > Math.abs(dy) * 1.2 && !swipeLock) {
    t.swiping = true;
    swipeLock = true;
    clearTimeout(t.timer);
    if (t.key) t.key.classList.remove('pressed');
  }
  if (t.swiping) {
    deckEl.style.transition = 'none';
    deckEl.style.transform = `translateX(${dx * 0.6}px)`;
  } else if (Math.abs(dy) > SLOP * 2) {                     // mexeu muito na vertical: não é toque nem arrasto
    clearTimeout(t.timer);
    if (t.key) t.key.classList.remove('pressed');
    t.key = null;
  }
});
const finish = (cancelled) => (e) => {
  const t = touches.get(e.pointerId);
  if (!t) return;
  touches.delete(e.pointerId);
  endTouch(t, cancelled);
};
deckEl.addEventListener('pointerup', finish(false));
deckEl.addEventListener('pointercancel', finish(true));

// Animação: a página atual sai para o lado; quando o novo layout chega, a próxima entra do outro lado.
let slideDir = 0;
function slideOut(dir) {
  slideDir = dir;
  deckEl.style.transition = 'transform .12s ease-in, opacity .12s';
  deckEl.style.transform = `translateX(${dir > 0 ? -40 : 40}%)`;
  deckEl.style.opacity = '0';
  send({ type: 'page', page: (layout.page + dir + layout.pages) % layout.pages });
  setTimeout(() => { if (slideDir) slideIn(); }, 600); // se a resposta demorar, volta ao normal
}
function slideIn() {
  const dir = slideDir;
  slideDir = 0;
  deckEl.style.transition = 'none';
  deckEl.style.transform = `translateX(${dir > 0 ? 40 : -40}%)`;
  deckEl.style.opacity = '0';
  void deckEl.offsetWidth;
  deckEl.style.transition = 'transform .16s ease-out, opacity .16s';
  deckEl.style.transform = '';
  deckEl.style.opacity = '';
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
var swipeEnabled = store.get('fbtdeck-swipe', '1') === '1'; // arrastar para os lados troca de página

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
$('opts').hidden = false;
$('opts').onclick = () => {
  $('fsOpts').hidden = !canFs;
  $('iosTip').hidden = !(isIOS && !standalone);
  $('autoFs').checked = autoFs;
  $('swipeOpt').checked = swipeEnabled;
  $('sheet').hidden = false;
};
$('fsNow').onclick = () => { $('sheet').hidden = true; enterFs(); };
$('autoFs').onchange = () => { autoFs = $('autoFs').checked; store.set(AUTO_FS_KEY, autoFs ? '1' : '0'); };
$('swipeOpt').onchange = () => { swipeEnabled = $('swipeOpt').checked; store.set('fbtdeck-swipe', swipeEnabled ? '1' : '0'); };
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

window.FABETA_PFX = 'com.obsreplay.streamdock.';
/* OBS Replay Buffer — plugin para Stream Dock / Stream Deck SDK (JS)
 * Fala com o OBS via obs-websocket v5 (OBS 28+).
 */
const PFX = window.FABETA_PFX || 'com.obsreplay.streamdock.';
const ACTION_TOGGLE = PFX + 'toggle';
const ACTION_SAVE = PFX + 'save';
const EVENT_SUB_OUTPUTS = 1 << 6; // inclui ReplayBufferStateChanged / ReplayBufferSaved
const RECONNECT_MS = 3000;
const REQUEST_TIMEOUT_MS = 5000;

/* ---------- SHA-256 + Base64 em JS puro (não depende de contexto seguro) ---------- */
function sha256Bytes(msg) {
  const K = new Uint32Array([
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
  const H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  const len = msg.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(msg); padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor((len * 8) / 4294967296));
  dv.setUint32(padded.length - 4, (len * 8) >>> 0);
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i-15],7) ^ rotr(w[i-15],18) ^ (w[i-15] >>> 3);
      const s1 = rotr(w[i-2],17) ^ rotr(w[i-2],19) ^ (w[i-2] >>> 10);
      w[i] = (w[i-16] + s0 + w[i-7] + s1) >>> 0;
    }
    let [a,b,c,d,e,f,g,h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e,6) ^ rotr(e,11) ^ rotr(e,25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a,2) ^ rotr(a,13) ^ rotr(a,22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0]+=a; H[1]+=b; H[2]+=c; H[3]+=d; H[4]+=e; H[5]+=f; H[6]+=g; H[7]+=h;
  }
  const out = new Uint8Array(32), odv = new DataView(out.buffer);
  H.forEach((v, i) => odv.setUint32(i * 4, v));
  return out;
}
const utf8 = (s) => new TextEncoder().encode(s);
function b64(bytes) { let s = ''; bytes.forEach((b) => (s += String.fromCharCode(b))); return btoa(s); }
// auth = base64(sha256( base64(sha256(password + salt)) + challenge ))
function obsAuth(password, salt, challenge) {
  const secret = b64(sha256Bytes(utf8(password + salt)));
  return b64(sha256Bytes(utf8(secret + challenge)));
}

/* ---------- Estado ---------- */
// Assina: General(1) Scenes(4) Inputs(8) Transitions(16) Outputs(64) SceneItems(128) Ui(1024)
const EVENT_SUBS = 1 | 4 | 8 | 16 | 64 | 128 | 1024;
const A = {
  TOGGLE: ACTION_TOGGLE, SAVE: ACTION_SAVE,
  RECORD: PFX + 'record', STREAM: PFX + 'stream', SCENE: PFX + 'scene', SOURCES: PFX + 'sources',
  MUTE: PFX + 'mute', TRANSITION: PFX + 'transition', STUDIO: PFX + 'studio', STUDIO_TRANS: PFX + 'studio-transition', HOTKEY: PFX + 'hotkey',
  SHORTCUT: PFX + 'shortcut', MONITOR: PFX + 'monitor',
  NEW_BROWSER: PFX + 'new-browser', NEW_MEDIA: PFX + 'new-media', NEW_AUDIO: PFX + 'new-audio', NEW_CAPTURE: PFX + 'new-capture'
};
const STATEFUL = new Set([A.TOGGLE, A.RECORD, A.STREAM, A.SCENE, A.SOURCES, A.MUTE, A.MONITOR, A.TRANSITION, A.STUDIO, A.STUDIO_TRANS]);

let host = null; // adaptador do aparelho (Stream Dock/Elgato/Ulanzi)
const ctxs = new Map();      // context -> { action, settings }
let cfg = { host: '127.0.0.1', port: 4455, password: '' };
let obs = null, identified = false, reconnectTimer = null;
const cache = { replay: false, record: false, stream: false, studio: false, program: '', preview: '', transition: '' };
let connState = 'disconnected'; // disconnected | connecting | connected | auth_failed
let lastError = '';
const pending = new Map();
let reqCounter = 0;
const piContexts = new Set();
let refreshTimer = null;

const hasUsers = () => ctxs.size > 0 || piContexts.size > 0;

function normalizeCfg(s) {
  s = s || {};
  return { host: (s.host || '127.0.0.1').trim(), port: parseInt(s.port, 10) || 4455, password: s.password || '' };
}

/* ---------- OBS WebSocket ---------- */
function setConn(state, err) { connState = state; lastError = err || ''; try { broadcastStatus(); } catch (e) {} }

let connectStartedAt = 0, lastRx = 0;
function obsConnect() {
  clearTimeout(reconnectTimer); reconnectTimer = null;
  try { obsClose(); } catch (e) {}
  if (!hasUsers()) return;
  setConn('connecting');
  connectStartedAt = Date.now(); lastRx = Date.now();
  let sock;
  try { sock = new WebSocket(`ws://${cfg.host}:${cfg.port}`); }
  catch (e) { setConn('disconnected', String(e)); scheduleReconnect(); return; }
  obs = sock;
  sock.onmessage = (ev) => { lastRx = Date.now(); try { onObsMessage(sock, ev); } catch (e) {} };
  sock.onerror = () => {};
  sock.onclose = (ev) => {
    if (obs !== sock) return;
    obs = null; identified = false;
    // a nova tentativa é agendada ANTES de qualquer limpeza: um erro ali não pode matar a reconexão
    if (ev.code === 4009) { scheduleReconnect(10000); } else { scheduleReconnect(); }
    try { failPending('Conexão fechada'); } catch (e) {}
    try { resetCache(); refreshAll(); } catch (e) {}
    if (ev.code === 4009) setConn('auth_failed', 'Senha incorreta');
    else setConn('disconnected', 'Sem conexão com o OBS');
  };
}

function obsClose() {
  if (obs) { const s = obs; obs = null; s.onclose = null; try { s.close(); } catch (e) {} }
  identified = false; failPending('Conexão fechada');
}

function scheduleReconnect(ms) { clearTimeout(reconnectTimer); reconnectTimer = setTimeout(obsConnect, ms || RECONNECT_MS); }

// Vigia de conexão: se algo travar (OBS fechado e outro aberto, conexão meio-aberta, Hello que nunca chega...), reconecta sozinho.
let pinging = false;
typeof setInterval === 'function' && setInterval(() => {
  try {
    if (!hasUsers()) return;
    const now = Date.now();
    if (!obs) { if (!reconnectTimer) obsConnect(); return; }                                   // nada agendado: tenta já
    if (!identified) { if (now - connectStartedAt > 8000) obsConnect(); return; }               // conectou mas não identificou
    if (now - lastRx > 12000 && !pinging) {                                                     // silêncio: testa se ainda responde
      pinging = true;
      obsRequest('GetVersion').then(() => { pinging = false; }, () => { pinging = false; obsConnect(); });
    }
  } catch (e) {}
}, 4000);

function resetCache() {
  Object.assign(cache, { replay: false, record: false, stream: false, studio: false, program: '', preview: '', transition: '' });
}

async function loadInitialState() {
  const q = async (type, fn) => { try { fn(await obsRequest(type)); } catch (e) {} };
  await Promise.all([
    q('GetReplayBufferStatus', (d) => { cache.replay = !!d.outputActive; }),
    q('GetRecordStatus', (d) => { cache.record = !!d.outputActive; }),
    q('GetStreamStatus', (d) => { cache.stream = !!d.outputActive; }),
    q('GetCurrentProgramScene', (d) => { cache.program = d.currentProgramSceneName || d.sceneName || ''; }),
    q('GetStudioModeEnabled', (d) => { cache.studio = !!d.studioModeEnabled; }),
    q('GetCurrentSceneTransition', (d) => { cache.transition = d.transitionName || ''; })
  ]);
  if (cache.studio) await q('GetCurrentPreviewScene', (d) => { cache.preview = d.currentPreviewSceneName || d.sceneName || ''; });
  refreshAll();
}

function onObsMessage(sock, ev) {
  let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
  switch (m.op) {
    case 0: { // Hello
      const id = { op: 1, d: { rpcVersion: 1, eventSubscriptions: EVENT_SUBS } };
      if (m.d.authentication) {
        id.d.authentication = obsAuth(cfg.password, m.d.authentication.salt, m.d.authentication.challenge);
      }
      sock.send(JSON.stringify(id));
      break;
    }
    case 2: // Identified
      identified = true; setConn('connected'); loadInitialState(); break;
    case 5: onObsEvent(m.d.eventType, m.d.eventData || {}); break;
    case 7: { // RequestResponse
      const p = pending.get(m.d.requestId); if (!p) break;
      pending.delete(m.d.requestId); clearTimeout(p.timer);
      if (m.d.requestStatus.result) p.resolve(m.d.responseData || {});
      else p.reject(Object.assign(new Error(m.d.requestStatus.comment || 'Erro'), { code: m.d.requestStatus.code }));
      break;
    }
  }
}

function onObsEvent(type, d) {
  switch (type) {
    case 'ReplayBufferStateChanged': cache.replay = !!d.outputActive; break;
    case 'RecordStateChanged': cache.record = !!d.outputActive; break;
    case 'StreamStateChanged': cache.stream = !!d.outputActive; break;
    case 'CurrentProgramSceneChanged': cache.program = d.sceneName || ''; break;
    case 'CurrentPreviewSceneChanged': cache.preview = d.sceneName || ''; break;
    case 'StudioModeStateChanged': cache.studio = !!d.studioModeEnabled; if (!cache.studio) cache.preview = ''; break;
    case 'CurrentSceneTransitionChanged': cache.transition = d.transitionName || ''; break;
    case 'InputMuteStateChanged': case 'InputAudioMonitorTypeChanged': case 'SceneItemEnableStateChanged':
    case 'SceneItemCreated': case 'SceneItemRemoved': case 'InputRemoved': case 'InputCreated': break;
    default: return;
  }
  scheduleRefresh();
}

function obsRequest(type, data) {
  return new Promise((resolve, reject) => {
    if (!obs || !identified) return reject(new Error('OBS desconectado'));
    const id = 'r' + (++reqCounter);
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Tempo esgotado')); }, REQUEST_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    obs.send(JSON.stringify({ op: 6, d: { requestType: type, requestId: id, requestData: data } }));
  });
}
function failPending(msg) {
  for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new Error(msg)); }
  pending.clear();
}

/* ---------- Estado dos botões ---------- */
async function itemStates(items) {
  const res = await Promise.all((items || []).map(async (it) => {
    // cada cópia da mesma fonte tem um id próprio no OBS; botões antigos (sem id) procuram pelo nome
    const byId = async (id) => ({ id, enabled: !!(await obsRequest('GetSceneItemEnabled', { sceneName: it.scene, sceneItemId: id })).sceneItemEnabled });
    try {
      if (it.id != null) { try { return Object.assign({ scene: it.scene, source: it.source }, await byId(it.id)); } catch (e) { /* item recriado: tenta pelo nome */ } }
      const { sceneItemId } = await obsRequest('GetSceneItemId', { sceneName: it.scene, sourceName: it.source });
      return Object.assign({ scene: it.scene, source: it.source }, await byId(sceneItemId));
    } catch (e) { return null; }
  }));
  return res.filter(Boolean); // mantém a ordem da lista
}
async function muteStates(names) {
  const out = [];
  await Promise.all((names || []).map(async (n) => {
    try { out.push({ name: n, muted: !!(await obsRequest('GetInputMute', { inputName: n })).inputMuted }); } catch (e) {}
  }));
  return out;
}

const MON_NONE = 'OBS_MONITORING_TYPE_NONE', MON_ONLY = 'OBS_MONITORING_TYPE_MONITOR_ONLY', MON_BOTH = 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT';
async function monitorStates(names) {
  const out = [];
  await Promise.all((names || []).map(async (n) => {
    try { const t = (await obsRequest('GetInputAudioMonitorType', { inputName: n })).monitorType; out.push({ name: n, on: !!t && t !== MON_NONE }); } catch (e) {}
  }));
  return out;
}

async function computeState(info) {
  const s = info.settings;
  switch (info.action) {
    case A.TOGGLE: return cache.replay ? 1 : 0;
    case A.RECORD: return cache.record ? 1 : 0;
    case A.STREAM: return cache.stream ? 1 : 0;
    case A.STUDIO: case A.STUDIO_TRANS: return cache.studio ? 1 : 0;
    case A.SCENE: { const cur = s.target === 'preview' ? cache.preview : cache.program; return cur && [s.scene, s.scene2, s.scene3].filter(Boolean).includes(cur) ? 1 : 0; }
    case A.TRANSITION: return s.transition && cache.transition === s.transition ? 1 : 0;
    case A.SOURCES: {
      const st = await itemStates(s.items); if (!st.length) return 0;
      // alternar individual: o ícone segue a 1ª fonte da lista; nos outros modos, verde = todas visíveis
      return ((s.mode || 'toggle') === 'toggle' ? st[0].enabled : st.every((x) => x.enabled)) ? 1 : 0;
    }
    case A.MUTE: { const st = await muteStates(s.inputs); return st.length && st.every((x) => x.muted) ? 1 : 0; }
    case A.MONITOR: { const st = await monitorStates(s.inputs); return st.length && st.every((x) => x.on) ? 1 : 0; }
  }
  return null;
}

const lastPair = new Map();   // contexto -> última cena (1 ou 2) em que o botão esteve
function nextScene(s, context) {
  const cur = s.target === 'preview' ? cache.preview : cache.program;
  if (cur === s.scene) return s.scene2;
  if (cur === s.scene2) return s.scene;
  // está em outra cena (ex.: a Cena 3 do "segurar"): volta para a cena 1/2 em que estava antes
  return (context && lastPair.get(context)) || s.scene;
}
function titleFor(info, context) {
  const s = info.settings;
  if (s.showTitle === false) return undefined;
  if (info.action === A.SCENE) {
    if (s.scene && s.scene2) return nextScene(s, context);   // mostra para qual cena o clique vai levar
    return s.scene || undefined;
  }
  if (info.action === A.TRANSITION) return s.transition || undefined;
  return undefined;
}

async function refreshContext(context) {
  const info = ctxs.get(context); if (!info || !host) return;
  if (!STATEFUL.has(info.action)) return;
  let st = 0;
  if (identified) { try { st = await computeState(info); } catch (e) { st = 0; } }
  if (st === null) return;
  host.render(context, st, titleFor(info, context), info.action === A.SCENE || info.action === A.TRANSITION);
}
function refreshAll() { for (const c of ctxs.keys()) refreshContext(c); }
function scheduleRefresh() { clearTimeout(refreshTimer); refreshTimer = setTimeout(refreshAll, 40); }

function broadcastStatus() { for (const c of piContexts) sendStatusToPI(c); }
function sendStatusToPI(context) {
  const info = ctxs.get(context);
  if (host) host.toPI(context, info ? info.action : '', { event: 'status', status: connState, error: lastError, replayActive: cache.replay, cfg });
}

/* ---------- Criação de fontes ---------- */
const AUDIO_IN = ['wasapi_input_capture', 'coreaudio_input_capture', 'pulse_input_capture', 'alsa_input_capture'];
const AUDIO_OUT = ['wasapi_output_capture', 'coreaudio_output_capture', 'pulse_output_capture'];
const VIDEO_DEV = ['dshow_input', 'av_capture_input_v2', 'av_capture_input', 'v4l2_input'];

function sourceSpec(action, s) {
  switch (action) {
    case A.NEW_BROWSER:
      return { kinds: ['browser_source'], base: 'Navegador',
        settings: { url: s.url || 'https://obsproject.com', width: parseInt(s.width, 10) || 1920, height: parseInt(s.height, 10) || 1080 } };
    case A.NEW_MEDIA:
      if (s.type === 'image') return { kinds: ['image_source'], base: 'Imagem', settings: { file: s.path || '' } };
      if (s.type === 'media') return { kinds: ['ffmpeg_source'], base: 'Mídia', settings: { local_file: s.path || '', is_local_file: true, looping: !!s.loop } };
      return { kinds: VIDEO_DEV, base: 'Câmera', settings: {}, filter: s.filter, device: true, forcePick: true };
    case A.NEW_AUDIO:
      return s.direction === 'output'
        ? { kinds: AUDIO_OUT, base: 'Áudio (saída)', settings: {}, filter: s.filter, device: true }
        : { kinds: AUDIO_IN, base: 'Áudio (entrada)', settings: {}, filter: s.filter, device: true };
    case A.NEW_CAPTURE:
      if (s.mode === 'game') return { kinds: ['game_capture'], base: 'Jogo', settings: { capture_mode: s.filter ? 'window' : 'any_fullscreen' }, filter: s.filter, device: true };
      if (s.mode === 'monitor') return { kinds: ['monitor_capture', 'screen_capture', 'pipewire-desktop-capture-source', 'xshm_input'], base: 'Monitor', settings: {}, filter: s.filter, device: true, macType: 0 };
      return { kinds: ['window_capture', 'xcomposite_input', 'screen_capture'], base: 'Janela', settings: {}, filter: s.filter, device: true, macType: 1 };
  }
}
function deviceProp(kind, spec) {
  if (kind.startsWith('dshow_input')) return 'video_device_id';
  if (kind.startsWith('av_capture_input')) return 'device';
  if (kind === 'v4l2_input') return 'device_id';
  if (/_(input|output)_capture$/.test(kind) && kind !== 'window_capture' && kind !== 'monitor_capture') return 'device_id';
  if (kind === 'window_capture' || kind === 'game_capture') return 'window';
  if (kind === 'xcomposite_input') return 'capture_window';
  if (kind === 'monitor_capture') return 'monitor_id';
  if (kind === 'xshm_input') return 'screen';
  if (kind === 'screen_capture') return spec.macType === 1 ? 'window' : 'display_uuid';
  return null;
}
async function pickKind(cands) {
  const kinds = (await obsRequest('GetInputKindList', { unversioned: false })).inputKinds || [];
  for (const c of cands) { const k = kinds.find((x) => x === c) || kinds.find((x) => x.startsWith(c)); if (k) return k; }
  throw new Error('Tipo de fonte indisponível neste sistema');
}
async function createSource(action, s) {
  const spec = sourceSpec(action, s);
  const kind = await pickKind(spec.kinds);
  const settings = Object.assign({}, spec.settings);
  if (kind === 'screen_capture') settings.type = spec.macType === 1 ? 1 : 0;
  const scene = s.scene || (await obsRequest('GetCurrentProgramScene')).currentProgramSceneName;
  const base = (s.name && s.name.trim()) || spec.base + (spec.filter ? ' - ' + spec.filter : '');
  let name = base, created = false;
  for (let i = 1; i <= 30 && !created; i++) {
    name = i === 1 ? base : base + ' ' + i;
    try {
      await obsRequest('CreateInput', { sceneName: scene, inputName: name, inputKind: kind, inputSettings: settings, sceneItemEnabled: true });
      created = true;
    } catch (e) { if (e.code !== 601) throw e; } // 601 = nome já existe
  }
  if (!created) throw new Error('Não foi possível criar a fonte');
  let warn = false;
  if (spec.device) {
    const prop = deviceProp(kind, spec);
    if (prop) {
      try {
        const items = (await obsRequest('GetInputPropertiesListPropertyItems', { inputName: name, propertyName: prop })).propertyItems || [];
        const f = (spec.filter || '').toLowerCase();
        let hit = f ? items.find((i) => String(i.itemName).toLowerCase().includes(f)) : null;
        if (!hit && !f && spec.forcePick) hit = items.find((i) => i.itemEnabled !== false && i.itemValue);
        if (hit) await obsRequest('SetInputSettings', { inputName: name, inputSettings: { [prop]: hit.itemValue }, overlay: true });
        else if (f) warn = true;
      } catch (e) { if (spec.filter) warn = true; }
    }
  }
  return { name, warn };
}

/* ---------- Atalhos do Windows ----------
 * Uma página web não consegue apertar teclas do Windows. Quem aperta é o plugin pequeno "Fabeta Atalhos" (um .exe que o
 * Stream Deck/Stream Dock abre sozinho; na Ulanzi, abra à mão), que atende em http://127.0.0.1:47600/keys. */
async function sendShortcut(s) {
  const combo = String(s.combo || '').trim();
  if (!combo) throw new Error('Atalho não definido');
  const base = 'http://127.0.0.1:' + (parseInt(s.helperPort, 10) || 47600);
  let res;
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 5000) : null;
  try {
    res = await fetch(base + '/keys', { method: 'POST', body: JSON.stringify({ combo }), headers: { 'Content-Type': 'text/plain' }, signal: ctl ? ctl.signal : undefined });
  } catch (e) { throw new Error('Fabeta Atalhos não está rodando'); }
  finally { if (timer) clearTimeout(timer); }
  let j = {}; try { j = await res.json(); } catch (e) {}
  if (!res.ok || j.ok === false) throw new Error(j.error || 'Falha ao apertar o atalho');
}

/* ---------- Teclas ---------- */
const pendingRestore = new Set();   // contextos cujas fontes foram ocultadas segurando o botão
const holdSaved = new Map(), sceneChain = new Map();
const holdTimers = new Map(), longFired = new Set();
const clearHold = (c) => { if (holdTimers.has(c)) { clearTimeout(holdTimers.get(c)); holdTimers.delete(c); } };
const holdExtras = (s) => (Array.isArray(s.extras) ? s.extras : []).filter((e) => e && e.action && (e.when === 'hold' || e.when === 'both'));
const hasLong = (info) => primaryHold(info) || holdExtras(info.settings).length > 0;
const primaryHold = (info) => {
  const s = info.settings;
  if (info.action === A.SOURCES) return Array.isArray(s.longItems) && s.longItems.length > 0;
  if (info.action === A.SCENE) return !!s.scene3;
  if (info.action === A.STUDIO) return s.holdTransition !== false;
  return false;
};
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function fire(context, kind) {
  const info = ctxs.get(context); if (!info) return;
  if (!identified) { host.alert(context); obsConnect(); return; }
  let failed = null;
  try {
    // 1) ação principal (no "segurar", só se ela tiver função de segurar)
    if (kind !== 'long' || primaryHold(info)) await runAction(context, info.action, info.settings, kind, '');
  } catch (e) { failed = e; }
  // 2) ações extras em sequência (uma falha não impede as seguintes)
  const extras = (Array.isArray(info.settings.extras) ? info.settings.extras : [])
    .map((e, i) => [e, i]).filter(([e]) => e && e.action && (kind === 'long' ? (e.when === 'hold' || e.when === 'both') : e.when !== 'hold'));
  for (const [e, i] of extras) {
    try {
      const d = parseInt(e.delay, 10); if (d > 0) await sleepMs(Math.min(d, 60000));
      await runAction(context, PFX + e.action, e.settings || {}, 'short', '#x' + i);
    } catch (err) { failed = failed || err; }
  }
  if (failed) { host.alert(context); refreshContext(context); }
  else scheduleRefresh();
}
async function runAction(context, action, s, kind, skey) {
  {
    switch (action) {
      case A.TOGGLE: { cache.replay = !!(await obsRequest('ToggleReplayBuffer')).outputActive; refreshAll(); break; }
      case A.SAVE: await obsRequest('SaveReplayBuffer'); host.ok(context); break;
      case A.RECORD: { cache.record = !!(await obsRequest('ToggleRecord')).outputActive; refreshAll(); break; }
      case A.STREAM: { cache.stream = !!(await obsRequest('ToggleStream')).outputActive; refreshAll(); break; }
      case A.STUDIO:
        if (kind === 'long') {   // segurar: dispara a transição Preview -> Programa
          if (!cache.studio) throw new Error('Modo Estúdio desligado');
          await obsRequest('TriggerStudioModeTransition'); host.ok(context); break;
        }
        await obsRequest('SetStudioModeEnabled', { studioModeEnabled: !cache.studio }); break;
      case A.STUDIO_TRANS:
        // Preview -> Programa (só funciona com o modo Estúdio ligado; senão o OBS recusa e o botão mostra o alerta)
        if (!cache.studio) throw new Error('Modo Estúdio desligado');
        if (s.transition) {
          await obsRequest('SetCurrentSceneTransition', { transitionName: s.transition });
          if (parseInt(s.duration, 10) > 0) await obsRequest('SetCurrentSceneTransitionDuration', { transitionDuration: parseInt(s.duration, 10) });
        }
        await obsRequest('TriggerStudioModeTransition');
        break;
      case A.SCENE: {
        // Lê a cena atual direto do OBS na hora do clique (não confia só no cache) e processa um clique por vez
        const ck = context + skey;
        const prev = sceneChain.get(ck) || Promise.resolve();
        const job = prev.catch(() => {}).then(async () => {
          const isPrev = s.target === 'preview';
          try {
            const d = await obsRequest(isPrev ? 'GetCurrentPreviewScene' : 'GetCurrentProgramScene');
            const cur = isPrev ? (d.currentPreviewSceneName || d.sceneName) : (d.currentProgramSceneName || d.sceneName);
            if (isPrev) cache.preview = cur || ''; else cache.program = cur || '';
          } catch (e) { /* mantém o cache */ }
          const target = kind === 'long' ? s.scene3 : (s.scene2 ? nextScene(s, ck) : s.scene);   // clique: alterna A⇄B; segurar: cena 3
          if (!target) throw new Error('Cena não escolhida');
          await obsRequest(isPrev ? 'SetCurrentPreviewScene' : 'SetCurrentProgramScene', { sceneName: target });
          if (isPrev) cache.preview = target; else cache.program = target;
          if (target === s.scene || target === s.scene2) lastPair.set(ck, target);
          refreshAll();
        });
        sceneChain.set(ck, job);
        await job;
        break; }
      case A.TRANSITION:
        if (!s.transition) throw new Error('Transição não escolhida');
        await obsRequest('SetCurrentSceneTransition', { transitionName: s.transition });
        if (parseInt(s.duration, 10) > 0) await obsRequest('SetCurrentSceneTransitionDuration', { transitionDuration: parseInt(s.duration, 10) });
        break;
      case A.SOURCES: {
        // clique normal usa a lista principal; segurar o botão usa a lista "longItems" (se existir)
        const long = kind === 'long';
        const st = await itemStates(long ? s.longItems : s.items);
        if (!st.length) throw new Error('Nenhuma fonte encontrada');
        const mode = (long ? (s.holdMode || 'hide_restore') : s.mode) || 'toggle';
        const key = (x) => x.scene + '#' + x.id;
        if (mode === 'hide_restore') {   // segurar: oculta tudo; segurar de novo: volta ao último estado salvo
          const saved = holdSaved.get(context + skey);
          if (st.some((x) => x.enabled)) holdSaved.set(context + skey, Object.fromEntries(st.map((x) => [key(x), x.enabled])));
          const restoring = !st.some((x) => x.enabled);
          if (restoring) pendingRestore.delete(context + skey); else pendingRestore.add(context + skey);
          const r2 = await Promise.allSettled(st.map((x) => obsRequest('SetSceneItemEnabled', { sceneName: x.scene, sceneItemId: x.id,
            sceneItemEnabled: restoring ? (saved && key(x) in saved ? saved[key(x)] : true) : false })));
          if (r2.some((x) => x.status === 'rejected')) throw new Error('Falha em alguma fonte');
          break;
        }
        // 1º clique depois de ocultar tudo segurando: volta ao estado anterior; os próximos cliques agem normalmente
        if (!long && pendingRestore.has(context + skey)) {
          pendingRestore.delete(context + skey);
          const saved = holdSaved.get(context + skey);
          if (s.restoreOnClick !== false && saved && st.every((x) => !x.enabled)) {
            const r3 = await Promise.allSettled(st.map((x) => obsRequest('SetSceneItemEnabled', { sceneName: x.scene, sceneItemId: x.id,
              sceneItemEnabled: key(x) in saved ? saved[key(x)] : true })));
            if (r3.some((x) => x.status === 'rejected')) throw new Error('Falha em alguma fonte');
            break;
          }
        }
        // toggle = cada fonte inverte sozinha; toggle_all = todas juntas; show/hide = força
        const want = (x) => mode === 'show' ? true : mode === 'hide' ? false : mode === 'toggle_all' ? !st.every((y) => y.enabled) : !x.enabled;
        const r = await Promise.allSettled(st.map((x) => obsRequest('SetSceneItemEnabled', { sceneName: x.scene, sceneItemId: x.id, sceneItemEnabled: want(x) })));
        if (r.some((x) => x.status === 'rejected')) throw new Error('Falha em alguma fonte');
        if (!long && Array.isArray(s.longItems) && s.longItems.length) {   // guarda o resultado do clique como "último estado visível" para o segurar restaurar
          const snap = Object.fromEntries(st.map((x) => [key(x), want(x)]));
          if (Object.values(snap).some(Boolean)) holdSaved.set(context + skey, snap);
        }
        break;
      }
      case A.MUTE: {
        const st = await muteStates(s.inputs);
        if (!st.length) throw new Error('Nenhum áudio encontrado');
        const mode = s.mode || 'toggle';
        // "toggle": cada áudio inverte sozinho (mudo vira ligado e ligado vira mudo); "toggle_all": todos juntos
        const want = (x) => mode === 'mute' ? true : mode === 'unmute' ? false : mode === 'toggle_all' ? !st.every((y) => y.muted) : !x.muted;
        const r = await Promise.allSettled(st.map((x) => obsRequest('SetInputMute', { inputName: x.name, inputMuted: want(x) })));
        if (r.some((x) => x.status === 'rejected')) throw new Error('Falha em algum áudio');
        break;
      }
      case A.MONITOR: {
        const st = await monitorStates(s.inputs);
        if (!st.length) throw new Error('Nenhum áudio encontrado');
        const mode = s.mode || 'toggle';
        const onType = s.monitorType === 'only' ? MON_ONLY : MON_BOTH;
        // "toggle": cada áudio inverte sozinho; "toggle_all": todos juntos (se algum estiver desligado, liga todos)
        const want = (x) => mode === 'on' ? true : mode === 'off' ? false : mode === 'toggle_all' ? !st.every((y) => y.on) : !x.on;
        const r = await Promise.allSettled(st.map((x) => obsRequest('SetInputAudioMonitorType', { inputName: x.name, monitorType: want(x) ? onType : MON_NONE })));
        if (r.some((x) => x.status === 'rejected')) throw new Error('Falha em algum áudio');
        break;
      }
      case A.HOTKEY:
        if (!s.hotkey) throw new Error('Atalho não escolhido');
        if (!(await nativeHotkey(s.hotkey, s.hotkeyContext))) {
          await obsRequest('TriggerHotkeyByName', s.hotkeyContext ? { hotkeyName: s.hotkey, contextName: s.hotkeyContext } : { hotkeyName: s.hotkey });
        }
        host.ok(context);
        break;
      case A.SHORTCUT: await sendShortcut(s); host.ok(context); break;
      case A.NEW_BROWSER: case A.NEW_MEDIA: case A.NEW_AUDIO: case A.NEW_CAPTURE: {
        const r = await createSource(action, s);
        (r.warn ? host.alert : host.ok)(context);
        break;
      }
    }
  }
}



/* ---------- Atalhos -> chamadas nativas do OBS ----------
 * Disparar atalhos (TriggerHotkeyByName) de dentro do WebSocket roda fora da thread da interface do OBS e
 * pode travar a troca de cena/áudio. Sempre que existe uma chamada nativa equivalente, usamos ela. */
const HK_NATIVE = {
  'OBSBasic.StartStreaming': 'StartStream', 'OBSBasic.StopStreaming': 'StopStream',
  'OBSBasic.StartRecording': 'StartRecord', 'OBSBasic.StopRecording': 'StopRecord',
  'OBSBasic.PauseRecording': 'PauseRecord', 'OBSBasic.UnpauseRecording': 'ResumeRecord',
  'OBSBasic.SplitFile': 'SplitRecordFile',
  'OBSBasic.StartReplayBuffer': 'StartReplayBuffer', 'OBSBasic.StopReplayBuffer': 'StopReplayBuffer',
  'ReplayBuffer.Save': 'SaveReplayBuffer',
  'OBSBasic.StartVirtualCam': 'StartVirtualCam', 'OBSBasic.StopVirtualCam': 'StopVirtualCam',
  'OBSBasic.Transition': 'TriggerStudioModeTransition'
};
async function nativeHotkey(name, ctx) {
  try {
    if (HK_NATIVE[name]) { await obsRequest(HK_NATIVE[name]); return true; }
    switch (name) {
      case 'OBSBasic.SelectScene':
        if (!ctx) return false;
        await obsRequest(cache.studio ? 'SetCurrentPreviewScene' : 'SetCurrentProgramScene', { sceneName: ctx }); return true;
      case 'OBSBasic.EnablePreviewProgram': await obsRequest('SetStudioModeEnabled', { studioModeEnabled: true }); return true;
      case 'OBSBasic.DisablePreviewProgram': await obsRequest('SetStudioModeEnabled', { studioModeEnabled: false }); return true;
      case 'OBSBasic.TogglePreviewProgram': await obsRequest('SetStudioModeEnabled', { studioModeEnabled: !cache.studio }); return true;
      case 'native.browser.refresh':
        await obsRequest('PressInputPropertiesButton', { inputName: ctx, propertyName: 'refreshnocache' }); return true;
      case 'libobs.mute': case 'libobs.unmute':
        if (!ctx) return false;
        await obsRequest('SetInputMute', { inputName: ctx, inputMuted: name === 'libobs.mute' }); return true;
    }
    const mm = /^native\.media\.(play|pause|restart|stop|next|previous)$/.exec(name);
    if (mm && ctx) { await obsRequest('TriggerMediaInputAction', { inputName: ctx, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_' + mm[1].toUpperCase() }); return true; }
    const m = /^libobs\.(show|hide)_scene_item\.(.+)$/.exec(name);
    if (m && ctx) {
      const { sceneItemId } = await obsRequest('GetSceneItemId', { sceneName: ctx, sourceName: m[2] });
      await obsRequest('SetSceneItemEnabled', { sceneName: ctx, sceneItemId, sceneItemEnabled: m[1] === 'show' });
      return true;
    }
  } catch (e) {
    if (e.code >= 500 && e.code <= 503) return true; // já estava ligado/desligado/pausado: equivale a um atalho sem efeito
    throw e;
  }
  return false;
}

/* ---------- Atalhos do OBS (nomes em português, agrupados como no OBS) ---------- */
const HK_GLOBAL = {
  'OBSBasic.StartStreaming': ['Transmissão', 'Iniciar transmissão'],
  'OBSBasic.StopStreaming': ['Transmissão', 'Encerrar transmissão'],
  'OBSBasic.ForceStopStreaming': ['Transmissão', 'Forçar encerramento da transmissão'],
  'OBSBasic.StartRecording': ['Gravação', 'Iniciar gravação'],
  'OBSBasic.StopRecording': ['Gravação', 'Parar gravação'],
  'OBSBasic.PauseRecording': ['Gravação', 'Pausar gravação'],
  'OBSBasic.UnpauseRecording': ['Gravação', 'Retomar gravação'],
  'OBSBasic.SplitFile': ['Gravação', 'Dividir arquivo de gravação'],
  'OBSBasic.StartReplayBuffer': ['Buffer de repetição', 'Iniciar buffer de repetição'],
  'OBSBasic.StopReplayBuffer': ['Buffer de repetição', 'Parar buffer de repetição'],
  'ReplayBuffer.Save': ['Buffer de repetição', 'Salvar replay'],
  'OBSBasic.StartVirtualCam': ['Câmera virtual', 'Iniciar câmera virtual'],
  'OBSBasic.StopVirtualCam': ['Câmera virtual', 'Parar câmera virtual'],
  'OBSBasic.EnablePreview': ['Pré-visualização', 'Ativar pré-visualização'],
  'OBSBasic.DisablePreview': ['Pré-visualização', 'Desativar pré-visualização'],
  'OBSBasic.EnablePreviewProgram': ['Modo Estúdio', 'Ativar modo Estúdio'],
  'OBSBasic.DisablePreviewProgram': ['Modo Estúdio', 'Desativar modo Estúdio'],
  'OBSBasic.TogglePreviewProgram': ['Modo Estúdio', 'Alternar modo Estúdio'],
  'OBSBasic.Transition': ['Modo Estúdio', 'Transição'],
  'OBSBasic.ResetStats': ['Geral', 'Redefinir estatísticas']
};
const HK_INPUT = { 'libobs.mute': 'Mutar', 'libobs.unmute': 'Desmutar', 'libobs.push-to-mute': 'Push-to-mute', 'libobs.push-to-talk': 'Push-to-talk' };
const KEY_NAMES = { ESCAPE: 'Esc', RETURN: 'Enter', ENTER: 'Enter', BACKSPACE: 'Backspace', SPACE: 'Espaço', PAGEUP: 'PgUp', PAGEDOWN: 'PgDn', BRACKETLEFT: '[', BRACKETRIGHT: ']', MINUS: '-', EQUAL: '=', COMMA: ',', PERIOD: '.', SLASH: '/', BACKSLASH: '\\', SEMICOLON: ';', APOSTROPHE: "'", ASCIITILDE: '~', QUOTELEFT: '`' };
function fmtBinding(b) {
  if (!b || !b.key || b.key === 'OBS_KEY_NONE') return '';
  let k = String(b.key).replace(/^OBS_KEY_/, '');
  k = KEY_NAMES[k] || k.replace(/^NUM(\d)/, 'Num $1');
  return [b.control && 'Ctrl', b.alt && 'Alt', b.shift && 'Shift', b.command && 'Cmd', k].filter(Boolean).join('+');
}
function fmtBindings(list) { return (list || []).map(fmtBinding).filter(Boolean).join(' / '); }
function parseBindingsStr(str) {
  try { const o = JSON.parse(str); return fmtBindings(Array.isArray(o) ? o : o.bindings); } catch (e) { return ''; }
}
async function listHotkeys() {
  const names = new Set((await obsRequest('GetHotkeyList')).hotkeys || []);
  const out = [], used = new Set();
  const push = (group, label, name, context, alt) => { out.push({ group, label, name, context: context || '', alt: alt || [], key: '' }); used.add(name); (alt || []).forEach((x) => used.add(x)); };
  for (const [n, [g, l]] of Object.entries(HK_GLOBAL)) if (names.has(n)) push(g, l, n);
  const q = async (t, d) => { try { return await obsRequest(t, d); } catch (e) { return {}; } };
  const scenes = ((await q('GetSceneList')).scenes || []).map((x) => x.sceneName).reverse();
  const perScene = await Promise.all(scenes.map(async (sc) => {
    const items = (await q('GetSceneItemList', { sceneName: sc })).sceneItems || [];
    const kids = {};
    await Promise.all(items.filter((i) => i.isGroup).map(async (g) => { kids[g.sourceName] = (await q('GetGroupSceneItemList', { sceneName: g.sourceName })).sceneItems || []; }));
    return { sc, items, kids };
  }));
  for (const { sc, items, kids } of perScene) {
    push(sc, 'Mudar de cena', 'OBSBasic.SelectScene', sc);
    const seen = new Set();
    const addItem = (it, ctx, suffix) => {
      const k = ctx + '|' + it.sourceName; if (seen.has(k)) return; seen.add(k);
      const id = it.sceneItemId;
      push(sc, `Mostrar '${it.sourceName}'${suffix}`, 'libobs.show_scene_item.' + it.sourceName, ctx, id != null ? ['libobs.show_scene_item.' + id] : []);
      push(sc, `Ocultar '${it.sourceName}'${suffix}`, 'libobs.hide_scene_item.' + it.sourceName, ctx, id != null ? ['libobs.hide_scene_item.' + id] : []);
    };
    for (const it of items) {
      addItem(it, sc, '');
      if (it.isGroup) (kids[it.sourceName] || []).forEach((c) => addItem(c, it.sourceName, ` (grupo ${it.sourceName})`));
    }
  }
  const inputs = (await q('GetInputList')).inputs || [];
  for (const inp of inputs) {
    const k = inp.inputKind || '', n = inp.inputName;
    if (AUDIO_KIND_RE.test(k)) {
      push(n, 'Mutar', 'libobs.mute', n); push(n, 'Desmutar', 'libobs.unmute', n);
      if (names.has('libobs.push-to-mute')) push(n, 'Push-to-mute', 'libobs.push-to-mute', n);
      if (names.has('libobs.push-to-talk')) push(n, 'Push-to-talk', 'libobs.push-to-talk', n);
    }
    if (/^(ffmpeg_source|vlc_source)/.test(k)) {
      [['play', 'Reproduzir'], ['pause', 'Pausar'], ['restart', 'Reiniciar'], ['stop', 'Parar'], ['next', 'Próximo'], ['previous', 'Anterior']]
        .forEach(([a, l]) => push(n, l, 'native.media.' + a, n));
    }
    if (k === 'browser_source') push(n, 'Atualizar cache do navegador', 'native.browser.refresh', n);
  }
  for (const n of names) {
    if (used.has(n) || n in HK_INPUT || n === 'OBSBasic.SelectScene') continue;
    const m = /^OBSBasic\.QuickTransition\.(\d+)$/.exec(n);
    out.push({ group: 'Outros', label: m ? 'Transição rápida ' + m[1] : n, name: n, context: '', alt: [], key: '' });
  }
  // teclas dos atalhos globais (ficam no perfil do OBS); atalhos de cena/fonte ficam na coleção de cenas
  await Promise.all(out.filter((r) => !r.context && !r.name.startsWith('native.')).map(async (r) => {
    const v = (await q('GetProfileParameter', { parameterCategory: 'Hotkeys', parameterName: r.name })).parameterValue;
    if (v) r.key = parseBindingsStr(v);
  }));
  return out;
}

/* ---------- Listas para a tela de configuração ---------- */
const AUDIO_KIND_RE = /(wasapi|pulse|coreaudio|alsa|jack|audio|ffmpeg_source|vlc_source|browser_source|dshow_input|av_capture|sndio|oss_|application)/i;
async function listData(what, arg) {
  switch (what) {
    case 'scenes': return ((await obsRequest('GetSceneList')).scenes || []).map((x) => x.sceneName).reverse();
    case 'items': {
      const out = [];
      // mesma fonte repetida na cena: cada cópia vira "(1ª cópia)", "(2ª cópia)"... e é identificada pelo id do item
      const tagged = (list) => {
        const total = {}, seen = {};
        list.forEach((i) => { total[i.sourceName] = (total[i.sourceName] || 0) + 1; });
        return list.map((i) => {
          seen[i.sourceName] = (seen[i.sourceName] || 0) + 1;
          return Object.assign({}, i, { tag: total[i.sourceName] > 1 ? ` (${seen[i.sourceName]}ª cópia)` : '' });
        });
      };
      const list = tagged((await obsRequest('GetSceneItemList', { sceneName: arg })).sceneItems || []);
      for (const it of list) {
        if (it.isGroup) {
          out.push({ scene: arg, source: it.sourceName, id: it.sceneItemId, tag: it.tag, label: it.sourceName + it.tag + ' (grupo)' });
          try {
            const g = tagged((await obsRequest('GetGroupSceneItemList', { sceneName: it.sourceName })).sceneItems || []);
            g.forEach((c) => out.push({ scene: it.sourceName, source: c.sourceName, id: c.sceneItemId, tag: c.tag, label: it.sourceName + ' › ' + c.sourceName + c.tag }));
          } catch (e) {}
        } else out.push({ scene: arg, source: it.sourceName, id: it.sceneItemId, tag: it.tag, label: it.sourceName + it.tag });
      }
      return out;
    }
    case 'inputs': return ((await obsRequest('GetInputList')).inputs || []).map((x) => ({ name: x.inputName, audio: AUDIO_KIND_RE.test(x.inputKind || '') }));
    case 'transitions': return ((await obsRequest('GetSceneTransitionList')).transitions || []).map((x) => x.transitionName);
    case 'hotkeys': return listHotkeys();
  }
  throw new Error('Lista desconhecida');
}
async function handleList(context, p) {
  const reply = (extra) => host.toPI(context, (ctxs.get(context) || {}).action || '',
    Object.assign({ event: 'list', what: p.what, arg: p.arg, reqId: p.reqId }, extra));
  try { reply({ data: await listData(p.what, p.arg) }); } catch (e) { reply({ error: e.message }); }
}

/* ---------- API para os adaptadores ---------- */
function applyGlobalSettings(settings) {
  const next = normalizeCfg(settings);
  const changed = next.host !== cfg.host || next.port !== cfg.port || next.password !== cfg.password;
  cfg = next;
  if (changed || !obs) obsConnect();
}

window.FabetaCore = {
  setHost(h) { host = h; },
  global: applyGlobalSettings,
  appear(context, action, settings) {
    ctxs.set(context, { action, settings: settings || {} });
    refreshContext(context);
    if (!obs) obsConnect();
  },
  settings(context, settings) {
    const info = ctxs.get(context);
    if (info) { clearHold(context); info.settings = settings || {}; refreshContext(context); }
  },
  refresh: refreshContext,
  disappear(context) {
    clearHold(context); ctxs.delete(context);
    if (!hasUsers()) { clearTimeout(reconnectTimer); obsClose(); setConn('disconnected'); }
  },
  // Botão pressionado/solto. Só a ação "Fontes" com lista de "segurar" espera o botão ser solto; as demais agem na hora.
  down(context) {
    const info = ctxs.get(context); if (!info) return;
    if (!hasLong(info)) { fire(context, 'short'); return; }
    clearHold(context); longFired.delete(context);
    const def = info.action === A.SOURCES ? 2 : 1;
    const ms = Math.max(0.3, parseFloat(info.settings.longSeconds) || def) * 1000;
    holdTimers.set(context, setTimeout(() => {
      holdTimers.delete(context); longFired.add(context);
      if (host) host.ok(context);          // confirmação visual de que o "segurar" foi reconhecido
      fire(context, 'long');
    }, ms));
  },
  up(context) {
    if (holdTimers.has(context)) { clearHold(context); fire(context, 'short'); }   // soltou antes do tempo = clique normal
    else longFired.delete(context);
  },
  click(context) { fire(context, 'short'); },   // hosts sem evento de soltar (só "clique")
  isStateful(context) { const i = ctxs.get(context); return !!i && STATEFUL.has(i.action); },
  piAppear(context) { piContexts.add(context); sendStatusToPI(context); },
  piDisappear(context) { piContexts.delete(context); },
  fromPI(context, p) {
    p = p || {};
    if (p.event === 'getStatus') { piContexts.add(context); sendStatusToPI(context); }
    else if (p.event === 'connect') {
      cfg = normalizeCfg(p.settings); piContexts.add(context);
      if (host.saveGlobal) host.saveGlobal(cfg);
      obsConnect();
    }
    else if (p.event === 'list') handleList(context, p);
  },
  shutdown() { obsClose(); }
};

/* Adaptador Stream Dock / Elgato Stream Deck (protocolo "connectElgatoStreamDeckSocket") */
(function () {
  let sd = null, pluginUUID = null;
  const send = (o) => { if (sd && sd.readyState === 1) sd.send(JSON.stringify(o)); };

  FabetaCore.setHost({
    render(context, state, title, hasTitle) {
      if (hasTitle) send({ event: 'setTitle', context, payload: title ? { title, target: 0 } : { target: 0 } });
      if (state !== null) send({ event: 'setState', context, payload: { state } });
    },
    ok(context) { send({ event: 'showOk', context }); },
    alert(context) { send({ event: 'showAlert', context }); },
    toPI(context, action, payload) { send({ event: 'sendToPropertyInspector', action, context, payload }); }
  });

  function onMessage(ev) {
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    const settings = (m.payload && m.payload.settings) || {};
    switch (m.event) {
      case 'didReceiveGlobalSettings': FabetaCore.global(settings); break;
      case 'willAppear': FabetaCore.appear(m.context, m.action, settings); break;
      case 'didReceiveSettings': FabetaCore.settings(m.context, settings); break;
      case 'willDisappear': FabetaCore.disappear(m.context); break;
      case 'keyDown': FabetaCore.down(m.context); break;
      case 'keyUp': FabetaCore.up(m.context); break;
      case 'propertyInspectorDidAppear': FabetaCore.piAppear(m.context); break;
      case 'propertyInspectorDidDisappear': FabetaCore.piDisappear(m.context); break;
      case 'sendToPlugin': FabetaCore.fromPI(m.context, m.payload); break;
    }
  }

  function connectElgatoStreamDeckSocket(port, uuid, registerEvent) {
    pluginUUID = uuid;
    sd = new WebSocket('ws://127.0.0.1:' + port);
    sd.onopen = () => { send({ event: registerEvent, uuid }); send({ event: 'getGlobalSettings', context: uuid }); };
    sd.onmessage = onMessage;
    sd.onclose = () => FabetaCore.shutdown();
  }
  window.connectSocket = window.connectElgatoStreamDeckSocket = connectElgatoStreamDeckSocket;
})();

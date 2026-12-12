// Plugins do Touch Portal no FBT Deck.
//
// Um plugin do Touch Portal é uma pasta com "entry.tp" (JSON com ações, estados e configurações)
// e um programa que se conecta por TCP em 127.0.0.1:12136, trocando uma mensagem JSON por linha.
// Aqui o FBT Deck faz o papel do Touch Portal: abre essa porta, inicia o programa do plugin e
// traduz os botões (apertar/soltar, configurações do botão) para as mensagens do Touch Portal.
// Para o resto do FBT Deck, cada plugin do Touch Portal parece um plugin normal: a "ponte"
// (createBridge) recebe os eventos que iriam para o WebSocket do plugin.
'use strict';
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');

const TP_PORT = Number(process.env.FBTDECK_TP_PORT || 12136);
const PI_MARK = '__fbt_touchportal__';

// ---------- entry.tp → manifest no formato que o FBT Deck entende ----------
function stripFolderVar(p) {
  return String(p || '').replace(/%TP_PLUGIN_FOLDER%/gi, '').replace(/\\/g, '/').replace(/^\/+/, '');
}
// Caminho de imagem do entry.tp ("%TP_PLUGIN_FOLDER%Pasta/img.png") relativo à pasta do plugin.
function relImage(entryPath, dir) {
  const rel = stripFolderVar(entryPath);
  if (!rel) return undefined;
  const folder = path.basename(dir);
  return rel.toLowerCase().startsWith(folder.toLowerCase() + '/') ? rel.slice(folder.length + 1) : rel;
}

function tpManifest(entry, dir) {
  const actions = [];
  const states = [];
  for (const c of Array.isArray(entry.categories) ? entry.categories : []) {
    if (!c || typeof c !== 'object') continue;
    const icon = relImage(c.imagepath, dir);
    for (const a of Array.isArray(c.actions) ? c.actions : []) {
      if (!a || !a.id || (a.type && !['communicate', 'execute'].includes(a.type))) continue;
      actions.push({
        UUID: String(a.id),
        Name: String(a.name || a.prefix || a.id),
        Tooltip: a.description ? String(a.description) : undefined,
        Icon: icon,
        States: [{}],
        PropertyInspectorPath: PI_MARK,
      });
    }
    for (const s of Array.isArray(c.states) ? c.states : []) {
      if (s && s.id) states.push({ id: String(s.id), desc: String(s.desc || s.id), value: s.default != null ? String(s.default) : '' });
    }
  }
  const cat0 = (entry.categories || [])[0] || {};
  return {
    Name: String(entry.name || entry.id),
    UUID: String(entry.id),
    Version: entry.version != null ? String(entry.version) : '',
    Icon: relImage(cat0.imagepath, dir),
    Actions: actions,
    __tp: { entry, states },
  };
}

// Acha a definição original de uma ação no entry.tp.
function tpAction(entry, id) {
  for (const c of entry.categories || []) for (const a of c.actions || []) if (a && a.id === id) return a;
  return null;
}

// ---------- servidor TCP (o "Touch Portal" de mentira) ----------
let server = null, serverState = 'off'; // off | starting | on | busy
const waiting = new Map(); // id do plugin → bridge
function ensureServer(log) {
  if (serverState !== 'off') return;
  serverState = 'starting';
  server = net.createServer((sock) => {
    sock.setEncoding('utf8');
    let buf = '', bridge = null;
    sock.on('data', (d) => {
      buf += d;
      if (buf.length > 8 * 1024 * 1024) return sock.destroy();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (!bridge) {
          if (m.type !== 'pair' || !waiting.has(String(m.id))) { sock.destroy(); return; }
          bridge = waiting.get(String(m.id));
          bridge._paired(sock);
        } else bridge._fromTP(m);
      }
    });
    sock.on('error', () => {});
    sock.on('close', () => { if (bridge) bridge._unpaired(sock); });
  });
  server.on('error', (e) => {
    serverState = e.code === 'EADDRINUSE' ? 'busy' : 'off';
    log(e.code === 'EADDRINUSE'
      ? `Touch Portal: a porta ${TP_PORT} já está em uso (o programa Touch Portal está aberto?). Feche o Touch Portal para usar os plugins dele no FBT Deck.`
      : `Touch Portal: ${e.message}`);
    for (const b of waiting.values()) b._serverDown();
  });
  server.listen(TP_PORT, '127.0.0.1', () => { serverState = 'on'; for (const b of waiting.values()) b._serverUp(); });
}

// Fecha a árvore de processos (o comando do plugin roda pelo shell).
function killTree(proc, sync) {
  if (!proc || proc.exitCode != null) return;
  if (process.platform === 'win32') {
    const args = ['/PID', String(proc.pid), '/T', '/F'];
    if (sync) { try { execFileSync('taskkill', args, { windowsHide: true, stdio: 'ignore', timeout: 3000 }); } catch {} }
    else execFile('taskkill', args, { windowsHide: true }, () => {});
  }
  else { try { process.kill(-proc.pid, 'SIGTERM'); } catch { try { proc.kill(); } catch {} } }
}

// ---------- ponte: um plugin do Touch Portal ↔ FBT Deck ----------
// deck: o Deck; pr: o registro do plugin no deck (pr.plugin.manifest.__tp tem o entry.tp).
function createBridge(deck, pr) {
  const p = pr.plugin;
  const { entry } = p.manifest.__tp;
  const id = String(entry.id);
  const log = (m) => deck.log(`[${p.name}] ${m}`);
  const states = new Map(p.manifest.__tp.states.map((s) => [s.id, { desc: s.desc, value: s.value }]));
  const choices = new Map();   // "dataId" ou "dataId|context" → lista de opções vinda do plugin
  const keys = new Map();      // context → { action, settings }
  const held = new Set();
  let sock = null, proc = null, closed = false, restarts = [];

  const send = (m) => { if (sock && !sock.destroyed) sock.write(JSON.stringify(m) + '\n'); };
  const pluginSettings = () => deck.profile.globalSettings[p.uuid] || {};
  const settingsList = () => {
    const vals = pluginSettings();
    return (entry.settings || []).filter((s) => s && s.name).map((s) => ({ [s.name]: vals[s.name] != null ? String(vals[s.name]) : (s.default != null ? String(s.default) : '') }));
  };

  // Valores das opções da ação, no formato do Touch Portal: [{ id, value }] (switch = "On"/"Off").
  function actionData(def, settings) {
    return (def.data || []).filter((d) => d && d.id).map((d) => {
      let v = settings[d.id];
      if (v == null) v = d.default != null ? d.default : (d.type === 'choice' && d.valueChoices && d.valueChoices[0]) || '';
      if (d.type === 'switch') v = v === true || v === 'On' || v === 'true' ? 'On' : 'Off';
      return { id: d.id, value: String(v) };
    });
  }

  function showState(context) {
    const k = keys.get(context);
    if (!k) return;
    const sid = k.settings.__state;
    if (!sid) return;
    const st = states.get(sid);
    deck._fromPlugin(pr, { event: 'setTitle', context, payload: { title: st ? st.value : '' } });
  }

  function execute(def, settings) {
    let cmd = String(def.execution_cmd || '');
    if (!cmd) return;
    const folder = path.dirname(p.dir) + path.sep;
    cmd = cmd.replace(/%TP_PLUGIN_FOLDER%/gi, folder);
    for (const d of actionData(def, settings)) cmd = cmd.split(`{$${d.id}$}`).join(d.value);
    try { spawn(cmd, { shell: true, cwd: p.dir, stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' }).unref(); }
    catch (e) { log(`não consegui executar a ação: ${e.message}`); }
  }

  function startCmd() {
    const plat = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux';
    return entry[`plugin_start_cmd_${plat}`] || entry.plugin_start_cmd || '';
  }

  function launch() {
    if (closed || proc) return;
    let cmd = String(startCmd());
    if (!cmd) { log('sem comando de início no entry.tp; esperando o plugin se conectar sozinho'); return; }
    cmd = cmd.replace(/%TP_PLUGIN_FOLDER%/gi, path.dirname(p.dir) + path.sep);
    log('iniciando (Touch Portal)');
    try {
      proc = spawn(cmd, { shell: true, cwd: p.dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    } catch (e) { log(`falhou ao iniciar: ${e.message}`); proc = null; return; }
    const me = proc;
    const pipe = (s) => s.on('data', (d) => String(d).trimEnd().split('\n').forEach((l) => l && log(l)));
    pipe(me.stdout); pipe(me.stderr);
    me.on('error', (e) => log(`erro: ${e.message}`));
    me.on('exit', (code) => {
      if (proc !== me) return;
      proc = null;
      if (closed) return;
      const now = Date.now();
      restarts = restarts.filter((t) => now - t < 60000);
      if (restarts.length >= 5) { log('caiu 5 vezes em 1 min; desistindo'); return; }
      restarts.push(now);
      if (code === 9009 || code === 127) log('o comando do plugin não foi encontrado (o plugin pode precisar do Java ou de outro programa instalado)');
      log(`saiu (código ${code}); reiniciando`);
      setTimeout(launch, 1000 * restarts.length);
    });
  }

  const bridge = {
    // ----- chamado pelo FBT Deck (como se fosse o WebSocket do plugin) -----
    send(msg) {
      const ctx = msg.context;
      switch (msg.event) {
        case 'willAppear':
          keys.set(ctx, { action: msg.action, settings: (msg.payload && msg.payload.settings) || {} });
          showState(ctx);
          break;
        case 'willDisappear':
          keys.delete(ctx);
          break;
        case 'didReceiveSettings': {
          const old = keys.get(ctx);
          const settings = (msg.payload && msg.payload.settings) || {};
          keys.set(ctx, { action: msg.action, settings });
          const def = tpAction(entry, msg.action);
          // Opção de lista mudou: o Touch Portal avisa o plugin (ex.: escolheu a cena → ele manda as fontes da cena).
          for (const d of (def && def.data) || []) {
            if (d.type === 'choice' && (!old || old.settings[d.id] !== settings[d.id])) {
              send({ type: 'listChange', pluginId: id, actionId: msg.action, listId: d.id, instanceId: ctx, value: settings[d.id] != null ? String(settings[d.id]) : '' });
            }
          }
          showState(ctx);
          break;
        }
        case 'keyDown':
        case 'keyUp': {
          const def = tpAction(entry, msg.action);
          if (!def) return;
          const settings = (msg.payload && msg.payload.settings) || {};
          if (def.type === 'execute') { if (msg.event === 'keyDown') execute(def, settings); return; }
          const base = { pluginId: id, actionId: def.id, data: actionData(def, settings) };
          // Como no Touch Portal: normal = "ao apertar" (action); "segurar" = down/up (só ações que aceitam).
          if (def.hasHoldFunctionality && settings.__hold === 'On') {
            if (msg.event === 'keyDown') { held.add(ctx); send({ type: 'down', ...base }); }
            else if (held.delete(ctx)) send({ type: 'up', ...base });
          } else if (msg.event === 'keyDown') send({ type: 'action', ...base });
          break;
        }
        case 'didReceiveGlobalSettings':
          send({ type: 'settings', values: settingsList() });
          break;
        case 'sendToPlugin': {
          const pl = msg.payload || {};
          if (pl.get === 'tpInfo') deck._fromPlugin(pr, { event: 'sendToPropertyInspector', context: ctx, payload: bridge.piInfo(ctx) });
          break;
        }
        default:
      }
    },
    // now = true ao fechar o FBT Deck (não dá tempo de esperar o plugin sair sozinho).
    close(now) {
      closed = true;
      if (waiting.get(id) === bridge) waiting.delete(id);
      send({ type: 'closePlugin', pluginId: id });
      const s = sock, pc = proc;
      sock = null; proc = null;
      if (now) { if (s) s.destroy(); killTree(pc, true); return Promise.resolve(); }
      return new Promise((resolve) => {
        setTimeout(() => {
          if (s) s.destroy();
          if (pc && pc.exitCode == null) { pc.once('exit', () => resolve()); killTree(pc); setTimeout(resolve, 3000); }
          else resolve();
        }, 300);
      });
    },

    // Dados para a tela de configuração do botão.
    piInfo(context) {
      const k = keys.get(context);
      const ref = deck._byContext(context);
      const actionId = k ? k.action : ref ? ref.k.action : null;
      const out = {};
      const def = actionId && tpAction(entry, actionId);
      for (const d of (def && def.data) || []) {
        if (d.type !== 'choice') continue;
        out[d.id] = choices.get(`${d.id}|${context}`) || choices.get(d.id) || d.valueChoices || [];
      }
      return {
        tpChoices: out,
        tpStates: [...states].map(([sid, s]) => ({ id: sid, desc: s.desc, value: s.value })),
        tpConnected: !!sock,
        tpServer: serverState,
      };
    },

    // ----- chamado pelo servidor TCP -----
    _paired(s) {
      if (sock && sock !== s) sock.destroy();
      sock = s;
      log('conectado (Touch Portal)');
      send({
        type: 'info', sdkVersion: 6, tpVersionString: '4.3', tpVersionCode: 403000,
        pluginVersion: Number(entry.version) || 1, settings: settingsList(), status: 'paired',
        currentPagePathMainDevice: 'FBT Deck',
      });
    },
    _unpaired(s) { if (sock === s) { sock = null; if (!closed) log('desconectado (Touch Portal)'); } },
    _serverUp() { launch(); },
    _serverDown() {},
    _fromTP(m) {
      switch (m.type) {
        case 'stateUpdate': {
          const sid = String(m.id);
          const st = states.get(sid) || { desc: sid, value: '' };
          st.value = m.value == null ? '' : String(m.value);
          states.set(sid, st);
          for (const [ctx, k] of keys) if (k.settings.__state === sid) showState(ctx);
          break;
        }
        case 'createState':
          if (m.id) states.set(String(m.id), { desc: String(m.desc || m.id), value: m.defaultValue != null ? String(m.defaultValue) : '' });
          break;
        case 'removeState':
          states.delete(String(m.id));
          break;
        case 'choiceUpdate':
          if (m.id && Array.isArray(m.value)) choices.set(m.instanceId ? `${m.id}|${m.instanceId}` : String(m.id), m.value.map(String));
          if (deck.pi) {
            const ref = deck._byContext(deck.pi.context);
            if (ref && keys.has(deck.pi.context)) deck._fromPlugin(pr, { event: 'sendToPropertyInspector', context: deck.pi.context, payload: bridge.piInfo(deck.pi.context) });
          }
          break;
        case 'settingUpdate':
          if (m.name) {
            const g = { ...pluginSettings(), [m.name]: m.value == null ? '' : String(m.value) };
            deck._fromPlugin(pr, { event: 'setGlobalSettings', payload: g });
          }
          break;
        case 'showNotification':
          if (m.title || m.msg) log(`aviso: ${m.title || ''} ${m.msg || ''}`.trim());
          break;
        default: // connectorUpdate, triggerEvent, updateActionData...: não se aplicam aos botões do celular
      }
    },
  };

  waiting.set(id, bridge);
  ensureServer(deck.log);
  if (serverState === 'on') launch();
  else if (serverState === 'busy') log(`não pode rodar: a porta ${TP_PORT} está ocupada (feche o programa Touch Portal)`);
  return bridge;
}

// ---------- tela de configuração do botão (gerada a partir do entry.tp) ----------
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function piHtml(plugin, actionId) {
  const { entry } = plugin.manifest.__tp;
  const def = tpAction(entry, actionId) || { data: [] };
  const fields = (def.data || []).filter((d) => d && d.id).map((d) => ({
    id: String(d.id), type: String(d.type || 'text'), label: String(d.label || d.id),
    default: d.default != null ? d.default : '', choices: Array.isArray(d.valueChoices) ? d.valueChoices.map(String) : [],
    min: d.minValue, max: d.maxValue,
  }));
  const settings = (entry.settings || []).filter((s) => s && s.name && !s.readOnly).map((s) => ({
    name: String(s.name), type: String(s.type || 'text'), default: s.default != null ? String(s.default) : '', password: !!s.isPassword,
  }));
  const data = JSON.stringify({ fields, settings, hold: !!def.hasHoldFunctionality, description: def.description || '' }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body{margin:0;padding:10px 12px;background:#17181b;color:#e8e8ea;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
label{display:block;margin:8px 0 3px;color:#9a9ca3;font-size:12px}
input,select{width:100%;box-sizing:border-box;background:#0f1012;color:#e8e8ea;border:1px solid #2a2c31;border-radius:6px;padding:6px 8px;font:inherit}
input[type=checkbox]{width:auto}
.row{display:flex;gap:8px;align-items:center}
h4{margin:14px 0 4px;font-size:11px;color:#9a9ca3;text-transform:uppercase;letter-spacing:.04em}
.note{color:#9a9ca3;font-size:12px;margin:4px 0}
.warn{color:#f0b35a;font-size:12px;margin:6px 0}
</style></head><body>
<div class="note">Plugin do <b>Touch Portal</b>: ${esc(plugin.name)}</div>
<div id="desc" class="note"></div>
<div id="warn" class="warn"></div>
<div id="fields"></div>
<div id="holdbox"></div>
<label for="__state">Mostrar no botão o valor de</label>
<select id="__state"><option value="">(nada)</option></select>
<div id="psets"></div>
<script>
var D=${data};
var ws,uuid,settings={},globals={},info={tpChoices:{},tpStates:[]};
function $(i){return document.getElementById(i)}
function save(){ws.send(JSON.stringify({event:'setSettings',context:uuid,payload:settings}))}
function saveG(){ws.send(JSON.stringify({event:'setGlobalSettings',context:uuid,payload:globals}))}
function render(){
  $('desc').textContent=D.description||'';
  var w=[];
  if(info.tpServer==='busy')w.push('O programa Touch Portal está aberto e usando a porta dele: feche-o para este plugin funcionar aqui.');
  else if(info.tpConnected===false)w.push('O plugin ainda não se conectou. Se continuar assim, veja o log (ele pode precisar do Java ou de outro programa instalado).');
  $('warn').textContent=w.join(' ');
  var f=$('fields');f.textContent='';
  D.fields.forEach(function(d){
    var l=document.createElement('label');l.textContent=d.label;l.htmlFor='f_'+d.id;f.appendChild(l);
    var v=settings[d.id]!=null?settings[d.id]:d.default,el;
    if(d.type==='choice'){
      el=document.createElement('select');
      var list=(info.tpChoices&&info.tpChoices[d.id])||d.choices;
      if(v!==''&&list.indexOf(String(v))<0)list=[String(v)].concat(list);
      list.forEach(function(c){var o=document.createElement('option');o.value=c;o.textContent=c;el.appendChild(o)});
      el.value=v;
    }else if(d.type==='switch'){
      el=document.createElement('input');el.type='checkbox';el.checked=(v===true||v==='On'||v==='true');
    }else{
      el=document.createElement('input');el.type=d.type==='number'?'number':d.type==='color'?'color':'text';
      if(d.min!=null)el.min=d.min;if(d.max!=null)el.max=d.max;el.value=v;
    }
    el.id='f_'+d.id;
    el.onchange=function(){settings[d.id]=d.type==='switch'?(el.checked?'On':'Off'):el.value;save()};
    f.appendChild(el);
  });
  var hb=$('holdbox');hb.textContent='';
  if(D.hold){var hl=document.createElement('label');hl.className='row';var hc=document.createElement('input');hc.type='checkbox';hc.checked=settings.__hold==='On';
    hc.onchange=function(){if(hc.checked)settings.__hold='On';else delete settings.__hold;save()};hl.appendChild(hc);hl.appendChild(document.createTextNode(' Segurar: age enquanto o botão está apertado'));hb.appendChild(hl)}
  var s=$('__state'),cur=settings.__state||'';s.textContent='';
  var o0=document.createElement('option');o0.value='';o0.textContent='(nada)';s.appendChild(o0);
  (info.tpStates||[]).forEach(function(st){var o=document.createElement('option');o.value=st.id;o.textContent=st.desc+(st.value!==''?' ('+st.value+')':'');s.appendChild(o)});
  s.value=cur;
  s.onchange=function(){if(s.value)settings.__state=s.value;else delete settings.__state;save()};
  var ps=$('psets');ps.textContent='';
  if(D.settings.length){
    var h=document.createElement('h4');h.textContent='Configurações do plugin (todos os botões)';ps.appendChild(h);
    D.settings.forEach(function(x){
      var l=document.createElement('label');l.textContent=x.name;ps.appendChild(l);
      var e=document.createElement('input');e.type=x.password?'password':x.type==='number'?'number':'text';
      e.value=globals[x.name]!=null?globals[x.name]:x.default;
      e.onchange=function(){globals[x.name]=e.value;saveG()};ps.appendChild(e);
    });
  }
}
function connectElgatoStreamDeckSocket(port,u,reg,inf,act){
  uuid=u;try{settings=(JSON.parse(act).payload||{}).settings||{}}catch(e){}
  ws=new WebSocket('ws://127.0.0.1:'+port);
  ws.onopen=function(){ws.send(JSON.stringify({event:reg,uuid:u}));ws.send(JSON.stringify({event:'getGlobalSettings',context:u}));ws.send(JSON.stringify({event:'sendToPlugin',context:u,action:'',payload:{get:'tpInfo'}}));render()};
  ws.onmessage=function(e){var m=JSON.parse(e.data);
    if(m.event==='didReceiveGlobalSettings'){globals=(m.payload&&m.payload.settings)||{};render()}
    else if(m.event==='sendToPropertyInspector'&&m.payload&&m.payload.tpChoices){info=m.payload;render()}
    else if(m.event==='didReceiveSettings'){settings=(m.payload&&m.payload.settings)||{};render()}};
}
</script></body></html>`;
}

module.exports = { tpManifest, tpAction, createBridge, piHtml, PI_MARK, TP_PORT, _state: () => serverState };

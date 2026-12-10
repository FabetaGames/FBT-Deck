'use strict';
const $ = (id) => document.getElementById(id);
let state = null, selected = null, piUrl = null;
const keyEls = new Map();

async function api(path, body) {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
const act = (fn) => async (...a) => { try { await fn(...a); } catch (e) { alert(e.message); } };

async function load() {
  state = await api('/api/state');
  $('pin').textContent = state.pin;
  $('urls').textContent = state.urls.join('  ·  ') || '(sem rede local detectada)';
  $('cols').value = state.layout.cols;
  $('rows').value = state.layout.rows;
  if (selected && !state.layout.keys.some((k) => k.id === selected)) selected = null;
  renderPages();
  renderGrid(state.layout);
  renderActions();
  renderSelection();
}

function renderPages() {
  const box = $('pages');
  box.textContent = '';
  const { page, pages } = state.layout;
  for (let i = 0; i < pages; i++) {
    const b = document.createElement('button');
    b.textContent = `Página ${i + 1}`;
    if (i === page) b.className = 'cur';
    b.onclick = act(async () => { await api('/api/page', { page: i }); selected = null; await load(); });
    box.appendChild(b);
  }
  const add = document.createElement('button');
  add.textContent = '+ Página';
  add.onclick = act(async () => { await api('/api/page/add', {}); selected = null; await load(); });
  box.appendChild(add);
  if (pages > 1) {
    const del = document.createElement('button');
    del.textContent = 'Excluir esta página';
    del.onclick = act(async () => {
      if (!confirm(`Excluir a página ${page + 1} e todas as teclas dela?`)) return;
      await api('/api/page/remove', { page });
      selected = null;
      await load();
    });
    box.appendChild(del);
  }
}

function renderGrid(layout) {
  const g = $('grid');
  g.textContent = '';
  keyEls.clear();
  g.style.gridTemplateColumns = `repeat(${layout.cols}, 84px)`;
  for (const k of layout.keys) {
    const b = document.createElement('button');
    b.className = 'key';
    b.innerHTML = '<img alt=""><span></span>';
    b.onclick = () => { selected = k.id; renderSelection(); };
    keyEls.set(k.id, b);
    paint(k);
    g.appendChild(b);
  }
}

function paint(k) {
  const b = keyEls.get(k.id);
  if (!b) return;
  b.classList.toggle('empty', !!k.empty);
  b.classList.toggle('sel', k.id === selected);
  const img = b.firstChild;
  if (k.image) { img.src = k.image; img.hidden = false; } else img.hidden = true;
  b.lastChild.textContent = k.show === false ? '' : (k.title || (k.missing ? 'ação ausente' : ''));
}

function renderActions() {
  const box = $('actions');
  box.textContent = '';
  if (!state.plugins.length) { box.innerHTML = '<p class="muted">Nenhum plugin encontrado.</p>'; return; }
  for (const p of state.plugins) {
    const h = document.createElement('div');
    h.className = 'plugin';
    h.textContent = `${p.plugin} · ${p.code}`;
    box.appendChild(h);
    for (const a of p.actions) {
      const b = document.createElement('button');
      b.className = 'action';
      b.innerHTML = '<img alt=""><span></span>';
      if (a.icon) b.firstChild.src = a.icon; else b.firstChild.style.visibility = 'hidden';
      b.lastChild.textContent = a.name;
      b.onclick = act(async () => {
        if (!selected) return alert('Selecione uma tecla primeiro.');
        await api('/api/key', { id: selected, action: a.uuid });
        await load();
      });
      box.appendChild(b);
    }
  }
}

function renderSelection() {
  for (const [id, b] of keyEls) b.classList.toggle('sel', id === selected);
  const pk = selected && state.profileKeys[selected];
  $('selTitle').textContent = selected ? `Tecla ${selected.replace(',', ' · ')}${pk ? '' : ' (vazia)'}` : 'Nenhuma tecla selecionada';
  $('keyTools').hidden = !pk;
  $('title').value = pk && pk.title ? pk.title : '';
  // Property Inspector: só recarrega o iframe quando a tecla/ação mudou.
  const url = pk && pk.pi ? pk.pi : null;
  if (url !== piUrl) {
    piUrl = url;
    $('pi').src = url || 'about:blank';
  }
  $('pi').classList.toggle('on', !!url);
  $('piLabel').hidden = !url;
}

$('saveTitle').onclick = act(async () => { await api('/api/title', { id: selected, title: $('title').value }); await load(); });
$('clear').onclick = act(async () => { await api('/api/key', { id: selected, action: null }); await load(); });
$('applyGrid').onclick = act(async () => { await api('/api/grid', { cols: +$('cols').value, rows: +$('rows').value }); selected = null; await load(); });
$('openPlugins').onclick = act(() => api('/api/open-plugins', {}));
$('reload').onclick = act(async () => { await api('/api/reload', {}); await load(); });

// Atualização ao vivo (mesmo canal do celular).
function live() {
  const ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'key') paint(m.key);
    else if (m.type === 'layout' && state) {
      const L = state.layout;
      if (m.cols !== L.cols || m.rows !== L.rows || m.page !== L.page || m.pages !== L.pages) { selected = null; load(); }
    }
  };
  ws.onclose = () => setTimeout(live, 2000);
}

load().then(live).catch((e) => { document.body.innerHTML = `<p style="padding:20px">Erro: ${e.message}</p>`; });

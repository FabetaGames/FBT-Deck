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
  $('urls').textContent = [...state.urls, state.localName].filter(Boolean).join('  ·  ') || '(sem rede local detectada)';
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
    if (i !== page) {
      // Soltar um botão na aba de outra página leva o botão para lá (mesma posição).
      dropTarget(b, null, {
        key: act(async (from) => {
          await api('/api/move', { from, to: from, toPage: i });
          selected = null;
          await load();
        }),
      });
    }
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
    // Botões com ação podem ser arrastados para outra posição ou para a aba de outra página.
    b.draggable = !!state.profileKeys[k.id];
    b.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData(T_KEY, k.id);
      e.dataTransfer.effectAllowed = 'move';
      b.classList.add('dragging');
    });
    b.addEventListener('dragend', () => b.classList.remove('dragging'));
    dropTarget(b, (file) => {
      if (!state.profileKeys[k.id]) return alert('Escolha uma ação para essa tecla antes de trocar o ícone.');
      selected = k.id;
      setIconFromFile(file, 'all', k.id);
    }, {
      action: act(async (uuid) => {
        if (state.profileKeys[k.id] && !confirm('Este botão já tem uma ação. Substituir? (o título, o ícone e as configurações atuais serão perdidos)')) return;
        await api('/api/key', { id: k.id, action: uuid });
        selected = k.id;
        await load();
      }),
      key: act(async (from) => {
        if (from === k.id) return;
        await api('/api/move', { from, to: k.id });
        selected = k.id;
        await load();
      }),
    });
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
  b.style.backgroundColor = k.bg || '';
  const t = b.lastChild;
  t.textContent = k.show === false ? '' : (k.title || (k.missing ? 'ação ausente' : ''));
  t.className = k.align || 'bottom';
  t.style.color = k.color || '';
  t.style.fontSize = k.size ? Math.round(k.size * 84 / 84) + 'px' : '';
}

// Plugins recolhidos na aba Ações (lembrado neste navegador).
const COLLAPSE_KEY = 'fbtdeck.collapsedPlugins';
let collapsed = new Set();
try { collapsed = new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]')); } catch {}
function saveCollapsed() { try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed])); } catch {} }
function setCollapsed(uuid, on) { if (on) collapsed.add(uuid); else collapsed.delete(uuid); saveCollapsed(); }

function renderActions() {
  const box = $('actions');
  box.textContent = '';
  $('actionsAll').hidden = state.plugins.length < 2;
  if (!state.plugins.length) { box.innerHTML = '<p class="muted">Nenhum plugin encontrado.</p>'; return; }
  for (const p of state.plugins) {
    const group = document.createElement('div');
    group.className = 'pgroup' + (collapsed.has(p.uuid) ? ' closed' : '');
    const h = document.createElement('button');
    h.type = 'button';
    h.className = 'plugin';
    h.setAttribute('aria-expanded', String(!collapsed.has(p.uuid)));
    h.title = `${p.plugin} · ${p.code}\nClique para ${collapsed.has(p.uuid) ? 'mostrar' : 'esconder'} as ações`;
    h.innerHTML = '<span class="chev">▾</span><img alt=""><span class="pname"></span><span class="pcount"></span>';
    const icon = (p.actions.find((a) => a.icon) || {}).icon;
    if (icon) h.children[1].src = icon; else h.children[1].style.visibility = 'hidden';
    h.children[2].textContent = p.plugin;
    h.children[3].textContent = p.actions.length;
    h.onclick = () => {
      const close = !group.classList.contains('closed');
      group.classList.toggle('closed', close);
      h.setAttribute('aria-expanded', String(!close));
      h.title = `${p.plugin} · ${p.code}\nClique para ${close ? 'mostrar' : 'esconder'} as ações`;
      setCollapsed(p.uuid, close);
    };
    group.appendChild(h);
    const list = document.createElement('div');
    list.className = 'plist';
    const inner = document.createElement('div');
    list.appendChild(inner);
    for (const a of p.actions) {
      const b = document.createElement('button');
      b.className = 'action';
      b.innerHTML = '<img alt=""><span></span>';
      if (a.icon) b.firstChild.src = a.icon; else b.firstChild.style.visibility = 'hidden';
      b.lastChild.textContent = a.name;
      b.draggable = true;
      b.title = 'Arraste para um botão (ou selecione o botão e clique aqui)';
      b.addEventListener('dragstart', (e) => { e.dataTransfer.setData(T_ACTION, a.uuid); e.dataTransfer.effectAllowed = 'copy'; });
      b.onclick = act(async () => {
        if (!selected) return alert('Selecione uma tecla primeiro.');
        await api('/api/key', { id: selected, action: a.uuid });
        await load();
      });
      inner.appendChild(b);
    }
    group.appendChild(list);
    box.appendChild(group);
  }
}
function setAllCollapsed(on) {
  for (const p of state.plugins) setCollapsed(p.uuid, on);
  renderActions();
}

function renderSelection() {
  for (const [id, b] of keyEls) b.classList.toggle('sel', id === selected);
  const pk = selected && state.profileKeys[selected];
  $('selTitle').textContent = !selected ? 'Clique num botão para editar' :
    pk ? `Botão ${selected.replace(',', ' · ')}` : `Botão ${selected.replace(',', ' · ')} (vazio): arraste uma ação da lista para cá`;
  $('keyTools').hidden = !pk;
  renderStyle(pk);
  // Property Inspector: só recarrega o iframe quando a tecla/ação mudou.
  const url = pk && pk.pi ? pk.pi : null;
  if (url !== piUrl) {
    piUrl = url;
    $('pi').src = url || 'about:blank';
  }
  $('pi').classList.toggle('on', !!url);
  $('piLabel').hidden = !url;
  renderIcons(pk);
}

// ---------------- ícones ----------------
let iconSlot = 0;

function renderIcons(pk) {
  const box = $('slots');
  box.textContent = '';
  if (!pk) return;
  if (iconSlot >= pk.states) iconSlot = 0;
  const view = state.layout.keys.find((k) => k.id === selected) || {};
  for (let i = 0; i < pk.states; i++) {
    const slot = document.createElement('div');
    slot.className = 'slot';
    const pv = document.createElement('div');
    pv.className = 'pv';
    if (i === iconSlot && pk.states > 1) pv.style.borderColor = 'var(--accent)';
    const src = pk.icons[i] || (i === 0 ? view.image : null);
    if (src) { const im = document.createElement('img'); im.src = src; pv.appendChild(im); }
    else pv.innerHTML = '<small>padrão</small>';
    pv.title = 'Escolher imagem';
    pv.onclick = () => { iconSlot = i; $('iconFile').click(); };
    dropTarget(pv, (file) => setIconFromFile(file, i));
    const cap = document.createElement('small');
    cap.textContent = pk.states > 1 ? `Estado ${i + 1}` : 'Ícone';
    slot.append(pv, cap);
    if (pk.icons[i]) {
      const rm = document.createElement('button');
      rm.textContent = 'Restaurar';
      rm.style.fontSize = '11px';
      rm.onclick = act(() => sendIcon(i, null));
      slot.appendChild(rm);
    } else if (pk.states > 1) {
      const pick = document.createElement('button');
      pick.textContent = i === iconSlot ? 'Selecionado' : 'Selecionar';
      pick.style.fontSize = '11px';
      pick.onclick = () => { iconSlot = i; renderIcons(pk); };
      slot.appendChild(pick);
    }
    box.appendChild(slot);
  }
  $('lockIcon').checked = !!pk.lockIcon;
}

async function sendIcon(stateIdx, image, id = selected) {
  await api('/api/icon', { id, state: stateIdx, image });
  await load();
}

// Imagens comuns viram PNG 144x144 (leve para o celular); SVG e GIF animado vão como estão.
function fileToIcon(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\//.test(file.type)) return reject(new Error('Escolha um arquivo de imagem.'));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Não foi possível ler a imagem.'));
    reader.onload = () => {
      const dataUrl = reader.result;
      if (/svg|gif/.test(file.type)) {
        if (dataUrl.length > 1400000) return reject(new Error('Imagem grande demais (máx. ~1 MB).'));
        return resolve(dataUrl);
      }
      const img = new Image();
      img.onerror = () => reject(new Error('Formato de imagem não suportado.'));
      img.onload = () => {
        const S = 144, c = document.createElement('canvas');
        c.width = c.height = S;
        const g = c.getContext('2d');
        const k = Math.min(S / img.width, S / img.height);
        const w = img.width * k, h = img.height * k;
        g.imageSmoothingQuality = 'high';
        g.drawImage(img, (S - w) / 2, (S - h) / 2, w, h);
        resolve(c.toDataURL('image/png'));
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

function textIcon(text, bg, fg) {
  const S = 144, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.fillRect(0, 0, S, S);
  g.fillStyle = fg;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let size = 104;
  const font = (px) => `700 ${px}px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji","Segoe UI",system-ui,sans-serif`;
  g.font = font(size);
  while (size > 14 && g.measureText(text).width > S - 18) g.font = font(--size);
  g.fillText(text, S / 2, S / 2 + size * 0.06);
  return c.toDataURL('image/png');
}

async function setIconFromFile(file, stateIdx, id = selected) {
  try { await sendIcon(stateIdx, await fileToIcon(file), id); } catch (e) { alert(e.message); }
}

// Arrastar e soltar. Tipos: arquivo de imagem, ação da lista (T_ACTION) e botão da grade (T_KEY).
const T_ACTION = 'application/x-fbt-action';
const T_KEY = 'application/x-fbt-key';
function dropTarget(el, onFile, handlers = {}) {
  const accepts = (dt) => [...dt.types].some((t) => t === 'Files' || (t === T_ACTION && handlers.action) || (t === T_KEY && handlers.key));
  el.addEventListener('dragover', (e) => {
    if (!accepts(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = [...e.dataTransfer.types].includes(T_ACTION) ? 'copy' : 'move';
    el.classList.add('drop');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('drop');
    const dt = e.dataTransfer;
    if (handlers.action && dt.getData(T_ACTION)) return handlers.action(dt.getData(T_ACTION));
    if (handlers.key && dt.getData(T_KEY)) return handlers.key(dt.getData(T_KEY));
    const f = dt.files && dt.files[0];
    if (f && onFile) onFile(f);
  });
}

$('iconFile').onchange = () => {
  const f = $('iconFile').files[0];
  $('iconFile').value = '';
  if (f) setIconFromFile(f, iconSlot);
};
$('emojiApply').onclick = act(async () => {
  const t = $('emojiText').value.trim();
  if (!t) return alert('Digite um emoji ou um texto.');
  await sendIcon(iconSlot, textIcon(t, $('emojiBg').value, $('emojiFg').value));
});
$('lockIcon').onchange = act(async () => {
  await api('/api/icon', { id: selected, state: 0, lock: $('lockIcon').checked });
  await load();
});

// ---------------- abas do painel da direita ----------------
for (const t of document.querySelectorAll('.tabs button')) {
  t.onclick = () => {
    for (const o of document.querySelectorAll('.tabs button')) o.classList.toggle('on', o === t);
    for (const id of ['tabActions', 'tabOthers', 'tabMine', 'tabStores']) $(id).hidden = id !== t.dataset.tab;
    if (t.dataset.tab === 'tabStores') { loadDownloads().catch(() => {}); loadStore().catch(() => {}); }
    if (t.dataset.tab === 'tabOthers') loadSources().catch(() => {});
    if (t.dataset.tab === 'tabMine') loadMine().catch(() => {});
  };
}
const pluginIcon = (src) => {
  if (!src) { const d = document.createElement('div'); d.className = 'noicon'; return d; }
  const im = document.createElement('img'); im.src = src; im.alt = ''; return im;
};

// ---------------- outros plugins (Elgato, Mirabox, Ulanzi...) ----------------
const openVendors = new Set();
let lastSources = null;

async function loadSources() {
  lastSources = await api('/api/sources');
  renderSources();
  if (lastSources.scanning) setTimeout(() => loadSources().then(load).catch(() => {}), 2000);
}

function renderSources() {
  const r = lastSources;
  if (!r) return;
  const q = $('srcFilter').value.trim().toLowerCase();
  const list = $('srcList');
  list.textContent = '';
  $('srcStatus').textContent = r.scanning ? 'Procurando…' : '';
  if (!r.items.length) {
    list.innerHTML = `<p class="muted">${r.scanning ? 'Procurando pastas…' : 'Nenhum outro software de Stream Deck encontrado neste PC.'}</p>`;
  }
  for (const it of r.items) {
    const plugins = it.plugins.filter((p) => !q || p.name.toLowerCase().includes(q) || p.uuid.toLowerCase().includes(q));
    if (q && !plugins.length) continue;
    const d = document.createElement('details');
    d.className = 'vendor';
    d.open = openVendors.has(it.path) || !!q;
    d.ontoggle = () => (d.open ? openVendors.add(it.path) : openVendors.delete(it.path));
    const sum = document.createElement('summary');
    const label = document.createElement('div');
    label.innerHTML = '<b></b> <span class="muted"></span>';
    label.querySelector('b').textContent = it.vendor;
    label.querySelector('span').textContent = `${it.sd} plugin(s)` + (it.ulanzi ? ` + ${it.ulanzi} Ulanzi` : '') + (it.blocked ? ` · 🔒 ${it.blocked} protegido(s)` : '');
    const badge = document.createElement('span');
    badge.className = it.inUse ? 'pill on' : 'pill';
    badge.textContent = it.inUse ? `${it.inUse} em uso` : 'nenhum em uso';
    sum.append(label, badge);
    const path = document.createElement('div');
    path.className = 'path';
    path.textContent = it.path;
    const bar = document.createElement('div');
    bar.className = 'bar';
    const avail = it.plugins.filter((p) => p.kind === 'sd' && !p.copied && p.status === 'ok');
    const mk = (text, fn, disabled) => { const b = document.createElement('button'); b.textContent = text; b.disabled = !!disabled; b.onclick = act(fn); return b; };
    bar.append(
      mk('Usar todos', async () => { await api('/api/sources/use', { path: it.path, use: true }); await load(); await loadSources(); await loadMine(); }, !avail.length || avail.every((p) => p.used)),
      mk('Não usar nenhum', async () => {
        const busy = it.plugins.filter((p) => p.used && p.usedBy).reduce((n, p) => n + p.usedBy, 0);
        if (busy && !confirm(`${busy} botão(ões) usam plugins desta pasta e vão ficar sem ação. Continuar?`)) return;
        await api('/api/sources/use', { path: it.path, use: false }); await load(); await loadSources(); await loadMine();
      }, !it.inUse),
      mk(avail.length ? `Copiar todos (${avail.length})` : 'Todos já copiados', async () => {
        if (!confirm(`Copiar ${avail.length} plugin(s) de ${it.vendor} para o FBT Deck?\n\nEles passam a aparecer em "Meus plugins" e na aba Ações.`)) return;
        await api('/api/sources/copy', { path: it.path });
        await load(); await loadSources(); await loadMine();
      }, !avail.length),
    );
    d.append(sum, path, bar);
    for (const p of plugins) {
      const row = document.createElement('div');
      row.className = 'prow';
      const nm = document.createElement('div');
      nm.className = 'nm';
      nm.textContent = p.name;
      const small = document.createElement('small');
      const blocked = p.kind === 'sd' && p.status !== 'ok';
      small.textContent = [p.version && `v${p.version}`, p.usedBy && `em ${p.usedBy} botão(ões)`, p.kind === 'ulanzi' && 'formato Ulanzi (ainda não suportado)', p.format === 'tp' && 'Touch Portal', blocked && p.problem].filter(Boolean).join(' · ');
      nm.appendChild(small);
      nm.title = `${p.name}\n${p.folder}` + (blocked ? `\n\n${p.problem}` : '');
      const right = document.createElement('div');
      right.className = 'acts';
      if (blocked) row.classList.add('off');
      if (p.kind !== 'sd') {
        right.innerHTML = '<span class="muted">—</span>';
      } else if (blocked) {
        const s = document.createElement('span');
        s.className = 'lock';
        s.textContent = p.status === 'protected' ? '🔒 Protegido' : p.status === 'noactions' ? 'Sem botões' : '⚠ Não funciona';
        s.title = p.problem;
        right.appendChild(s);
      } else if (p.copied) {
        right.innerHTML = '<span class="done">✓ No FBT Deck</span>';
      } else {
        const use = document.createElement('button');
        use.className = p.used ? 'toggle on' : 'toggle';
        use.textContent = p.used ? '✓ Usando' : 'Usar';
        use.title = p.used ? 'Clique para deixar de usar (sai da aba Ações)' : 'Mostra as ações deste plugin na aba Ações, sem copiar';
        use.onclick = act(async () => {
          if (p.used && p.usedBy && !confirm(`"${p.name}" está em ${p.usedBy} botão(ões), que vão ficar sem ação. Deixar de usar?`)) return;
          use.disabled = true;
          await api('/api/sources/use', { path: it.path, plugin: p.folder, use: !p.used });
          await load(); await loadSources(); await loadMine();
        });
        const copy = document.createElement('button');
        copy.textContent = 'Copiar';
        copy.title = 'Traz o plugin para a pasta do FBT Deck (continua funcionando sem o outro programa)';
        copy.onclick = act(async () => {
          copy.disabled = true; copy.textContent = 'Copiando…';
          await api('/api/sources/copy', { path: it.path, plugin: p.folder });
          await load(); await loadSources(); await loadMine();
        });
        right.append(use, copy);
      }
      row.append(pluginIcon(p.icon), nm, right);
      d.appendChild(row);
    }
    list.appendChild(d);
  }
  const used = new Set(r.items.filter((i) => i.inUse).map((i) => i.vendor));
  const clash = r.running.filter((v) => used.has(v));
  $('srcWarn').hidden = !clash.length;
  $('srcWarn').textContent = clash.length
    ? `${clash.join(' e ')} está aberto agora. Feche esse programa enquanto usa o FBT Deck, senão os plugins marcados como "Usar" rodam duas vezes.`
    : '';
}
$('srcFilter').oninput = renderSources;

// ---------------- meus plugins ----------------
async function loadMine() {
  const r = await api('/api/myplugins');
  const list = $('mineList');
  list.textContent = '';
  if (!r.plugins.length) {
    list.innerHTML = '<p class="muted">Nenhum plugin ainda. Clique em <b>Instalar plugin…</b> para escolher um arquivo baixado, ou use/copie os da Elgato, Mirabox etc. na aba <b>Outros plugins</b>.</p>';
    return;
  }
  for (const p of r.plugins) {
    const row = document.createElement('div');
    row.className = 'prow';
    const nm = document.createElement('div');
    nm.className = 'nm';
    nm.textContent = p.name;
    nm.title = `${p.name}\n${p.borrowed ? p.source + '\\' : ''}${p.folder}`;
    if (p.bundled) {
      const tag = document.createElement('span');
      tag.className = 'pill on';
      tag.style.marginLeft = '6px';
      tag.textContent = 'incluído no FBT Deck';
      tag.title = 'Vem instalado junto com o FBT Deck';
      nm.appendChild(tag);
    }
    if (p.borrowed) {
      const tag = document.createElement('span');
      tag.className = 'pill';
      tag.style.marginLeft = '6px';
      tag.textContent = `emprestado · ${p.vendor.replace(/ Stream (Deck|Dock)$/, '')}`;
      tag.title = 'Usado direto da pasta do outro programa, sem cópia';
      nm.appendChild(tag);
    }
    const blocked = p.kind === 'sd' && p.status !== 'ok';
    if (blocked) {
      row.classList.add('off');
      const tag = document.createElement('span');
      tag.className = 'pill lockp';
      tag.style.marginLeft = '6px';
      tag.textContent = p.status === 'protected' ? '🔒 protegido' : p.status === 'noactions' ? 'sem botões' : '⚠ não funciona';
      tag.title = p.problem;
      nm.appendChild(tag);
    }
    const small = document.createElement('small');
    small.textContent = [p.version && `v${p.version}`, !blocked && (p.usedBy ? `usado em ${p.usedBy} botão(ões)` : 'não usado em nenhum botão'), p.kind === 'ulanzi' && 'formato Ulanzi', p.format === 'tp' && 'Touch Portal', blocked && p.problem].filter(Boolean).join(' · ');
    nm.appendChild(small);
    let btn = document.createElement('button');
    if (p.bundled) {
      btn = document.createElement('span');
      btn.className = 'done';
      btn.textContent = 'sempre disponível';
    } else if (p.borrowed) {
      // Emprestado: só sai da aba Ações; a pasta do outro Stream Deck não é tocada.
      btn.textContent = 'Remover';
      btn.title = 'Tira da aba Ações. O plugin continua intacto na pasta do outro programa.';
      btn.onclick = act(async () => {
        const warn = p.usedBy ? `\n\n${p.usedBy} botão(ões) usam este plugin e vão ficar sem ação.` : '';
        if (!confirm(`Remover "${p.name}" da aba Ações?${warn}\n\nNada é apagado: o plugin continua na pasta do ${p.vendor}. Dá para usar de novo em "Outros plugins".`)) return;
        btn.disabled = true;
        await api('/api/sources/use', { path: p.source, plugin: p.folder, use: false });
        await load(); await loadMine(); if (lastSources) await loadSources();
      });
    } else {
      btn.className = 'danger';
      btn.textContent = 'Apagar';
      btn.onclick = act(async () => {
        const warn = p.usedBy ? `\n\nATENÇÃO: ${p.usedBy} botão(ões) usam este plugin e vão ficar sem ação.` : '';
        if (!confirm(`Apagar o plugin "${p.name}" da pasta do FBT Deck?${warn}\n\nOs arquivos dele serão removidos.`)) return;
        btn.disabled = true; btn.textContent = 'Apagando…';
        await api('/api/myplugins/delete', { folder: p.folder });
        await load(); await loadMine(); if (lastSources) await loadSources();
      });
    }
    row.append(pluginIcon(p.icon), nm, btn);
    list.appendChild(row);
  }
}

// Instalar um plugin baixado (.streamDeckPlugin / .zip): pelo botão ou arrastando para a aba.
async function installFile(file) {
  const msg = $('installMsg');
  msg.hidden = false;
  msg.textContent = `Instalando ${file.name}…`;
  try {
    const r = await fetch('/api/myplugins/install', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
    const j = await r.json().catch(() => ({ error: r.statusText }));
    if (!r.ok) throw new Error(j.error || r.statusText);
    msg.textContent = `✓ ${j.name}${j.version ? ' v' + j.version : ''} ${j.updated ? 'atualizado' : 'instalado'} (${j.actions} ação(ões)). Já aparece na aba Ações.`;
    setTimeout(() => { msg.hidden = true; }, 8000);
    await load(); await loadMine(); if (lastSources) await loadSources();
  } catch (e) {
    msg.hidden = true;
    alert(`Não foi possível instalar "${file.name}".\n\n${e.message}`);
  }
}
$('collapseAll').onclick = () => setAllCollapsed(true);
$('expandAll').onclick = () => setAllCollapsed(false);
$('installPlugin').onclick = () => $('installFile').click();
$('installFile').onchange = () => {
  const f = $('installFile').files[0];
  $('installFile').value = '';
  if (f) installFile(f);
};
dropTarget($('tabMine'), installFile);

$('rescan').onclick = act(async () => {
  $('srcStatus').textContent = 'Procurando…';
  await api('/api/sources/rescan', {});
  await load();
  await loadSources();
});

// ---------------- título e fundo ----------------
function renderStyle(pk) {
  if (!pk) return;
  const view = state.layout.keys.find((k) => k.id === selected) || {};
  const st = pk.style || {};
  // Mostra o texto atual (o do usuário ou o do plugin) para editar à vontade.
  if (document.activeElement !== $('title')) $('title').value = pk.title != null ? pk.title : (view.title || '');
  $('title').placeholder = 'Escreva o texto do botão';
  $('pluginTitle').disabled = pk.title == null;
  $('showTitle').checked = view.show !== false;
  for (const b of $('alignSeg').children) b.classList.toggle('on', b.dataset.a === (view.align || 'bottom'));
  $('titleSize').value = view.size || 12;
  $('titleColor').value = /^#[0-9a-f]{6}$/i.test(view.color || '') ? view.color : '#ffffff';
  $('bgColor').value = st.bg || '#1d1e22';
  $('bgReset').disabled = !st.bg;
  $('hideImage').checked = !!st.hideImage;
}
const style = (patch) => act(async () => { await api('/api/style', { id: selected, ...patch }); await load(); })();

$('saveTitle').onclick = act(async () => {
  // Texto vazio = botão sem título (diferente de "usar o do plugin").
  const text = $('title').value;
  if (text.trim() === '') { await api('/api/style', { id: selected, show: false }); }
  else { await api('/api/title', { id: selected, title: text }); await api('/api/style', { id: selected, show: true }); }
  $('title').blur();
  await load();
});
$('title').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('saveTitle').click(); } });
$('pluginTitle').onclick = act(async () => { await api('/api/title', { id: selected, title: '' }); await load(); });
$('showTitle').onchange = () => style({ show: $('showTitle').checked });
for (const b of $('alignSeg').children) b.onclick = () => style({ align: b.dataset.a });
$('titleSize').onchange = () => style({ size: Number($('titleSize').value) });
$('titleColor').onchange = () => style({ color: $('titleColor').value });
$('titleReset').onclick = () => style({ align: null, size: null, color: null, show: null });
$('bgColor').onchange = () => style({ bg: $('bgColor').value });
$('bgReset').onclick = () => style({ bg: null });
$('hideImage').onchange = () => style({ hideImage: $('hideImage').checked });

// ---------------- apagar botão (botão ou tecla Delete) ----------------
async function deleteSelected() {
  const pk = selected && state.profileKeys[selected];
  if (!pk) return;
  const view = state.layout.keys.find((k) => k.id === selected) || {};
  const name = (pk.title || view.title || '').replace(/\s+/g, ' ').trim();
  if (!confirm(`Apagar o botão${name ? ` "${name}"` : ''}?\n\nA ação, o ícone e as configurações dele serão removidos.`)) return;
  await api('/api/key', { id: selected, action: null });
  await load();
}
$('clear').onclick = act(deleteSelected);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Delete') return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return; // apagando texto, não o botão
  e.preventDefault();
  act(deleteSelected)();
});
$('applyGrid').onclick = act(async () => { await api('/api/grid', { cols: +$('cols').value, rows: +$('rows').value }); selected = null; await load(); });
$('openPlugins').onclick = act(() => api('/api/open-plugins', {}));
$('reload').onclick = act(async () => { await api('/api/reload', {}); await load(); await loadMine(); });

// ---------------- iniciar com o Windows ----------------
async function loadAutostart() {
  const r = await api('/api/autostart');
  $('autoWrap').hidden = !r.supported;
  $('autoStart').checked = !!r.enabled;
}
$('autoStart').onchange = act(async () => {
  const r = await api('/api/autostart', { enabled: $('autoStart').checked });
  $('autoStart').checked = !!r.enabled;
});
// O menu do ícone perto do relógio muda a mesma opção: confere de novo quando a página volta ao foco.
window.addEventListener('focus', () => loadAutostart().catch(() => {}));

// ---------------- QR code para conectar o celular ----------------
function showQr() {
  const sel = $('qrUrl');
  const opts = [...state.urls.map((u) => ({ u, label: u.replace(/\/$/, '') })),
    ...(state.localName ? [{ u: state.localName, label: state.localName.replace(/\/$/, '') + ' (nome na rede)' }] : [])];
  if (!opts.length) return alert('Não achei a rede do PC. Confira se o Wi-Fi ou o cabo está conectado.');
  const prev = sel.value;
  sel.textContent = '';
  for (const o of opts) { const op = document.createElement('option'); op.value = o.u; op.textContent = o.label; sel.appendChild(op); }
  if (opts.some((o) => o.u === prev)) sel.value = prev;
  const draw = () => {
    fbtQR.toCanvas($('qrCanvas'), `${sel.value}#t=${encodeURIComponent(state.token)}`, 8);
    $('qrHint').textContent = sel.value.includes('.local')
      ? 'O nome fbtdeck.local funciona no iPhone e no PC; em alguns Android não abre. Se não abrir, use o endereço com números.'
      : `Também dá para digitar ${sel.value.replace(/\/$/, '')} no navegador do celular e usar o PIN ${state.pin}.`;
  };
  sel.onchange = draw;
  draw();
  $('qrModal').hidden = false;
}
$('qrBtn').onclick = () => state && showQr();
$('qrClose').onclick = () => ($('qrModal').hidden = true);
$('qrModal').onclick = (e) => { if (e.target === $('qrModal')) $('qrModal').hidden = true; };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('qrModal').hidden = true; });

// Atualização ao vivo (mesmo canal do celular).
// ---------------- loja (catálogo OpenAction) ----------------
let storeData = null;
async function loadStore(force) {
  const box = $('storeList');
  if (!storeData || force) {
    if (!storeData) box.innerHTML = '<p class="muted">Carregando a loja…</p>';
    try { storeData = await api('/api/store' + (force ? '?refresh=1' : '')); }
    catch (e) { box.innerHTML = ''; const p = document.createElement('p'); p.className = 'muted'; p.textContent = `Não consegui abrir a loja: ${e.message}`; box.appendChild(p); return; }
  }
  renderStore();
}
function renderStore() {
  const box = $('storeList');
  if (!storeData) return;
  const q = $('storeSearch').value.trim().toLowerCase();
  const kind = $('storeKind').value;
  const items = storeData.items.filter((it) => (kind === 'all' || it.kind === kind) &&
    (!q || `${it.name} ${it.author} ${it.description} ${it.id}`.toLowerCase().includes(q)));
  box.textContent = '';
  if (!items.length) { box.innerHTML = '<p class="muted">Nenhum plugin encontrado.</p>'; }
  for (const it of items.slice(0, 150)) {
    const row = document.createElement('div');
    row.className = 'sitem';
    const img = document.createElement('img');
    img.alt = ''; img.loading = 'lazy'; img.src = it.icon;
    img.onerror = () => { img.style.visibility = 'hidden'; };
    const info = document.createElement('div');
    info.className = 'si';
    const b = document.createElement('b'); b.textContent = it.name;
    const sm = document.createElement('small');
    sm.textContent = [it.author && `por ${it.author}`, it.description, it.ai && 'feito com ajuda de IA', it.kind === 'openaction' && 'feito para o OpenDeck (pode não funcionar)'].filter(Boolean).join(' · ');
    const a = document.createElement('a'); a.href = it.repository; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'ver no GitHub ↗';
    info.append(b, sm, a);
    row.append(img, info);
    if (it.installed) {
      const d = document.createElement('span'); d.className = 'done'; d.textContent = '✓ instalado';
      row.appendChild(d);
    } else {
      const btn = document.createElement('button');
      btn.className = 'primary'; btn.textContent = 'Instalar';
      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = 'Baixando…';
        try {
          const r = await api('/api/store/install', { id: it.id });
          it.installed = true;
          btn.replaceWith(Object.assign(document.createElement('span'), { className: 'done', textContent: '✓ instalado' }));
          $('storeInfo').textContent = `✓ ${r.name}${r.version ? ' v' + r.version : ''} instalado. Já aparece na aba Ações.`;
          await load();
        } catch (e) {
          btn.disabled = false; btn.textContent = 'Instalar';
          alert(`Não foi possível instalar "${it.name}".\n\n${e.message}`);
        }
      };
      row.appendChild(btn);
    }
    box.appendChild(row);
  }
  if (items.length > 150) box.insertAdjacentHTML('beforeend', `<p class="muted">Mostrando 150 de ${items.length}. Use a busca para achar outros.</p>`);
  const when = storeData.updated ? new Date(storeData.updated).toLocaleString('pt-BR') : '';
  $('storeInfo').textContent = `${storeData.items.length} plugins no catálogo${when ? ' · lista de ' + when : ''}.`;
}
$('storeSearch').oninput = renderStore;
$('storeKind').onchange = renderStore;

// ---------------- plugins baixados (pasta Downloads) ----------------
let dlSig = '';
async function loadDownloads() {
  const d = await (await fetch('/api/downloads')).json();
  $('watchDl').checked = d.enabled;
  $('watchDlDir').textContent = d.dir ? `Pasta vigiada: ${d.dir}` : '';
  const sig = JSON.stringify(d.items);
  if (sig === dlSig) return;
  dlSig = sig;
  const bar = $('dlBar');
  bar.textContent = '';
  for (const it of d.items) {
    const ok = it.status === 'ok';
    const box = document.createElement('div');
    box.className = 'dl' + (ok ? '' : ' bad');
    const t = document.createElement('span');
    t.className = 't';
    t.innerHTML = ok ? '📦 Plugin baixado: <b></b>' : '🔒 Plugin baixado: <b></b>';
    t.querySelector('b').textContent = it.name + (it.version ? ` v${it.version}` : '');
    const sm = document.createElement('small');
    sm.textContent = ok ? `${it.fileName} · ${it.actions} ação(ões)` : `${it.fileName} · ${it.problem}`;
    t.appendChild(sm);
    const acts = document.createElement('div');
    acts.className = 'acts';
    if (ok) {
      const b = document.createElement('button');
      b.className = 'primary';
      b.textContent = 'Instalar';
      b.onclick = async () => {
        b.disabled = true; b.textContent = 'Instalando…';
        try {
          const r = await api('/api/downloads/install', { id: it.id });
          box.className = 'dl';
          box.textContent = `✓ ${r.name}${r.version ? ' v' + r.version : ''} ${r.updated ? 'atualizado' : 'instalado'}. Já aparece na aba Ações.`;
          setTimeout(() => { dlSig = ''; loadDownloads().catch(() => {}); }, 6000);
          await load(); if (!$('tabMine').hidden) await loadMine();
        } catch (e) {
          b.disabled = false; b.textContent = 'Instalar';
          alert(`Não foi possível instalar "${it.fileName}".\n\n${e.message}`);
        }
      };
      acts.appendChild(b);
    }
    const x = document.createElement('button');
    x.textContent = ok ? 'Ignorar' : 'OK';
    x.onclick = async () => { await api('/api/downloads/dismiss', { id: it.id }).catch(() => {}); dlSig = ''; loadDownloads().catch(() => {}); };
    acts.appendChild(x);
    box.append(t, acts);
    bar.appendChild(box);
  }
}
$('watchDl').onchange = act(async () => {
  await api('/api/downloads/watch', { on: $('watchDl').checked });
  dlSig = ''; await loadDownloads();
});
setInterval(() => { if (!document.hidden) loadDownloads().catch(() => {}); }, 4000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadDownloads().catch(() => {}); });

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

load().then(() => { live(); loadSources().catch(() => {}); loadAutostart().catch(() => {}); loadDownloads().catch(() => {}); if (location.hash === '#qr') showQr(); }).catch((e) => { document.body.innerHTML = `<p style="padding:20px">Erro: ${e.message}</p>`; });

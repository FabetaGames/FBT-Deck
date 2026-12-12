// Loja de plugins dentro do FBT Deck: usa o catálogo aberto do projeto OpenAction
// (https://github.com/OpenActionAPI/plugins), a mesma loja do OpenDeck. São plugins de código
// aberto, compatíveis com o SDK do Stream Deck, baixados direto das "Releases" do GitHub de cada autor.
'use strict';
const fs = require('fs');
const path = require('path');
const { readZip, findRoot } = require('./install');
const { inspectManifestBuffer } = require('./plugins');

const CATALOG_URL = process.env.FBTDECK_STORE_CATALOG || 'https://raw.githubusercontent.com/OpenActionAPI/plugins/main/catalogue.json';
const ICON_BASE = process.env.FBTDECK_STORE_ICONS || 'https://raw.githubusercontent.com/OpenActionAPI/plugins/main/icons/';
const GITHUB_API = process.env.FBTDECK_GITHUB_API || 'https://api.github.com';
const GITHUB_WEB = process.env.FBTDECK_GITHUB_WEB || 'https://github.com';
// Só baixa do GitHub (os testes trocam por um servidor local).
const ALLOWED = (process.env.FBTDECK_STORE_HOSTS || 'github.com,api.github.com,raw.githubusercontent.com,objects.githubusercontent.com,release-assets.githubusercontent.com,codeload.github.com')
  .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
const CACHE_MS = 6 * 3600e3;
const MAX_SIZE = 500 * 1024 * 1024;

class StoreError extends Error {}

function hostOk(u) {
  try {
    const x = new URL(u);
    const h = x.host.toLowerCase();
    const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(h);
    return (x.protocol === 'https:' || (local && x.protocol === 'http:')) && ALLOWED.includes(h);
  } catch { return false; }
}

async function get(url, { json = false, max = MAX_SIZE, accept, withUrl = false } = {}) {
  if (!hostOk(url)) throw new StoreError(`Endereço não permitido: ${url}`);
  let r;
  try {
    r = await fetch(url, { headers: { 'User-Agent': 'FBT-Deck-Mobile', ...(accept ? { Accept: accept } : {}) }, redirect: 'follow', signal: AbortSignal.timeout(60000) });
  } catch (e) {
    throw new StoreError('Sem conexão com a internet (ou o GitHub não respondeu). Tente de novo.');
  }
  if (!hostOk(r.url)) throw new StoreError(`O download foi redirecionado para um endereço não permitido: ${r.url}`);
  if (r.status === 403 || r.status === 429) { const e = new StoreError('O GitHub limitou as consultas por agora (limite por hora). Tente de novo mais tarde.'); e.limited = true; throw e; }
  if (!r.ok) throw new StoreError(`O GitHub respondeu ${r.status} para ${new URL(url).pathname}`);
  const len = Number(r.headers.get('content-length') || 0);
  if (len > max) throw new StoreError('Arquivo grande demais.');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > max) throw new StoreError('Arquivo grande demais.');
  const body = json ? JSON.parse(buf.toString('utf8')) : buf;
  return withUrl ? { body, url: r.url } : body;
}

// Última versão publicada (tag e arquivos) de um repositório do GitHub.
// Primeiro pela página normal de Releases, que não tem o limite de 60 consultas por hora da API
// (esse limite é por endereço de internet e acaba rápido quando a operadora divide o mesmo
// endereço entre muitos clientes); a API fica como plano B.
async function latestRelease(owner, repo) {
  const web = `${GITHUB_WEB}/${owner}/${repo}`;
  try {
    const { url } = await get(`${web}/releases/latest`, { withUrl: true, max: 5 * 1024 * 1024 });
    const m = /\/releases\/tag\/([^/?#]+)/.exec(url);
    if (!m) return null; // sem versão publicada (o GitHub manda para a lista de Releases vazia)
    const tag = m[1];
    const html = (await get(`${web}/releases/expanded_assets/${tag}`, { max: 5 * 1024 * 1024 })).toString('utf8');
    const re = /href="(\/[^/"]+\/[^/"]+\/releases\/download\/[^"]+)"/gi; // o repositório pode ter mudado de nome
    const assets = [];
    for (const x of html.matchAll(re)) {
      const href = x[1].replace(/&amp;/g, '&');
      const name = decodeURIComponent(href.split('/').pop());
      if (!assets.some((a) => a.name === name)) assets.push({ name, browser_download_url: GITHUB_WEB + href });
    }
    return { tag_name: decodeURIComponent(tag), assets };
  } catch (e) {
    if (/respondeu 404/.test(e.message)) return null;
    // Página fora do ar ou mudou de formato: tenta a API.
    try {
      return await get(`${GITHUB_API}/repos/${owner}/${repo}/releases/latest`, { json: true, max: 5 * 1024 * 1024, accept: 'application/vnd.github+json' });
    } catch (e2) {
      if (/respondeu 404/.test(e2.message)) return null;
      throw e2.limited ? e : e2;
    }
  }
}

// O catálogo é uma lista em 4 partes, cada uma em ordem alfabética do repositório:
// 1) plugins oficiais do OpenAction, 2) plugins feitos para o OpenAction/OpenDeck,
// 3) suporte a aparelhos (não servem para o FBT Deck), 4) plugins de Stream Deck de código aberto.
// Não há campo com a parte, então ela é descoberta onde a ordem alfabética recomeça.
function sections(entries) {
  let part = 0, prev = '';
  return entries.map(([id, v]) => {
    const r = String(v.repository || '').toLowerCase();
    if (prev && r < prev) part++;
    prev = r;
    const kind = part === 0 || part === 1 ? 'openaction' : part === 2 ? 'device' : 'streamdeck';
    return [id, v, kind];
  });
}

function createStore({ dataDir, log, installedIds, install }) {
  const cacheFile = path.join(dataDir, 'store-cache.json');
  let cache = null; // { at, catalog }
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}

  async function catalog(force) {
    if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.catalog;
    try {
      const c = await get(CATALOG_URL, { json: true, max: 10 * 1024 * 1024 });
      if (!c || typeof c !== 'object' || Array.isArray(c)) throw new StoreError('Catálogo da loja com formato inesperado.');
      cache = { at: Date.now(), catalog: c };
      try { fs.writeFileSync(cacheFile, JSON.stringify(cache)); } catch {}
      return c;
    } catch (e) {
      if (cache) return cache.catalog; // sem internet: usa a última lista baixada
      throw e;
    }
  }

  async function list(force) {
    const c = await catalog(force);
    const have = installedIds();
    const items = [];
    for (const [id, v, kind] of sections(Object.entries(c))) {
      if (kind === 'device' || !v || typeof v !== 'object') continue;
      const repo = String(v.repository || '');
      if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(repo)) continue;
      items.push({
        id, kind,
        name: String(v.name || id),
        author: String(v.author || ''),
        description: v.description ? String(v.description).trim() : '',
        repository: repo.replace(/\/$/, ''),
        icon: ICON_BASE + encodeURIComponent(id) + '.png',
        ai: !!(v.flags && v.flags.ai_assisted),
        installed: have.has(id.toLowerCase()),
      });
    }
    return { updated: cache ? cache.at : null, source: 'https://github.com/OpenActionAPI/plugins', items };
  }

  // Escolhe o arquivo da última versão: .streamDeckPlugin primeiro; entre .zip, evita os de Mac/Linux.
  function pickAsset(assets) {
    const ok = assets.filter((a) => /\.(streamDeckPlugin|zip)$/i.test(a.name || ''));
    const score = (a) => {
      const n = a.name.toLowerCase();
      let s = n.endsWith('.streamdeckplugin') ? 100 : 50;
      if (/win/.test(n)) s += 20;
      if (/mac|darwin|osx|linux/.test(n)) s -= 40;
      if (/source|src/.test(n)) s -= 60;
      return s;
    };
    return ok.sort((a, b) => score(b) - score(a))[0] || null;
  }

  async function installFromStore(id) {
    const c = await catalog(false);
    const v = c[id];
    if (!v) throw new StoreError('Esse plugin não está no catálogo da loja.');
    let url = v.download_url ? String(v.download_url) : null;
    let version = '';
    if (!url) {
      const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)\/?$/.exec(String(v.repository || ''));
      if (!m) throw new StoreError('Repositório do plugin inválido.');
      const rel = await latestRelease(m[1], m[2]);
      if (!rel) throw new StoreError('O autor ainda não publicou uma versão para baixar (Releases vazio no GitHub).');
      const a = pickAsset(Array.isArray(rel.assets) ? rel.assets : []);
      if (!a) throw new StoreError('A última versão no GitHub não tem um arquivo .streamDeckPlugin ou .zip.');
      url = a.browser_download_url;
      version = rel.tag_name || '';
    }
    log(`Loja: baixando ${v.name || id} ${version}`.trim());
    let buf;
    try { buf = await get(url); } catch (e) {
      if (/respondeu 404/.test(e.message)) throw new StoreError('O arquivo do plugin não foi encontrado no GitHub (o autor pode ter mudado de lugar). Veja a página do plugin no GitHub.');
      throw e;
    }

    // Confere antes de instalar: tem versão para Windows?
    try {
      const zip = readZip(buf);
      const root = findRoot(zip.entries);
      const info = root ? inspectManifestBuffer(zip.data(root.entry)) : null;
      const os = info && info.manifest && Array.isArray(info.manifest.OS) ? info.manifest.OS : null;
      if (process.platform === 'win32' && os && os.length && !os.some((o) => /^win/i.test(String(o && o.Platform)))) {
        throw new StoreError('Este plugin não tem versão para Windows.');
      }
    } catch (e) {
      if (e instanceof StoreError) throw e; // problemas de zip/manifest: o instalador explica
    }
    return install(buf);
  }

  return { list, install: installFromStore };
}

module.exports = { createStore, StoreError, sections };

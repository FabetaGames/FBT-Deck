#!/usr/bin/env node
// FBT Deck: transforma o celular num Stream Deck usando plugins do SDK Elgato.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Deck } = require('./src/deck');
const { startPhoneServer, startPluginServer, startDiscovery } = require('./src/server');

const dataDir = path.resolve(process.env.FBTDECK_DATA || path.join(__dirname, 'data'));
const cfgFile = path.join(dataDir, 'config.json');
fs.mkdirSync(dataDir, { recursive: true });

const defaults = {
  port: 3900,                 // porta que o celular acessa
  pluginPort: 28196,          // porta local dos plugins (só 127.0.0.1)
  discoveryPort: 3901,        // UDP: o app Android acha o PC sozinho
  bind: '0.0.0.0',
  pluginDirs: [path.join(__dirname, 'plugins')],
  language: 'en',
  browserPath: '',            // opcional: caminho do Chrome/Edge para plugins HTML
};
let saved = {};
try { saved = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch {}
const cfg = { ...defaults, ...saved };
if (!cfg.token) cfg.token = crypto.randomBytes(24).toString('base64url');
if (!cfg.pin) cfg.pin = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, dataDir: undefined }, null, 2));
cfg.dataDir = dataDir;

const log = (m) => console.log(`${new Date().toTimeString().slice(0, 8)} ${m}`);

const deck = new Deck({ dataDir, pluginDirs: cfg.pluginDirs, pluginPort: cfg.pluginPort, language: cfg.language, log });
const pluginSrv = startPluginServer(deck, cfg, log);
startPhoneServer(deck, cfg, log);
startDiscovery(cfg, log);
deck.start();

const shutdown = () => { deck.stopAll(); pluginSrv.stop(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

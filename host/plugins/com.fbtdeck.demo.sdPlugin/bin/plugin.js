// Plugin de exemplo no formato do SDK Elgato (roda igual no software oficial e no FBT Deck).
// Sem dependências: usa o WebSocket nativo do Node 22+.
'use strict';
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const port = arg('-port');
const uuid = arg('-pluginUUID');
const registerEvent = arg('-registerEvent');

const state = new Map(); // context -> settings { count, step }
const ws = new WebSocket(`ws://127.0.0.1:${port}`);
const send = (m) => ws.send(JSON.stringify(m));

const svg = (n) => 'data:image/svg+xml;charset=utf8,' +
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144"><rect width="144" height="144" fill="#202a3a"/>` +
  `<text x="72" y="92" font-family="sans-serif" font-size="64" font-weight="700" fill="#8fb4ff" text-anchor="middle">${n}</text></svg>`;

function draw(ctx) {
  const s = state.get(ctx);
  send({ event: 'setImage', context: ctx, payload: { image: svg(s.count || 0), target: 0 } });
}
function store(ctx) { send({ event: 'setSettings', context: ctx, payload: state.get(ctx) }); }

ws.onopen = () => send({ event: registerEvent, uuid });
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.action !== 'com.fbtdeck.demo.counter') return;
  const ctx = m.context;
  switch (m.event) {
    case 'willAppear':
      state.set(ctx, { count: 0, step: 1, ...(m.payload.settings || {}) });
      draw(ctx);
      send({ event: 'setTitle', context: ctx, payload: { title: 'Contador', target: 0 } });
      break;
    case 'didReceiveSettings': // o Property Inspector mudou o passo
      state.set(ctx, { count: 0, step: 1, ...(m.payload.settings || {}) });
      draw(ctx);
      break;
    case 'sendToPlugin':
      if (m.payload.reset && state.has(ctx)) { state.get(ctx).count = 0; store(ctx); draw(ctx); }
      break;
    case 'keyUp': {
      const s = state.get(ctx);
      if (!s) break;
      s.count = (s.count || 0) + (s.step || 1);
      store(ctx);
      draw(ctx);
      if (s.count % 10 === 0) send({ event: 'showOk', context: ctx });
      break;
    }
    case 'willDisappear':
      state.delete(ctx);
      break;
  }
};
ws.onclose = () => process.exit(0);

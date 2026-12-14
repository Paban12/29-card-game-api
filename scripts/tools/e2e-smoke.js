/* End-to-end smoke: 1 human creates a QUICK room, robots fill, the game plays to GAME_COMPLETED.
   Usage (from backend/): node scripts/tools/e2e-smoke.js   (backend must be running on :4000) */
const path = require('path');
const { io } = require('socket.io-client'); // resolved from backend/node_modules
const crypto = require('crypto');

const BASE = process.env.API_URL || 'http://127.0.0.1:4000';
const API = BASE + '/api';
const TIMEOUT_MS = Number(process.env.E2E_TIMEOUT_MS || 240000);

async function http(method, p, body, token) {
  const r = await fetch(API + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(d)}`);
  return d.data;
}
const emit = (s, ev, payload) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('ack timeout ' + ev)), 8000);
  s.emit(ev, { actionId: crypto.randomUUID(), ...payload }, (ack) => { clearTimeout(t); ack && ack.success === false ? rej(new Error(`${ev}: ${ack.message}`)) : res(ack && ack.data); });
});

(async () => {
  const login = await http('POST', '/auth/login', { identifier: process.env.E2E_USER || 'frank', password: 'Demo@12345' });
  const token = login.accessToken;
  const sock = io(BASE, { auth: { token }, transports: ['websocket'] });
  await new Promise((res, rej) => { sock.on('connect', res); sock.on('connect_error', rej); });
  const seen = new Set();
  const samples = {};
  sock.onAny((ev, p) => { seen.add(ev); if (['gameCompleted', 'notification', 'robotJoined', 'cardsDistributed'].includes(ev) && !samples[ev]) samples[ev] = JSON.stringify(p).slice(0, 400); });

  const room = await emit(sock, 'createRoom', { name: 'E2E Quick', isPrivate: false, robotsAllowed: true, mode: 'QUICK' });
  const roomId = room.id || room.room?.id;
  console.log('room created', roomId);
  let gameId = room.gameId || null;
  let done = false; let acting = false; let lastKey = '';
  const finish = new Promise((res) => sock.on('gameCompleted', (p) => { done = true; res(p); }));

  async function act(state) {
    if (done || acting || !state || state.currentTurnSeat !== state.mySeat) return;
    const key = `${state.phase}:${state.trickNumber}:${state.currentTrick?.plays?.length}:${state.bidding?.history?.length}:${state.myCards?.length}`;
    if (key === lastKey) return;
    acting = true;
    try {
      const gid = state.gameId;
      if (state.phase === 'BIDDING') {
        // pass unless we must bid (first bidder may be forced)
        try { await emit(sock, 'passBid', { gameId: gid }); } catch (e) { await emit(sock, 'placeBid', { gameId: gid, amount: state.bidding.minBid }); }
      } else if (state.phase === 'TRUMP_SELECTION') {
        const cnt = {}; state.myCards.forEach((c) => { cnt[c.slice(-1)] = (cnt[c.slice(-1)] || 0) + 1; });
        const suit = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
        await emit(sock, 'selectTrump', { gameId: gid, suit });
      } else if (state.phase === 'GAME_PLAYING') {
        await emit(sock, 'playCard', { gameId: gid, card: (state.legalCards && state.legalCards[0]) || state.myCards[0] });
      }
      lastKey = key;
    } catch (e) { console.log('action error:', e.message); }
    acting = false;
  }
  const onState = (s) => { const st = s && (s.state || s); if (st && st.gameId) { gameId = st.gameId; act(st); } };
  sock.on('gameState', onState); sock.on('reconnectState', onState);

  // poll as a safety net (also covers robots acting between events)
  const poll = setInterval(async () => {
    if (!gameId || done) return;
    try { onState(await http('GET', `/games/${gameId}/state`, null, token)); } catch (e) { /* ignore */ }
  }, 700);
  const timer = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout waiting for GAME_COMPLETED')), TIMEOUT_MS));
  const res = await Promise.race([finish, timer]);
  clearInterval(poll);
  const gid = gameId || res.gameId;
  const state = await http('GET', `/games/${gid}/state`, null, token);
  const result = await http('GET', `/games/${gid}/result`, null, token).catch(() => null);
  console.log('phase:', state.phase, '| matchScore:', JSON.stringify(state.matchScore));
  console.log('result:', JSON.stringify(result).slice(0, 300));
  console.log('events seen:', [...seen].join(','));
  if (state.phase !== 'GAME_COMPLETED') throw new Error('final phase ' + state.phase);
  if (process.env.E2E_VERBOSE) console.log(samples);
  console.log('E2E OK');
  sock.close();
  process.exit(0);
})().catch((e) => { console.error('E2E FAIL', e.message); process.exit(1); });

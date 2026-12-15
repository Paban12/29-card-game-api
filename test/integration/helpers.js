'use strict';
const crypto = require('crypto');
const request = require('supertest');
const { io } = require('socket.io-client');
const { DataSource } = require('typeorm');
const E = require('../../src/game-engine');

const uid = () => crypto.randomUUID();

/** Boot the real Nest app on a random port with an in-memory SQLite database. */
async function boot(env = {}) {
  Object.assign(process.env, {
    SEED_ADMIN_EMAIL: 'admin@29cards.local',
    SEED_ADMIN_PASSWORD: 'Admin@12345',
    ROUND_DELAY_MS: '0', TRICK_PAUSE_MS: '0', EVENT_DELAY_MS: '0', WIN_TARGET: '3', MAX_ROUNDS: '50', DOUBLE_TIMEOUT_SECONDS: '10', ROBOT_THINK_MIN_MS: '0', ROBOT_THINK_MAX_MS: '5', TURN_TIMEOUT_SECONDS: '600', ROBOT_WAIT_SECONDS: '600',
    DISCONNECT_GRACE_MS: '0', ...env,
  });
  const { createApp } = require('../../src/main');
  const { runSeed } = require('../../src/seed/seed-data');
  const app = await createApp({ silent: true });
  await app.init();
  const ds = app.get(DataSource);
  await runSeed(ds, { quiet: true });
  await app.listen(0, '127.0.0.1');
  const port = app.getHttpServer().address().port;
  const base = `http://127.0.0.1:${port}`;
  const http = request(base);
  const ctx = { app, ds, port, base, http, sockets: [], users: [] };
  ctx.close = async () => { for (const s of ctx.sockets) s.close(); await app.close(); };
  return ctx;
}

let n = 0;
async function registerUser(ctx, prefix = 'p') {
  n += 1;
  const username = `${prefix}${Date.now().toString(36)}${n}`;
  const res = await ctx.http.post('/api/auth/register').send({ username, email: `${username}@t.local`, password: 'Passw0rd!' });
  if (res.status !== 201 && res.status !== 200) throw new Error('register failed ' + JSON.stringify(res.body));
  const d = res.body.data;
  const u = { id: d.user.id, username, token: d.accessToken, refresh: d.refreshToken, auth: { Authorization: `Bearer ${d.accessToken}` } };
  ctx.users.push(u);
  return u;
}
const api = (ctx, u) => ({
  get: (p) => ctx.http.get('/api' + p).set(u.auth),
  post: (p, b) => ctx.http.post('/api' + p).set(u.auth).send(b || {}),
  patch: (p, b) => ctx.http.patch('/api' + p).set(u.auth).send(b || {}),
  put: (p, b) => ctx.http.put('/api' + p).set(u.auth).send(b || {}),
});

async function adminLogin(ctx) {
  const res = await ctx.http.post('/api/admin/auth/login').send({ email: 'admin@29cards.local', password: 'Admin@12345' });
  if (res.status !== 200) throw new Error('admin login failed ' + JSON.stringify(res.body));
  const d = res.body.data;
  return { token: d.accessToken, refresh: d.refreshToken, permissions: d.permissions, auth: { Authorization: `Bearer ${d.accessToken}` } };
}

/** Connect a socket and record every event it receives (for assertions). */
function connect(ctx, token) {
  const s = io(ctx.base, { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false });
  s.log = [];
  s.onAny((event, payload) => s.log.push({ event, payload }));
  ctx.sockets.push(s);
  return new Promise((resolve, reject) => {
    s.on('connect_error', reject);
    s.once('authenticated', () => resolve(s));
    s.once('authenticationFailed', () => reject(new Error('auth failed')));
  });
}
const emit = (s, event, payload) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`ack timeout for ${event}`)), 15000);
  s.emit(event, payload, (ack) => { clearTimeout(t); resolve(ack); });
});
const waitFor = (s, event, pred = () => true, ms = 60000) => new Promise((resolve, reject) => {
  const hit = s.log.find((l) => l.event === event && pred(l.payload));
  if (hit) return resolve(hit.payload);
  const t = setTimeout(() => { s.off(event, h); reject(new Error(`timeout waiting for ${event}`)); }, ms);
  function h(p) { if (pred(p)) { clearTimeout(t); s.off(event, h); resolve(p); } }
  s.on(event, h);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Decide a human move from the player-private view (same engine API robots use). */
function decideHuman(view) {
  let a = null;
  try { a = E.decideAction(view, 'MEDIUM', E.DEFAULT_RULE_PROFILE); } catch (e) { a = null; }
  const b = view.bidding;
  if (view.phase === 'BIDDING') {
    if (a && a.type === 'bid' && a.amount >= b.nextMinBid) return a;
    return b.canPass ? { type: 'pass' } : { type: 'bid', amount: b.nextMinBid };
  }
  if (view.phase === 'DOUBLING') return { type: 'decline' };
  if (view.phase === 'TRUMP_SELECTION') return a && a.type === 'trump' ? a : { type: 'trump', suit: view.myCards[0].slice(-1) };
  if (a && a.type === 'play' && view.legalCards.includes(a.card)) return a;
  return { type: 'play', card: view.legalCards[0] };
}
const EVENT = { decline: 'declineDouble', double: 'doubleGame', redouble: 'redoubleGame', bid: 'placeBid', pass: 'passBid', trump: 'selectTrump', reveal: 'revealTrump', play: 'playCard' };

/** Make a socket-connected human play automatically when `gameState` says it is their turn. */
function autoPlay(s) {
  const seen = new Set();
  s.on('gameState', async (view) => {
    if (view.status !== 'PLAYING' || view.currentTurnSeat !== view.mySeat) return;
    const key = [view.gameId, view.roundNumber, view.phase, view.myCards.length, view.bidding.history.length, (view.currentTrick || { plays: [] }).plays.length, view.trickNumber, view.doubling ? view.doubling.state : ''].join(':');
    if (seen.has(key)) return;
    seen.add(key);
    const a = decideHuman(view);
    const payload = { gameId: view.gameId, actionId: uid() };
    if (a.type === 'bid') payload.amount = a.amount;
    if (a.type === 'trump') payload.suit = a.suit;
    if (a.type === 'play') payload.card = a.card;
    const ack = await emit(s, EVENT[a.type], payload).catch((e) => ({ success: false, message: e.message }));
    if (!ack.success) s.log.push({ event: '_actionRejected', payload: { a, ack } });
  });
}

module.exports = { boot, registerUser, api, adminLogin, connect, emit, waitFor, sleep, autoPlay, decideHuman, uid, E };

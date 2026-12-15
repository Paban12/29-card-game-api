'use strict';
const { io } = require('socket.io-client');
const { boot, registerUser, api, adminLogin, connect, emit, sleep } = require('./helpers');

let ctx; let admin;
beforeAll(async () => { ctx = await boot(); admin = await adminLogin(ctx); });
afterAll(async () => { if (ctx) await ctx.close(); });
const setGeneral = (patch) => ctx.http.put('/api/admin/settings').set(admin.auth).send({ 'general.settings': patch });
const waitEvent = (s, name, ms = 4000) => new Promise((resolve, reject) => {
  const hit = s.log.find((l) => l.event === name);
  if (hit) return resolve(hit.payload);
  const t = setTimeout(() => reject(new Error(`no ${name}`)), ms);
  s.once(name, (p) => { clearTimeout(t); resolve(p); });
});

describe('maintenance mode', () => {
  test('settings validation', async () => {
    expect((await setGeneral({ maintenanceMode: true, maintenanceEndsAt: '2001-01-01T00:00:00Z' })).status).toBe(400);
    expect((await setGeneral({ maintenanceEndsAt: 'soon' })).status).toBe(400);
    expect((await setGeneral({ maintenanceAllowList: ['bad name!'] })).status).toBe(400);
    expect((await setGeneral({ maintenanceMessage: 'x'.repeat(301) })).status).toBe(400);
  });

  test('off by default: status is public and the player API works', async () => {
    const u = await registerUser(ctx, 'mnt');
    const st = await ctx.http.get('/api/maintenance/status');
    expect(st.status).toBe(200);
    expect(st.body.data).toMatchObject({ active: false });
    expect((await api(ctx, u).get('/wallet')).status).toBe(200);
  });

  test('on: players get 503 MAINTENANCE; health, status, admin and allow-listed users still work', async () => {
    const u = await registerUser(ctx, 'blocked');
    const tester = await registerUser(ctx, 'testplayer');
    const ends = new Date(Date.now() + 3600000).toISOString();
    const r = await setGeneral({ maintenanceMode: true, maintenanceMessage: 'Back at 9', maintenanceEndsAt: ends, maintenanceAllowList: [tester.username] });
    expect(r.status).toBe(200);

    const blocked = await api(ctx, u).get('/wallet');
    expect(blocked.status).toBe(503);
    expect(blocked.body).toMatchObject({ code: 'MAINTENANCE', message: 'Back at 9', endsAt: ends });
    expect((await ctx.http.post('/api/auth/login').send({ identifier: u.username, password: 'Passw0rd!' })).status).toBe(503);
    expect((await ctx.http.post('/api/auth/register').send({ username: 'newbie1', email: 'n@t.local', password: 'Passw0rd!' })).status).toBe(503);

    expect((await ctx.http.get('/api/health')).status).toBe(200);
    const st = await ctx.http.get('/api/maintenance/status');
    expect(st.body.data).toMatchObject({ active: true, message: 'Back at 9', endsAt: ends });
    expect(st.body.data.allowList).toBeUndefined();
    expect((await ctx.http.get('/api/admin/settings').set(admin.auth)).status).toBe(200);

    expect((await api(ctx, tester).get('/wallet')).status).toBe(200);
    const login = await ctx.http.post('/api/auth/login').send({ identifier: tester.username, password: 'Passw0rd!' });
    expect(login.status).toBe(200);
    const refresh = await ctx.http.post('/api/auth/refresh').send({ refreshToken: tester.refresh });
    expect(refresh.status).toBe(200);
  });

  test('sockets: new connections are refused, connected players are told, new rooms are blocked', async () => {
    await setGeneral({ maintenanceMode: false });
    const tester = (await ctx.ds.getRepository('User').find()).find((x) => x.username.startsWith('testplayer'));
    const a = await registerUser(ctx, 'sock');
    const sockA = await connect(ctx, a.token);
    const sockT = await connect(ctx, ctx.users.find((x) => x.username === tester.username).token);
    const ends = new Date(Date.now() + 3600000).toISOString();
    await setGeneral({ maintenanceMode: true, maintenanceMessage: 'Soon', maintenanceEndsAt: ends, maintenanceAllowList: [tester.username] });
    expect(await waitEvent(sockA, 'maintenance:started')).toMatchObject({ message: 'Soon', endsAt: ends });
    await sleep(100);
    expect(sockT.log.some((l) => l.event === 'maintenance:started')).toBe(false); // allow-listed user is not kicked out

    const ack = await emit(sockA, 'createRoom', { name: 'T' });
    expect(ack).toMatchObject({ success: false, code: 'MAINTENANCE' });
    const ackT = await emit(sockT, 'createRoom', { name: 'T' });
    expect(ackT.success).toBe(true);

    const b = await registerUser(ctx, 'late').catch(() => null); // register is blocked => reuse an old user instead
    expect(b).toBeNull();
    const fresh = io(ctx.base, { auth: { token: a.token }, transports: ['websocket'], forceNew: true, reconnection: false });
    ctx.sockets.push(fresh);
    fresh.log = []; fresh.onAny((event, payload) => fresh.log.push({ event, payload }));
    const failed = await new Promise((res) => { fresh.once('authenticationFailed', res); });
    expect(failed).toMatchObject({ code: 'MAINTENANCE' });
    expect(fresh.log.some((l) => l.event === 'maintenance:started')).toBe(true);

    await setGeneral({ maintenanceMode: false });
    expect(await waitEvent(sockA, 'maintenance:ended')).toBeTruthy();
    expect((await api(ctx, a).get('/wallet')).status).toBe(200);
  });

  test('a player seated in a running match keeps playing but cannot create or join rooms over HTTP', async () => {
    const p = await registerUser(ctx, 'run');
    const room = await ctx.ds.getRepository('GameRoom').save({ code: 'MNT' + Math.floor(Math.random() * 900 + 100), name: 'Running', status: 'PLAYING' });
    await ctx.ds.getRepository('RoomPlayer').save({ roomId: room.id, userId: p.id, seat: 0 });
    await setGeneral({ maintenanceMode: true, maintenanceMessage: 'Back soon', maintenanceEndsAt: null, maintenanceAllowList: [] });
    expect((await api(ctx, p).get('/wallet')).status).toBe(200);
    expect((await api(ctx, p).post('/rooms', { name: 'New' })).status).toBe(503);
    const s = await connect(ctx, p.token); // reconnect during a running match is allowed
    expect(s.connected).toBe(true);
    await setGeneral({ maintenanceMode: false });
  });

  test('ends by itself when the end time passes', async () => {
    await ctx.ds.getRepository('AppSettings').update({ key: 'general.settings' }, { value: { maintenanceMode: true, maintenanceEndsAt: new Date(Date.now() - 1000).toISOString(), maintenanceAllowList: [] } });
    await sleep(2100); // settings cache
    const st = await ctx.http.get('/api/maintenance/status');
    expect(st.body.data.active).toBe(false);
  });
});

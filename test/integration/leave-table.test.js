'use strict';
const { boot, registerUser, api, connect, waitFor, sleep } = require('./helpers');

let ctx;
beforeAll(async () => { ctx = await boot(); });
afterAll(async () => { if (ctx) await ctx.close(); });

test('leaving a WAITING lobby frees the seat, transfers host, and closes an empty room', async () => {
  const a = await registerUser(ctx, 'la');
  const b = await registerUser(ctx, 'lb');
  const room = (await api(ctx, a).post('/rooms', { name: 'lobby leave' })).body.data;
  const joined = await api(ctx, b).post(`/rooms/${room.id}/join`);
  expect(joined.status).toBe(200);

  const left = await api(ctx, a).post(`/rooms/${room.id}/leave`);
  expect(left.status).toBe(200);
  expect(left.body.data.hostId).toBe(b.id);
  expect(left.body.data.seats.filter((s) => s.userId).map((s) => s.userId)).toEqual([b.id]);
  // the leaver is free to create/join again (not forced back into the room)
  const again = await api(ctx, a).post('/rooms', { name: 'second' });
  expect(again.status).toBe(201);
  await api(ctx, a).post(`/rooms/${again.body.data.id}/leave`);

  const last = await api(ctx, b).post(`/rooms/${room.id}/leave`);
  expect(last.body.data.status).toBe('CANCELLED');
});

test('leaving mid-game: a robot takes the seat, others get playerLeft + robotJoined, penalty is audited', async () => {
  const a = await registerUser(ctx, 'ga');
  const b = await registerUser(ctx, 'gb');
  const sa = await connect(ctx, a.token);
  const sb = await connect(ctx, b.token);
  const room = (await api(ctx, a).post('/rooms', { name: 'mid leave' })).body.data;
  await api(ctx, b).post(`/rooms/${room.id}/join`);
  const started = await api(ctx, a).post(`/rooms/${room.id}/start`);
  const gameId = started.body.data.gameId;
  expect(gameId).toBeTruthy();

  const bSeat = (await api(ctx, b).get(`/games/${gameId}/state`)).body.data.mySeat;
  const res = await api(ctx, b).post(`/games/${gameId}/leave`);
  expect(res.status).toBe(200);
  expect(res.body.data).toMatchObject({ left: true, penalty: true, robotReplaced: true, abandoned: false });

  const pl = await waitFor(sa, 'playerLeft', (p) => p.gameId === gameId);
  expect(pl.seat).toBe(bSeat);
  const rj = await waitFor(sa, 'robotJoined', (p) => p.gameId === gameId && p.seat === bSeat);
  expect(rj.username).toBeTruthy();

  // seat is now a robot, leaver can no longer act and is not in an active room
  const state = (await api(ctx, a).get(`/games/${gameId}/state`)).body.data;
  expect(state.players.find((p) => p.seat === bSeat).isRobot).toBe(true);
  const rejected = await api(ctx, b).post(`/games/${gameId}/pass`, { actionId: 'leave-test-action-1' });
  expect(rejected.status).toBe(403);
  const free = await api(ctx, b).post('/rooms', { name: 'after leave', mode: 'NORMAL' });
  expect(free.status).toBe(201);

  const audit = await ctx.ds.getRepository('GameAuditLog').find({ where: { gameId, action: 'leaveTable' } });
  expect(audit).toHaveLength(1);
  const act = await ctx.ds.getRepository('UserActivityLog').find({ where: { userId: b.id, action: 'game.leave' } });
  expect(act).toHaveLength(1);
  expect(act[0].meta.penalty).toBe(true);

  // host leaves too -> no humans remain -> game abandoned
  const last = await api(ctx, a).post(`/games/${gameId}/leave`);
  expect(last.body.data.abandoned).toBe(true);
  const game = await ctx.ds.getRepository('Game').findOne({ where: { id: gameId } });
  expect(game.status).toBe('CANCELLED');
  const r = await ctx.ds.getRepository('GameRoom').findOne({ where: { id: room.id } });
  expect(r.status).toBe('CANCELLED');
  await sleep(50);
  sb.close();
});

test('socket leaveTable abandons a game when robots are not allowed to take over', async () => {
  const a = await registerUser(ctx, 'sa');
  const s = await connect(ctx, a.token);
  const room = (await api(ctx, a).post('/rooms', { name: 'solo', mode: 'QUICK' })).body.data;
  expect(room.gameId).toBeTruthy();
  // seat in a room that disallows robots cannot be replaced
  await ctx.ds.getRepository('GameRoom').update({ id: room.id }, { robotsAllowed: false });
  const ack = await new Promise((resolve) => s.emit('leaveTable', { gameId: room.gameId }, resolve));
  expect(ack.success).toBe(true);
  expect(ack.data.abandoned).toBe(true);
  const g = await ctx.ds.getRepository('Game').findOne({ where: { id: room.gameId } });
  expect(g.status).toBe('CANCELLED');
});

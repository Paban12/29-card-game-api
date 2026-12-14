const B = 'http://127.0.0.1:4000/api';
async function j(m, p, body, t) {
  const r = await fetch(B + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let d; try { d = JSON.parse(txt); } catch { d = txt.slice(0, 200); }
  return { s: r.status, d };
}
const short = (x) => JSON.stringify(x, (k, v) => (Array.isArray(v) && v.length > 1 ? [v[0], '...len' + v.length] : (typeof v === 'string' && v.length > 60 ? v.slice(0, 20) + '..' : v))).slice(0, 1100);
(async () => {
  const lg = await j('POST', '/auth/login', { identifier: 'alice', password: 'Demo@12345' });
  console.log('LOGIN', lg.s, short(lg.d));
  const t = lg.d.data.accessToken;
  const reg = await j('POST', '/auth/register', { username: 'probe' + Date.now() % 100000, email: `p${Date.now()}@x.com`, password: 'Demo@12345' });
  console.log('REGISTER', reg.s, short(reg.d));
  for (const p of ['/users/me', '/users/me/stats', '/users/me/history', '/rooms', '/games', '/leaderboard', '/notifications', '/friends', '/online-count']) {
    const r = await j('GET', p, null, t); console.log('\nGET', p, r.s, short(r.d));
  }
  const room = await j('POST', '/rooms', { name: 'Probe', isPrivate: false, robotsAllowed: true, mode: 'QUICK' }, t);
  console.log('\nCREATE ROOM', room.s, short(room.d));
  const id = room.d.data.id || room.d.data.room?.id;
  for (const p of [`/rooms/${id}`, `/rooms/${id}/players`, '/rooms?status=WAITING&isPrivate=false&limit=20']) {
    const r = await j('GET', p, null, t); console.log('\nGET', p, r.s, short(r.d));
  }
  const b = await j('POST', '/auth/login', { identifier: 'bob', password: 'Demo@12345' });
  const fr = await j('POST', '/friends/' + b.d.data.user.id, null, t); console.log('\nADD FRIEND', fr.s, short(fr.d));
  console.log('\nGET /friends', short((await j('GET', '/friends', null, t)).d));
  await j('POST', `/rooms/${id}/leave`, null, t);
})();

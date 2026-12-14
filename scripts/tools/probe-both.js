const B='http://127.0.0.1:4000/api';
async function j(m,p,body,t){const r=await fetch(B+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:body?JSON.stringify(body):undefined});return {s:r.status,d:await r.json().catch(()=>null)}}
const short=(x,n=1500)=>JSON.stringify(x,(k,v)=>Array.isArray(v)&&v.length>1?[v[0],'...len'+v.length]:(typeof v==='string'&&v.length>50?v.slice(0,20)+'..':v)).slice(0,n);
(async()=>{
const f=(await j('POST','/auth/login',{identifier:'frank',password:'Demo@12345'})).d.data.accessToken;
for(const p of ['/users/me/stats','/users/me/history','/games','/leaderboard?limit=2','/notifications']){const r=await j('GET',p,null,f);console.log('\nUSER GET',p,r.s,short(r.d))}
const g=(await j('GET','/games',null,f)).d.data[0];const id=g.id||g.gameId;
for(const s of ['','/state','/history','/result']){const r=await j('GET','/games/'+id+s,null,f);console.log('\nUSER GET /games/:id'+s,r.s,short(r.d,1800))}
const a=(await j('POST','/admin/auth/login',{email:'admin@29cards.local',password:'Admin@12345'})).d.data.accessToken;
for(const p of ['dashboard/stats','rooms','games','games/active','robots/activity','reports/rooms','reports/games','reports/robots','audit-logs']){const r=await j('GET','/admin/'+p,null,a);console.log('\nADMIN GET',p,r.s,short(r.d,1300))}
const ar=(await j('GET','/admin/rooms',null,a)).d.data[0];
console.log('\nADMIN room',short((await j('GET','/admin/rooms/'+ar.id,null,a)).d,1200));
console.log('\nADMIN game',short((await j('GET','/admin/games/'+id,null,a)).d,2500));
const uid=(await j('GET','/users/me',null,f)).d.data.id;
console.log('\nADMIN user games',short((await j('GET','/admin/users/'+uid+'/games',null,a)).d));
console.log('\nADMIN user activity',short((await j('GET','/admin/users/'+uid+'/activity',null,a)).d));
console.log('\nADMIN user logins',short((await j('GET','/admin/users/'+uid+'/logins',null,a)).d));
})();

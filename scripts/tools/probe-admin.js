const B='http://127.0.0.1:4000/api';
async function j(m,p,body,t){const r=await fetch(B+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:body?JSON.stringify(body):undefined});const txt=await r.text();let d;try{d=JSON.parse(txt)}catch{d=txt.slice(0,200)}return {s:r.status,d}}
const short=(x)=>JSON.stringify(x,(k,v)=>Array.isArray(v)&&v.length>1?[v[0],'...len'+v.length]:v).slice(0,900);
(async()=>{
const l=await j('POST','/admin/auth/login',{email:'admin@29cards.local',password:'Admin@12345'});
console.log('LOGIN',short(l));const t=l.d.data.accessToken;
const paths=['dashboard/stats','dashboard/charts','dashboard/recent','users?page=1&limit=2','rooms','games','games/active','robots/config','robots/activity','reports/daily','reports/users','reports/rooms','reports/games','reports/robots','reports/weekly','reports/monthly','settings','settings/rule-profiles','roles','permissions','audit-logs?page=1'];
for(const p of paths){const r=await j('GET','/admin/'+p,null,t);console.log('\nGET',p,r.s,short(r.d))}
const u=await j('GET','/admin/users?limit=1',null,t);const id=u.d.data[0]?.id||u.d.data.items?.[0]?.id;
for(const s of ['','/games','/logins','/activity','/devices']){const r=await j('GET','/admin/users/'+id+s,null,t);console.log('\nGET users/:id'+s,r.s,short(r.d))}
const e=await fetch(B+'/admin/reports/users/export',{headers:{authorization:'Bearer '+t}});console.log('\nexport',e.status,(await e.text()).slice(0,150));
})();

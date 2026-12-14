const B='http://127.0.0.1:4000/api';
async function j(m,p,body,t){const r=await fetch(B+p,{method:m,headers:{'content-type':'application/json',authorization:'Bearer '+t},body:body?JSON.stringify(body):undefined});return r.status+' '+(await r.text()).slice(0,260)}
(async()=>{const a=(await (await fetch(B+'/admin/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'admin@29cards.local',password:'Admin@12345'})})).json()).data.accessToken;
const users=(await (await fetch(B+'/admin/users?sort=createdAt:desc&search=erin',{headers:{authorization:'Bearer '+a}})).json()).data;const u=users[0].id;
console.log('block',await j('POST','/admin/users/'+u+'/block',{reason:'test'},a));
console.log('unblock',await j('POST','/admin/users/'+u+'/unblock',{reason:'test'},a));
console.log('patch',await j('PATCH','/admin/users/'+u,{displayName:'Erin'},a));
console.log('robots',await j('PUT','/admin/robots/config',{enabled:true,waitSeconds:30,thinkMinMs:800,thinkMaxMs:2000,defaultDifficulty:'MEDIUM'},a));
console.log('settings',await j('PUT','/admin/settings',{'robots.config':{waitSeconds:30},'game.settings':{turnTimeoutSeconds:30,reconnectWindowSeconds:60,chatEnabled:true},'general.settings':{maintenanceMode:false,registrationOpen:true,appName:'29 Card Game'}},a).then(x=>x.slice(0,200)));
const role=await j('POST','/admin/roles',{key:'AUDITOR',name:'Auditor',permissions:[]},a);console.log('role',role);
const roles=(await (await fetch(B+'/admin/roles',{headers:{authorization:'Bearer '+a}})).json()).data;const r=roles.find(x=>x.key==='AUDITOR');
if(r)console.log('role upd',await j('PUT','/admin/roles/'+r.id,{permissions:['audit.view']},a));
const rooms=(await (await fetch(B+'/admin/rooms',{headers:{authorization:'Bearer '+a}})).json()).data;const pr=rooms.find(x=>x.status==='PLAYING');
if(pr){console.log('room cancel',await j('POST','/admin/rooms/'+pr.id+'/cancel',{reason:'x'},a));console.log('room close',await j('POST','/admin/rooms/'+pr.id+'/close',{reason:'x',force:true},a));}
})();

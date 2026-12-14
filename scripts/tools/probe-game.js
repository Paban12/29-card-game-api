const B='http://127.0.0.1:4000/api';
(async()=>{const a=(await (await fetch(B+'/admin/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'admin@29cards.local',password:'Admin@12345'})})).json()).data.accessToken;
const g=(await (await fetch(B+'/admin/games',{headers:{authorization:'Bearer '+a}})).json()).data.find(x=>x.status==='COMPLETED');
const d=(await (await fetch(B+'/admin/games/'+g.id,{headers:{authorization:'Bearer '+a}})).json()).data;
console.log(Object.keys(d));for(const k of Object.keys(d)) if(Array.isArray(d[k])) console.log(k,d[k].length,JSON.stringify(d[k][0]).slice(0,300));
})();

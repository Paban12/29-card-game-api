const B='http://127.0.0.1:4000/api';
(async()=>{const l=await (await fetch(B+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'erin',password:'Demo@12345'})})).json();const t=l.data.accessToken;
const r=await fetch(B+'/users/me',{method:'PATCH',headers:{'content-type':'application/json',authorization:'Bearer '+t},body:JSON.stringify({displayName:'Erin',avatar:'avatar-5'})});console.log(r.status,(await r.text()).slice(0,400));
const rf=await fetch(B+'/auth/refresh',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({refreshToken:l.data.refreshToken})});console.log('refresh',rf.status,(await rf.text()).slice(0,150));
const o=await fetch(B+'/auth/otp/request',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mobile:'+919999900001'})});console.log('otp',o.status,(await o.text()).slice(0,200));
const o2=await fetch(B+'/auth/otp/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mobile:'+919999900001',otp:'123456'})});console.log('otpv',o2.status,(await o2.text()).slice(0,200));
const f=await fetch(B+'/auth/forgot-password',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'erin@29cards.local'})});console.log('forgot',f.status,(await f.text()).slice(0,200));
const lo=await fetch(B+'/auth/logout',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+t},body:JSON.stringify({refreshToken:l.data.refreshToken})});console.log('logout',lo.status);
})();

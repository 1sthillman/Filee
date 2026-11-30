/* Cloudflare Worker Push Notification System
 * 
 * Setup:
 * 1. Create KV namespace: wrangler kv namespace create PUSH
 * 2. Add to wrangler.toml: [[kv_namespaces]] binding="PUSH" id="..."
 * 3. Add cron trigger: [triggers] crons=["* * * * *"]
 * 4. Generate VAPID keys and add as secrets:
 *    node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(async k=>{console.log('PRIV',JSON.stringify(await crypto.subtle.exportKey('jwk',k.privateKey)));console.log('PUB',Buffer.from(await crypto.subtle.exportKey('raw',k.publicKey)).toString('base64url'))})"
 * 5. Set secrets: VAPID_PRIV (JWK JSON), VAPID_PUB, VAPID_SUB (mailto:you@example.com)
 */

const b64u=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''),te=new TextEncoder();

async function vapid(env,aud){const k=await crypto.subtle.importKey('jwk',JSON.parse(env.VAPID_PRIV),{name:'ECDSA',namedCurve:'P-256'},false,['sign']),h=b64u(te.encode('{"typ":"JWT","alg":"ES256"}')),p=b64u(te.encode(JSON.stringify({aud,exp:Math.floor(Date.now()/1e3)+43200,sub:env.VAPID_SUB}))),sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},k,te.encode(h+'.'+p));return `vapid t=${h}.${p}.${b64u(sig)}, k=${env.VAPID_PUB}`}

const J=(o,c,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{'content-type':'application/json',...(c||{})}});

export async function pushFetch(req,env,cors){const u=new URL(req.url);if(!u.pathname.startsWith('/push/'))return null;if(req.method=='OPTIONS')return new Response(null,{status:204,headers:cors});

if(u.pathname=='/push/key')return J({key:env.VAPID_PUB},cors);

if(u.pathname=='/push/sub'&&req.method=='POST'){const {h,sub,tasks}=await req.json();if(!h||!sub||!sub.endpoint)return J({err:1},cors,400);const old=JSON.parse(await env.PUSH.get('s:'+h)||'{}'),ids=new Set((tasks||[]).map(t=>t.id)),keep=x=>(x||[]).filter(i=>ids.has(i));

await env.PUSH.put('s:'+h,JSON.stringify({sub,tasks:tasks||[],sent:keep(old.sent),pend:keep(old.pend)}),{expirationTtl:60*864e2*30});return J({ok:1},cors)}

if(u.pathname=='/push/due'){const h=u.searchParams.get('h'),k='s:'+h,r=JSON.parse(await env.PUSH.get(k)||'null');if(!r)return J({list:[]},cors);const list=r.tasks.filter(t=>r.pend.includes(t.id)).map(t=>({id:t.id,title:t.title,body:t.body}));r.pend=[];await env.PUSH.put(k,JSON.stringify(r),{expirationTtl:60*864e2*30});return J({list},cors)}

return J({err:'yok'},cors,404)}

export async function pushScheduled(env){const now=Date.now(),L=await env.PUSH.list({prefix:'s:'});for(const {name} of L.keys){const r=JSON.parse(await env.PUSH.get(name)||'null');if(!r)continue;const due=r.tasks.filter(t=>t.due<=now&&!r.sent.includes(t.id));if(!due.length)continue;

try{const res=await fetch(r.sub.endpoint,{method:'POST',headers:{TTL:'86400',Urgency:'high',Authorization:await vapid(env,new URL(r.sub.endpoint).origin)}});if(res.status==404||res.status==410){await env.PUSH.delete(name);continue}if(res.ok||res.status==201){due.forEach(t=>{r.sent.push(t.id);r.pend.push(t.id)});await env.PUSH.put(name,JSON.stringify(r),{expirationTtl:60*864e2*30})}}catch(e){}}}

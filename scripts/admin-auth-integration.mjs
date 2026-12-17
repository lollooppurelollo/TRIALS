import assert from 'node:assert/strict';
import express from 'express';
import {readFile} from 'node:fs/promises';
import {testDatabase} from './admin-test-db.mjs';
import {installAdmin} from '../lib/admin.js';
import {token} from '../lib/admin-core.js';
const db=await testDatabase(),app=express(),setup=token();
await installAdmin(app,db,{worker:false,env:{NODE_ENV:'development',ADMIN_SECRET:token(),ADMIN_SETUP_TOKEN:setup,EDIT_PASSWORD:'TRIAL'}});
const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));}),base='http://127.0.0.1:'+server.address().port;
let cookie='',csrf='',n=0;const check=(x,message)=>{assert.ok(x,message);n++;};
async function req(path,body=null){return fetch(base+'/api/admin'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',cookie,'x-admin-csrf':csrf},body:body?JSON.stringify(body):undefined});}
const first={setup_token:setup,password:'Password dedicata prima 2026!',confirm_password:'Password dedicata prima 2026!',recovery_code:'Recupero scelto da me 123456',confirm_recovery:'Recupero scelto da me 123456'};
async function login(password){const r=await req('/login',{password});if(r.ok){cookie=r.headers.get('set-cookie').split(';')[0];csrf=(await r.json()).csrf;}return r;}
try{
check((await (await req('/session')).json()).setup_available,'primo accesso disponibile');
check((await req('/setup',{...first,setup_token:'errata'})).status===400,'attivazione protetta');
check((await req('/setup',first)).ok,'password e recupero scelti dal sito');
check(!(await (await req('/session')).json()).setup_available,'bootstrap consumato');
check((await req('/setup',first)).status===400,'seconda attivazione negata');
const raw=(await db.query("SELECT value FROM trials_admin_meta WHERE key='admin_auth'")).rows[0].value;check(!raw.includes(first.password)&&!raw.includes(first.recovery_code),'solo hash conservati');
check((await login(first.password)).ok,'login con password scelta');
check((await req('/state')).ok,'sessione valida');
const changed={current_password:first.password,password:'Nuova password amministrativa 2026!',confirm_password:'Nuova password amministrativa 2026!'};
check((await req('/credentials',changed)).ok,'cambio password senza codice di recupero');
const authAfterChange=JSON.parse((await db.query("SELECT value FROM trials_admin_meta WHERE key='admin_auth'")).rows[0].value);
check(authAfterChange.recovery_hash===JSON.parse(raw).recovery_hash,'codice precedente conservato invariato');
check((await req('/state')).status===401,'vecchia sessione invalidata');
check((await login(first.password)).status===403,'vecchia password respinta');
check((await login(changed.password)).ok,'nuova password valida');
const codeChange={current_password:changed.password,recovery_code:'Nuovo recupero personale 123456',confirm_recovery:'Nuovo recupero personale 123456'};
check((await req('/recovery-code',codeChange)).ok,'cambio codice separato con password attuale');
check((await req('/state')).status===401,'sessione revocata al cambio del codice');
check((await login(changed.password)).ok,'password invariata dopo cambio codice');
check((await req('/recover',{...first,current_recovery:first.recovery_code})).status===400,'vecchio recupero respinto');
const recovered={...first,current_recovery:codeChange.recovery_code,recovery_code:'Terzo recupero personale 987654',confirm_recovery:'Terzo recupero personale 987654'};
check((await req('/recover',recovered)).ok,'recupero con codice scelto');
check((await req('/state')).status===401,'recupero invalida sessioni');
check((await req('/recover',recovered)).status===400,'codice consumato non riutilizzabile');
check((await login(first.password)).ok,'accesso ripristinato');
check((await req('/state')).ok,'configurazione conservata dopo recupero');
const html=await readFile(new URL('../views/patient.ejs',import.meta.url),'utf8');const radios=html.match(/<input[^>]+name="patient_study_type"[^>]*>/g);check(radios.length===4&&radios.every(s=>s.includes('sr-only')),'quattro radio invisibili ma accessibili');
console.log(`${n} verifiche password/recupero superate, database isolato.`);
}finally{await new Promise(resolve=>server.close(resolve));await db.close();}

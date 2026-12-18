import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {PDFDocument} from 'pdf-lib';
import express from 'express';
import {testDatabase} from './admin-test-db.mjs';
import {installAdmin} from '../lib/admin.js';
import {hashPassword,token,TYPES} from '../lib/admin-core.js';
import {prepareJobMaps,splitPdfAttachments} from '../lib/admin-maps.js';
import {processJob,startMailWorker} from '../lib/admin-mail.js';

const db=await testDatabase();
const app=express();
const password='Account locale di prova';
const secret=token();
const sent=[];
const transport={verify:async()=>true,sendMail:async mail=>{sent.push(mail);return {accepted:[mail.to]};}};
const env={NODE_ENV:'development',ADMIN_PASSWORD_HASH:await hashPassword(password),ADMIN_SECRET:secret,SMTP_FROM:'trials@example.org',PUBLIC_BASE_URL:'https://example.org'};
await installAdmin(app,db,{env,worker:false,transportOverride:transport});
const server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
const base=`http://127.0.0.1:${server.address().port}/api/admin`;
let cookie='',csrf='',worker;
async function request(path,method='GET',body,headers={}){
 return fetch(base+path,{method,headers:{'Content-Type':'application/json',cookie,'x-admin-csrf':csrf,...headers},body:body===undefined?undefined:JSON.stringify(body)});
}
async function state(){return (await request('/state')).json();}
async function insertStudy(title,status,type,setting,subtype){
 await db.query('INSERT INTO studies(title,clinical_areas,specific_clinical_areas,treatment_setting,status,study_type) VALUES($1,$2,$3,$4,$5,$6)',[title,['Mammella'],subtype?[subtype]:[],setting,status,type]);
}
const presetKeys=['mammella-tutti','mammella-interventistici'];
const runtime={transport,env,secret};
try{
 const session=await request('/login','POST',{password});
 assert.equal(session.status,200);
 cookie=session.headers.get('set-cookie').split(';')[0];
 csrf=(await session.json()).csrf;
 assert.equal((await state()).preset_maps.length,18);

 await insertStudy('Interventistico chiuso senza setting','arruolamento_terminato',TYPES[1],null,'Luminali');
 await insertStudy('Interventistico aperto senza setting','attivo',TYPES[1],null,'Luminali');
 const {rows}=await db.query('SELECT * FROM studies ORDER BY id');
 const model=globalThis.TrialsStudyMap.createAreaModel(rows,{area:'Mammella',types:TYPES},globalThis.TrialsEligibility);
 assert.equal(model.count,3);
 const missing=model.bands.find(band=>band.specific==='Luminali').segments[0];
 assert.equal(model.settings[missing.start],'Non specificato');
 assert.equal(missing.study.title,'Interventistico aperto senza setting');
 assert.ok(!model.bands.flatMap(band=>band.segments).some(segment=>segment.study.status==='arruolamento_terminato'));

 const refreshed=await request('/maps/presets/refresh','POST');
 assert.equal(refreshed.status,200);
 assert.equal((await refreshed.json()).count,18);
 const initial=(await state()).preset_maps;
 assert.equal(initial.find(map=>map.key===presetKeys[0]).print_info.studies,3);
 assert.equal(initial.find(map=>map.key===presetKeys[1]).print_info.studies,2);
 assert.equal(initial.find(map=>map.key==='polmone-tutti').print_info.studies,0);
 const download=await request('/maps/presets/mammella-tutti.pdf');
 const pdf=await PDFDocument.load(await download.arrayBuffer());
 assert.equal(pdf.getPageCount(),1);
 assert.equal(Math.round(pdf.getPage(0).getWidth()),1191);

 const listId=randomUUID();
 const profileId=randomUUID();
 const selection=[...presetKeys,`profile:${profileId}`];
 const profile={name:'Profilo personalizzato',area:'Mammella',specifics:['TNBC'],settings:['Adiuvante'],types:TYPES};
 assert.equal((await request('/records/'+listId,'PUT',{kind:'list',data:{name:'Lista simulata',recipients:[{email:'uno@example.org'}]}})).status,200);
 assert.equal((await request('/records/'+profileId,'PUT',{kind:'profile',data:profile})).status,200);
 const message={list_id:listId,subject:'Mappe di prova',message:'Invio simulato'};
 assert.equal((await request('/send','POST',{...message,map_keys:['invalid']},{'idempotency-key':randomUUID()})).status,400);
 const jobId=randomUUID();
 assert.equal((await request('/send','POST',{...message,map_keys:selection},{'idempotency-key':jobId})).status,202);
 await insertStudy('Studio aggiunto dopo l’accodamento','attivo',TYPES[2],'Neo-adiuvante','TNBC');
 const job=(await db.query('SELECT * FROM trials_mail_jobs WHERE id=$1',[jobId])).rows[0];
 await processJob(db,job,runtime);
 assert.equal(sent.length,1);
 assert.equal(sent[0].attachments.length,3);
 assert.equal(new Set(sent[0].attachments.map(file=>file.filename)).size,3);
 const refreshedAfterSend=(await state()).preset_maps;
 assert.equal(refreshedAfterSend.find(map=>map.key===presetKeys[0]).print_info.studies,4);
 assert.equal(refreshedAfterSend.find(map=>map.key===presetKeys[1]).print_info.studies,3);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM trials_preset_map_documents')).rows[0].n,18);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM trials_mail_job_maps')).rows[0].n,0);

 await db.query("UPDATE trials_preset_map_documents SET print_info='{}' WHERE map_key=$1",[presetKeys[0]]);
 assert.equal((await state()).preset_maps.find(map=>map.key===presetKeys[0]).print_info,undefined);
 assert.equal((await request('/maps/presets/mammella-tutti.pdf')).status,200);
 assert.equal((await state()).preset_maps.find(map=>map.key===presetKeys[0]).print_info.studies,4);
 await db.query("UPDATE studies SET status='arruolamento_terminato' WHERE title=$1",['Interventistico aperto senza setting']);
 assert.equal((await request('/maps/presets/mammella-tutti.pdf')).status,200);
 assert.equal((await state()).preset_maps.find(map=>map.key===presetKeys[0]).print_info.studies,3);

 const scheduleId=randomUUID();
 const schedule={...message,map_keys:selection,name:'Programmazione di prova',recurrence:{kind:'weekly',weekday:1,time:'09:00'},enabled:true,only_changed:true};
 assert.equal((await request('/records/'+scheduleId,'PUT',{kind:'schedule',data:schedule})).status,200);
 assert.equal((await request('/records/'+profileId,'DELETE',{version:1})).status,409);
 await db.query("UPDATE trials_admin_records SET data=jsonb_set(data,'{next_run}',to_jsonb('2026-01-01T08:00:00Z'::text)) WHERE id=$1",[scheduleId]);
 worker=startMailWorker(db,runtime);
 for(let attempt=0;attempt<80;attempt++){
  const {rows:jobs}=await db.query('SELECT status FROM trials_mail_jobs WHERE schedule_id=$1',[scheduleId]);
  if(jobs[0]?.status==='sent')break;
  await setTimeout(50);
 }
 assert.equal((await db.query('SELECT status FROM trials_mail_jobs WHERE schedule_id=$1',[scheduleId])).rows[0].status,'sent');
 assert.equal(sent.length,2);
 assert.equal(sent[1].attachments.length,3);
 worker.stop();

 const previous=(await db.query('SELECT data FROM trials_admin_records WHERE id=$1',[scheduleId])).rows[0].data.last_hash;
 const unchangedId=randomUUID();
 const unchanged={id:unchangedId,data:{...job.data,only_changed:true,previous_hash:previous}};
 await db.query('INSERT INTO trials_mail_jobs(id,data) VALUES ($1,$2)',[unchanged.id,unchanged.data]);
 await processJob(db,unchanged,runtime);
 assert.equal((await db.query('SELECT status FROM trials_mail_jobs WHERE id=$1',[unchanged.id])).rows[0].status,'unchanged');
 assert.equal(sent.length,2);

 const retry={id:randomUUID(),data:job.data};
 await db.query('INSERT INTO trials_mail_jobs(id,data) VALUES ($1,$2)',[retry.id,retry.data]);
 const frozen=await prepareJobMaps(db,retry);
 await insertStudy('Studio aggiunto a invio iniziato','attivo',TYPES[0],'Adiuvante','TNBC');
 assert.deepEqual(await prepareJobMaps(db,retry),frozen);

 const largeFiles=['a.pdf','b.pdf'].map(filename=>({filename,content:{length:12*1024*1024}}));
 assert.deepEqual(splitPdfAttachments(largeFiles).map(part=>part.length),[1,1]);
 const allKeys=initial.map(map=>map.key);
 const splitId=randomUUID();
 assert.equal((await request('/send','POST',{...message,map_keys:allKeys},{'idempotency-key':splitId})).status,202);
 const splitJob=(await db.query('SELECT * FROM trials_mail_jobs WHERE id=$1',[splitId])).rows[0];
 await processJob(db,splitJob,runtime);
 assert.deepEqual(sent.slice(-2).map(mail=>mail.attachments.length),[10,8]);
 assert.deepEqual(sent.slice(-2).map(mail=>mail.subject),['Mappe di prova (1/2)','Mappe di prova (2/2)']);
 assert.equal(new Set(sent.slice(-2).flatMap(mail=>mail.attachments.map(file=>file.filename))).size,18);

 const resume={id:randomUUID(),data:splitJob.data};
 await db.query('INSERT INTO trials_mail_jobs(id,data) VALUES ($1,$2)',[resume.id,resume.data]);
 await prepareJobMaps(db,resume);
 await db.query("INSERT INTO trials_mail_deliveries(job_id,email,sent_parts,total_parts) VALUES ($1,'uno@example.org',1,2)",[resume.id]);
 const beforeResume=sent.length;
 await processJob(db,resume,runtime);
 assert.equal(sent.length,beforeResume+1);
 assert.equal(sent.at(-1).subject,'Mappe di prova (2/2)');

 const retired={id:randomUUID(),data:job.data};
 await db.query('INSERT INTO trials_mail_jobs(id,data) VALUES ($1,$2)',[retired.id,retired.data]);
 const fresh=await prepareJobMaps(db,retired);
 await db.query("UPDATE trials_mail_job_maps SET content_hash='old' WHERE job_id=$1",[retired.id]);
 assert.equal((await prepareJobMaps(db,retired)).contentHash,fresh.contentHash);
 await db.query("UPDATE trials_mail_job_maps SET content_hash='old' WHERE job_id=$1",[retired.id]);
 await db.query("INSERT INTO trials_mail_deliveries(job_id,email,sent_parts,total_parts) VALUES ($1,'uno@example.org',1,2)",[retired.id]);
 await assert.rejects(prepareJobMaps(db,retired),{code:'MAP_SNAPSHOT_RETIRED'});
 console.log('Verificati 18 PDF, sovrascrittura, invii manuali e programmati, divisione 10+8 e ripresa dalla seconda email. Nessun invio reale.');
}finally{
 worker?.stop();
 await new Promise(resolve=>server.close(resolve));
 await db.close();
}

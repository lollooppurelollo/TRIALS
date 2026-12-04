import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { normalize, digest, eventIdentity, mergeStudy, validateImport } from './study-import.js';

const args=process.argv.slice(2);
const option=(name,fallback)=>{const i=args.indexOf(name);return i<0?fallback:args[i+1];};
const base=option('--base','https://trials-strategy.duckdns.org').replace(/\/$/,'');
const input=option('--input');
const stateDir=path.resolve(option('--state','work/import-state'));
const apply=args.includes('--apply');
const password=process.env.TRIALS_EDIT_PASSWORD;
if(!input) throw new Error('Uso: node import-studies.mjs --input bundle.json [--apply] [--pilot KEY | --after-pilot] [--state DIRECTORY]');
if(apply&&!password) throw new Error('Impostare TRIALS_EDIT_PASSWORD nell’ambiente');
await fs.mkdir(stateDir,{recursive:true});
let lock;
try { lock=await fs.open(path.join(stateDir,'import.lock'),'wx'); }
catch { throw new Error('Un’altra importazione è attiva. Controllare il processo prima di rimuovere import.lock.'); }
const save=async(name,value)=>{const target=path.join(stateDir,name+'.json');await fs.writeFile(target+'.tmp',JSON.stringify(value,null,2));await fs.rename(target+'.tmp',target);};
const getState=async key=>{try{return JSON.parse(await fs.readFile(path.join(stateDir,key+'.json'),'utf8'));}catch(e){if(e.code==='ENOENT') return null;throw e;}};
async function request(method,route,body) {
  const response=await fetch(base+route,{method,headers:{'content-type':'application/json',...(password?{'x-edit-password':password}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(120000)});
  const text=await response.text();
  if(!response.ok) throw new Error(`${method} ${route}: HTTP ${response.status}: ${text.slice(0,350)}`);
  try{return JSON.parse(text);}catch{throw new Error(`${route}: risposta JSON non valida`);}
}
const sha = data=>createHash('sha256').update(data).digest('hex');
const bytes=data=>Buffer.from(data.replace(/^data:[^;]+;base64,/,''),'base64');
async function expand(record){
  const result=structuredClone(record);
  result.attachments=[];
  for(const file of record.attachments||[]){
    const data=await fs.readFile(file.path);
    if(sha(data)!==file.sha256)throw new Error(`Allegato cambiato: ${file.name}`);
    result.attachments.push({...file,data:`data:${file.mime};base64,${data.toString('base64')}`});
  }
  return result;
}
function identityMatches(record,list){
  const aliases=new Set([record.study.title,...(record.aliases||[])].map(normalize));
  return list.filter(s=>aliases.has(normalize(s.title)) || (record.study.study_code&&normalize(s.study_code)===normalize(record.study.study_code)) || s.internal_notes?.includes(`[TRIALS_IMPORT:${record.source_key}]`));
}
async function verify(record,id,expectation){
  const study=await request('GET',`/api/studies/${id}`), events=await request('GET',`/api/timeline/${id}`);
  const errors=[];
  for(const [field,value] of Object.entries(expectation.fields)) if(digest(study[field]??null)!==digest(value??null)) errors.push(`Campo diverso: ${field}`);
  for(const arm of expectation.arms) if(!study.arms.some(a=>a.arm_code===arm.arm_code&&a.arm_label===arm.arm_label))errors.push(`Braccio mancante: ${arm.arm_code}`);
  for(const ev of expectation.events) if(!events.some(e=>eventIdentity(e)===eventIdentity(ev)))errors.push(`Evento mancante/diverso: ${ev.title}`);
  for(const file of record.attachments||[]){
    const all=[...(study.extra_files||[]),...(study.protocol_pdf?[{data:study.protocol_pdf}]:[]),...(study.study_schema?[{data:study.study_schema}]:[])];
    const found=(file.field==='protocol_pdf'&&!!study.protocol_pdf)||(file.field==='study_schema'&&!!study.study_schema)||all.some(f=>f.data&&(sha(bytes(f.data))===file.sha256||f.name===file.name));
    if(!found)errors.push(`Allegato mancante: ${file.name}`);
  }
  await save(record.source_key+'-saved',{study,events});
  if(errors.length)throw new Error('Verifica fallita: '+errors.join('; '));
  return {id,fields:Object.keys(expectation.fields).length,arms:study.arms.length,events:events.length,attachments:(study.extra_files||[]).length+(study.protocol_pdf?1:0)+(study.study_schema?1:0)};
}
try {
  const bundle=JSON.parse(await fs.readFile(input,'utf8'));
  if(!Array.isArray(bundle.studies)||new Set(bundle.studies.map(r=>r.source_key)).size!==bundle.studies.length)throw new Error('Elenco studi mancante o chiavi duplicate');
  let records=bundle.studies;
  const pilot=option('--pilot');
  if(pilot) records=records.filter(r=>r.source_key===pilot);
  if(pilot&&records.length!==1)throw new Error('Studio pilota non trovato o duplicato');
  if(apply&&!pilot&&!args.includes('--after-pilot'))throw new Error('Eseguire prima --pilot KEY e poi --after-pilot');
  if(args.includes('--after-pilot')){
    const gate=await getState('pilot-verified');
    if(!gate?.verified)throw new Error('Prova pilota verificata mancante');
  }
  if(apply)await request('POST','/api/verify-password',{});
  let list=await request('GET','/api/studies');
  if(!(await getState('baseline'))) {
    const baseline=[];
    for(const s of list)baseline.push({study:await request('GET',`/api/studies/${s.id}`),events:await request('GET',`/api/timeline/${s.id}`),overrides:await request('GET',`/api/timeline-overrides/${s.id}`)});
    await save('baseline',{base,created_at:new Date().toISOString(),studies:baseline});
  }
  const report=[];
  for(const raw of records){
    if(raw.blocked){report.push({key:raw.source_key,blocked:raw.blocked});continue;}
    const hash=digest(raw), old=await getState(raw.source_key);
    if(old?.hash&&old.hash!==hash)throw new Error(`${raw.source_key}: dati cambiati rispetto al registro; revisione necessaria`);
    if(old?.phase==='verified') {
      const current=await request('GET',`/api/studies/${old.id}`);
      if(apply&&Object.hasOwn(current,'study_type')&&!current.study_type&&raw.study.study_type){
        await save(raw.source_key+'-before-type',current);
        await request('PUT',`/api/studies/${old.id}`,{study_type:raw.study.study_type});
        old.expectation.fields.study_type=raw.study.study_type;
        await save(raw.source_key,old);
      }
      await verify(raw,old.id,old.expectation);report.push({key:raw.source_key,id:old.id,repeated:true});continue;
    }
    const record=await expand(raw);
    validateImport(record);
    const matches=identityMatches(record,list);
    if(matches.length>1){report.push({key:record.source_key,blocked:'Più schede corrispondenti',matches:matches.map(s=>s.id)});continue;}
    let existing=matches.length?await request('GET',`/api/studies/${matches[0].id}`):null;
    const marker=`[TRIALS_IMPORT:${record.source_key}]`;
    const notes=[marker,record.notes,...(record.ambiguities||[]).map(t=>'DA VERIFICARE: '+t)].filter(Boolean).join('\n');
    // Non inventa un campo study_type se la versione pubblicata non lo supporta.
    const study={...record.study};
    if(!Object.hasOwn(list[0]||{},'study_type'))delete study.study_type;
    if(!apply){report.push({key:record.source_key,action:existing?'merge':'create',criteria:study.criteria?.length,events:record.events.length,files:record.attachments.length});continue;}
    let state=old||{hash,phase:'prepared',id:existing?.id};
    await save(record.source_key,state);
    if(!existing){
      if(old?.phase==='creating')throw new Error(`${record.source_key}: esito POST incerto, controllare il sito prima di riprovare`);
      const payload={...study,internal_notes:notes,arms:record.arms,events:record.events,extra_files:[]};
      for(const file of record.attachments){if(file.field==='protocol_pdf')payload.protocol_pdf=file.data;else if(file.field==='study_schema'){payload.study_schema=file.data;payload.study_schema_mime=file.mime;}else payload.extra_files.push({name:file.name,mime:file.mime,data:file.data});}
      if(Buffer.byteLength(JSON.stringify(payload))>48*1024*1024)throw new Error('Payload oltre il limite di 48 MiB');
      state.phase='creating';await save(record.source_key,state);
      const created=await request('POST','/api/studies',payload);
      state.id=created.id;state.phase='created';await save(record.source_key,state);
      list.push({...created,title:study.title});
      state.expectation={fields:study,arms:record.arms,events:record.events};
      // Versioni precedenti del server possono ignorare events nel POST.
      const savedEvents=await request('GET',`/api/timeline/${created.id}`);
      for(const ev of record.events)if(!savedEvents.some(e=>eventIdentity(e)===eventIdentity(ev)))await request('POST',`/api/timeline/${created.id}`,ev);
    }else{
      state.id=existing.id;
      const {patch,conflicts}=mergeStudy(existing,study);
      // Non modifica automaticamente criteri, bracci, timeline o allegati locali.
      if(!existing.internal_notes?.includes(marker))patch.internal_notes=[existing.internal_notes,notes].filter(Boolean).join('\n\n');
      const arms=[...existing.arms],safeArms=[];
      for(const a of record.arms){const found=arms.find(x=>normalize(x.arm_code)===normalize(a.arm_code)||normalize(x.arm_label)===normalize(a.arm_label));if(!found){arms.push(a);safeArms.push(a);}else if(found.arm_code!==a.arm_code||found.arm_label!==a.arm_label)conflicts.push({field:'arms',local:found,proposed:a});}
      const beforeDigest=digest(existing);
      if(digest(await request('GET',`/api/studies/${existing.id}`))!==beforeDigest)throw new Error('Modifica concorrente rilevata: importazione fermata');
      if(Object.keys(patch).length||safeArms.length)await request('PUT',`/api/studies/${existing.id}`,{...patch,...(safeArms.length?{arms}: {})});
      let saved=await request('GET',`/api/studies/${existing.id}`);
      for(const file of record.attachments){
        const all=[...(saved.extra_files||[]),...(saved.protocol_pdf?[{data:saved.protocol_pdf}]:[]),...(saved.study_schema?[{data:saved.study_schema}]:[])];
        if(all.some(f=>f.name===file.name||f.data&&sha(bytes(f.data))===file.sha256))continue;
        if(file.field&&saved[file.field]){conflicts.push({field:file.field,proposed_file:file.name,reason:'Allegato locale già presente: conservato senza aggiungere una copia.'});continue;}
        if(file.field==='protocol_pdf'&&!saved.protocol_pdf)await request('PATCH',`/api/studies/${existing.id}/files`,{field:'protocol_pdf',data:file.data,mime:file.mime,name:file.name});
        else if(file.field==='study_schema'&&!saved.study_schema)await request('PATCH',`/api/studies/${existing.id}/files`,{field:'study_schema',data:file.data,mime:file.mime,name:file.name});
        else await request('PUT',`/api/studies/${existing.id}`,{extra_files:[...(saved.extra_files||[]),{name:file.name,mime:file.mime,data:file.data}]});
        saved=await request('GET',`/api/studies/${existing.id}`);
      }
      const events=await request('GET',`/api/timeline/${existing.id}`), addedEvents=[];
      for(const ev of record.events){
        if(events.some(e=>eventIdentity(e)===eventIdentity(ev)))continue;
        if(events.some(e=>normalize(e.title)===normalize(ev.title))){conflicts.push({field:'events',proposed:ev});continue;}
        if(ev.arm_codes.some(c=>c!=='ALL'&&!arms.some(a=>a.arm_code===c)))continue;
        const created=await request('POST',`/api/timeline/${existing.id}`,ev);events.push(created);addedEvents.push(ev);
      }
      state.conflicts=conflicts;
      state.expectation={fields:{...Object.fromEntries(Object.keys(study).filter(k=>existing[k]!=null).map(k=>[k,existing[k]])),...patch},arms,events:addedEvents};
    }
    await save(record.source_key,state);
    state.verification=await verify(raw,state.id,state.expectation);state.phase='verified';
    await save(record.source_key,state);
    if(pilot)await save('pilot-verified',{verified:true,key:record.source_key,id:state.id,hash});
    report.push({key:record.source_key,...state.verification,conflicts:state.conflicts||[]});
    console.log(JSON.stringify(report.at(-1)));
  }
  await save(apply?'report':'dry-run',report);
  console.log(JSON.stringify({studies:report.length,verified:report.filter(r=>r.id).length,blocked:report.filter(r=>r.blocked).length,dry_run:!apply}));
}finally{await lock.close();await fs.unlink(path.join(stateDir,'import.lock'));}

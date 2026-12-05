import fs from 'node:fs/promises';
import path from 'node:path';
import {digest,eventIdentity,validateImport} from './study-import.js';
const args=process.argv.slice(2),opt=(n,d)=>args.includes(n)?args[args.indexOf(n)+1]:d;
const input=opt('--input'),previous=opt('--previous'),dir=path.resolve(opt('--state','work/import-state')),apply=args.includes('--apply');
if(!input||!previous)throw Error('Uso: revise-import.mjs --previous precedente.json --input revisionato.json [--apply] [--pilot KEY]');
const base=opt('--base','https://trials-strategy.duckdns.org').replace(/\/$/,'');
async function req(method,route,body){const res=await fetch(base+route,{method,headers:{'content-type':'application/json','x-edit-password':process.env.TRIALS_EDIT_PASSWORD||''},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(120000)});const t=await res.text();if(!res.ok)throw Error(method+' '+route+' HTTP '+res.status+' '+t.slice(0,200));return t?JSON.parse(t):null;}
const read=async p=>JSON.parse(await fs.readFile(p,'utf8'));
const save=async(p,v)=>{await fs.writeFile(p+'.tmp',JSON.stringify(v,null,2));await fs.rename(p+'.tmp',p);};
const old=await read(previous),next=await read(input),pilot=opt('--pilot');
const report=[];
const shape=e=>eventIdentity({...e,notes:null,indications:null});
const lock=await fs.open(path.join(dir,'import.lock'),'wx');
try{
 if(apply)await req('POST','/api/verify-password',{});
 for(const r of next.studies){
  if(r.blocked||(pilot&&r.source_key!==pilot))continue;
  const before=old.studies.find(x=>x.source_key===r.source_key);
  const statePath=path.join(dir,r.source_key+'.json'),state=await read(statePath);
  if(state.hash===digest(r)){report.push({study:r.folder,id:state.id,already_revised:true});continue;}
  if(state.hash!==digest(before))throw Error(r.folder+': impronta del registro inattesa');
  const expanded=structuredClone(r);
  expanded.attachments=await Promise.all(r.attachments.map(async f=>({...f,data:'data:'+f.mime+';base64,'+(await fs.readFile(f.path)).toString('base64')})));
  validateImport(expanded);
  const [study,events,overrides]=await Promise.all([req('GET','/api/studies/'+state.id),req('GET','/api/timeline/'+state.id),req('GET','/api/timeline-overrides/'+state.id)]);
  const revisionPath=path.join(dir,r.source_key+'-revision-'+digest(r).slice(0,12)+'.json');
  let revision;try{revision=await read(revisionPath);}catch(e){if(e.code!=='ENOENT')throw e;}
  if(revision&&revision.next_hash!==digest(r))throw Error(r.folder+': piano di revisione diverso');
  if(!revision){
   const owned=new Set(state.expectation.events.map(eventIdentity));
   for(const e of state.expectation.events)if(!events.some(a=>eventIdentity(a)===eventIdentity(e)))throw Error(r.folder+': evento importato modificato o rimosso; revisione manuale richiesta');
   const remaining=events.filter(e=>owned.has(eventIdentity(e))),actions=[];
   for(const desired of r.events){
    let i=remaining.findIndex(e=>eventIdentity(e)===eventIdentity(desired));
    if(i>=0){remaining.splice(i,1);continue;}
    i=remaining.findIndex(e=>shape(e)===shape(desired));
    if(i>=0){const prior=remaining.splice(i,1)[0];actions.push({method:'PATCH',route:'/api/timeline/'+prior.id,before:eventIdentity(prior),after:eventIdentity(desired),body:desired});}
    else actions.push({method:'POST',route:'/api/timeline/'+state.id,after:eventIdentity(desired),body:desired});
   }
   if(overrides.length&&remaining.length)throw Error(r.folder+': override locali presenti; cancellazione di eventi sospesa');
   for(const e of remaining)actions.push({method:'DELETE',route:'/api/timeline/'+e.id,before:eventIdentity(e)});
   const patch={},promotions=[];
   for(const [key,value] of Object.entries(r.study))if(digest(value??null)!==digest(before.study[key]??null)){
    if(digest(study[key]??null)!==digest(before.study[key]??null))throw Error(r.folder+': modifica locale al campo '+key);
    patch[key]=value;
   }
   if(digest(r.arms)!==digest(before.arms)){
    const arms=a=>a.map(x=>({arm_code:x.arm_code,arm_label:x.arm_label})).sort((a,b)=>a.arm_code.localeCompare(b.arm_code));
    if(digest(arms(study.arms))!==digest(arms(before.arms))||overrides.length)throw Error(r.folder+': bracci o override modificati localmente');
    const valid=new Set(['ALL',...r.arms.map(a=>a.arm_code)]);
    if(events.some(e=>!owned.has(eventIdentity(e))&&e.arm_codes.some(c=>!valid.has(c))))throw Error('Evento locale associato a un braccio rimosso');
    patch.arms=r.arms;
   }
   const renamed=structuredClone(study.extra_files||[]),used=new Set();let rename=false;
   for(let i=0;i<r.attachments.length;i++){
    const file=r.attachments[i],prior=before.attachments.find(f=>f.sha256===file.sha256&&f.path===file.path);
    if(prior&&prior.name!==file.name){const j=renamed.findIndex((f,j)=>!used.has(j)&&f.name===prior.name);if(j<0)throw Error('Allegato da rinominare assente');renamed[j].name=file.name;used.add(j);rename=true;}
   }
   if(rename)patch.extra_files=renamed;
   for(const file of expanded.attachments.filter(f=>f.field==='protocol_pdf')){
    const prior=before.attachments.find(f=>f.sha256===file.sha256&&!f.field);
    if(!prior)continue;
    if(study.protocol_pdf)throw Error('Protocollo locale presente: promozione allegato sospesa');
    const extras=patch.extra_files||renamed;
    const ownedFile=extras.findIndex(f=>f.name===prior.name&&digest(Buffer.from(f.data.split(',').at(-1),'base64').toString('base64'))===digest(Buffer.from(file.data.split(',').at(-1),'base64').toString('base64')));
    if(ownedFile<0)throw Error('Originale firmato non riconosciuto negli allegati');
    patch.protocol_pdf=file.data;patch.extra_files=extras.filter((_,i)=>i!==ownedFile);
    promotions.push({name:prior.name,data_hash:digest(Buffer.from(file.data.split(',').at(-1),'base64').toString('base64'))});
   }
   const newAmbiguities=r.ambiguities.filter(a=>!study.internal_notes?.includes(a));
   if(newAmbiguities.length)patch.internal_notes=[study.internal_notes,...newAmbiguities.map(a=>'DA VERIFICARE: '+a)].filter(Boolean).join('\n');
   if(r.duration_summary){
    const prefix='Durata del calendario verificata: ',text=patch.internal_notes??study.internal_notes??'';
    const lines=text.split('\n'),existing=lines.find(line=>line.startsWith(prefix));
    if(existing&&existing!==prefix+before.duration_summary&&existing!==prefix+r.duration_summary)throw Error('Nota locale sulla durata modificata: revisione sospesa');
    patch.internal_notes=[...lines.filter(line=>!line.startsWith(prefix)),prefix+r.duration_summary].join('\n');
   }
   if(Object.keys(patch).length)actions.push({method:'PUT',route:'/api/studies/'+state.id,body:patch,study_before:digest(study),study_fields:Object.keys(patch)});
   for(const file of expanded.attachments.filter(f=>f.field)){
    if(patch[file.field])continue;
    const prior=before.attachments.find(f=>f.field===file.field);
    if(prior?.sha256===file.sha256)continue;
    actions.push({method:'PATCH',route:'/api/studies/'+state.id+'/files',body:{field:file.field,data:file.data,mime:file.mime,name:file.name},file_before:digest(study[file.field]??null),file_field:file.field});
   }
   for(const promotion of promotions)actions.push({method:'PATCH',route:'/api/studies/'+state.id+'/files',body:{field:'extra_files',action:'remove'},file_remove:promotion});
   revision={id:state.id,source_key:r.source_key,next_hash:digest(r),previous_hash:state.hash,reason:'Verifica delle note alle X e delle condizioni di calendario sulle fonti locali',before:{study,events,overrides},actions};
   if(apply)await save(revisionPath,revision);
  }
  if(!apply){report.push({study:r.folder,id:state.id,actions:revision.actions.length});continue;}
  for(const action of revision.actions){
   if(action.done)continue;
   // Dopo un'interruzione si rilegge l'esito: nessun POST viene ripetuto alla cieca.
   if(action.method==='POST'){
    const now=await req('GET','/api/timeline/'+state.id);
    if(now.some(e=>eventIdentity(e)===action.after)){action.done=true;await save(revisionPath,revision);continue;}
    if(action.started)throw Error(r.folder+': esito POST incerto, controllare prima di riprovare');
   }else if(action.before){
    const now=await req('GET','/api/timeline/'+state.id),id=action.route.split('/').at(-1),found=now.find(e=>String(e.id)===id);
    if((action.method==='DELETE'&&!found)||(action.after&&found&&eventIdentity(found)===action.after)){action.done=true;await save(revisionPath,revision);continue;}
    if(!found||eventIdentity(found)!==action.before)throw Error('Evento modificato durante la revisione: '+action.route);
   }else if(action.file_remove){
    const now=await req('GET','/api/studies/'+state.id),file=action.file_remove;
    if(!now.protocol_pdf||digest(Buffer.from(now.protocol_pdf.split(',').at(-1),'base64').toString('base64'))!==file.data_hash)throw Error('Protocollo principale non verificato prima della deduplicazione');
    const index=now.extra_files.findIndex(f=>f.name===file.name&&digest(Buffer.from(f.data.split(',').at(-1),'base64').toString('base64'))===file.data_hash);
    if(index<0){action.done=true;await save(revisionPath,revision);continue;}
    action.body.index=index;
   }else if(action.study_before){
    const now=await req('GET','/api/studies/'+state.id);
    if(action.study_fields.every(k=>digest(now[k]??null)===digest(action.body[k]??null))){action.done=true;await save(revisionPath,revision);continue;}
    if(digest(now)!==action.study_before)throw Error('Studio modificato durante la revisione');
   }else if(action.file_field){
    const now=await req('GET','/api/studies/'+state.id);
    if(now[action.file_field]===action.body.data){action.done=true;await save(revisionPath,revision);continue;}
    if(digest(now[action.file_field]??null)!==action.file_before)throw Error('Allegato modificato durante la revisione');
   }
   action.started=true;await save(revisionPath,revision);
   await req(action.method,action.route,action.body);
   action.done=true;await save(revisionPath,revision);
  }
  const saved={study:await req('GET','/api/studies/'+state.id),events:await req('GET','/api/timeline/'+state.id)};
  for(const [key,value] of Object.entries(r.study))if(digest(saved.study[key]??null)!==digest(value??null))throw Error('Campo non verificato '+r.folder+': '+key);
  for(const arm of r.arms)if(!saved.study.arms.some(a=>a.arm_code===arm.arm_code&&a.arm_label===arm.arm_label))throw Error('Braccio non verificato '+r.folder+': '+arm.arm_code);
  for(const e of r.events)if(!saved.events.some(x=>eventIdentity(x)===eventIdentity(e)))throw Error('Evento non verificato '+e.title);
  state.hash=digest(r);state.expectation={fields:r.study,arms:r.arms,events:r.events};state.phase='verified';state.revision={reason:revision.reason,previous_hash:revision.previous_hash,actions:revision.actions.length};
  await save(statePath,state);await save(path.join(dir,r.source_key+'-saved.json'),saved);
  report.push({study:r.folder,id:state.id,actions:revision.actions.length,events:saved.events.length});console.log(JSON.stringify(report.at(-1)));
 }
 await save(path.join(dir,apply?'revision-report.json':'revision-preview.json'),report);
 console.log(JSON.stringify({studies:report.length,actions:report.reduce((s,r)=>s+(r.actions||0),0),applied:apply}));
}finally{await lock.close();await fs.unlink(path.join(dir,'import.lock'));}

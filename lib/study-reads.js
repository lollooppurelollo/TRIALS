import {performance} from 'node:perf_hooks';

export const SEARCH_SQL = `SELECT id, title, subtitle, map_summary, study_code, clinical_areas,
 specific_clinical_areas, further_specifics, treatment_setting, eligibility_profiles,
 min_treatment_line, max_treatment_line, status, study_type
 FROM studies ORDER BY created_at ASC`;
export const DETAILS_SQL = `SELECT s.id, s.title, s.subtitle, s.map_summary, s.study_code, s.clinical_areas,
 s.specific_clinical_areas, s.further_specifics, s.treatment_setting, s.eligibility_profiles,
 s.min_treatment_line, s.max_treatment_line, s.internal_notes, s.pi_contacts,
 s.status, s.study_type, s.criteria, s.created_at, s.total_weeks, s.cycle_weeks,
 s.cost_center, s.main_contacts, s.notes, s.study_schema_mime,
 COALESCE((SELECT json_agg(json_build_object('arm_code', a.arm_code, 'arm_label', a.arm_label)
 ORDER BY a.sort_order) FROM study_arms a WHERE a.study_id = s.id), '[]'::json) AS arms
 FROM studies s WHERE s.id = $1`;
export const FILES_META_SQL = `SELECT id,
 (COALESCE(octet_length(protocol_pdf), 0) > 0) AS has_protocol_pdf,
 (COALESCE(octet_length(study_schema), 0) > 0) AS has_study_schema, study_schema_mime,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('index', f.ordinality - 1,
 'name', f.item->>'name', 'mime', f.item->>'mime') ORDER BY f.ordinality)
 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(extra_files) = 'array' THEN extra_files ELSE '[]'::jsonb END)
 WITH ORDINALITY AS f(item, ordinality)), '[]'::jsonb) AS extra_files_meta
 FROM studies WHERE id = $1`;

export function createReadCache(load, {ttlMs=5000, now=Date.now}={}) {
 let value, expires=0, pending=null, generation=0;
 return {
  async get() {
   if(value !== undefined && now()<expires)return {value,cache:'hit'};
   if(pending)return {value:await pending,cache:'shared'};
   const currentGeneration=generation;
   const request=Promise.resolve().then(load);pending=request;
   try {
    const result=await request;
    if(currentGeneration===generation){value=result;expires=now()+ttlMs;}
    return {value:result,cache:'miss'};
   } finally {if(pending===request)pending=null;}
  },
  invalidate(){generation++;value=undefined;expires=0;pending=null;}
 };
}

export function createStudyReadHandlers(pool,{cacheMs=5000,readTimeoutMs=10000,log=console.warn}={}) {
 async function read(text,values=[],label='study-read') {
  const start=performance.now();let client,failed;
  try {
   client=await pool.connect();const acquired=performance.now();
   const result=await client.query({text,values,query_timeout:readTimeoutMs});
   const ended=performance.now();
   const timing={pool:acquired-start,db:ended-acquired};
   if(ended-start>1000)log('Lettura studi lenta',{route:label,pool_ms:Math.round(timing.pool),db_ms:Math.round(timing.db)});
   return {rows:result.rows,timing};
  } catch(error) {
   failed=error;log('Lettura studi non riuscita',{route:label,elapsed_ms:Math.round(performance.now()-start),code:error.code||'READ_FAILED'});throw error;
  } finally {if(client)client.release(failed);}
 }
 const cache=createReadCache(async()=>{
  const result=await read(SEARCH_SQL,[],'search');
  result.rows=result.rows.map(row=>({...row,clinical_areas:row.clinical_areas||[],specific_clinical_areas:row.specific_clinical_areas||[]}));
  return result;
 },{ttlMs:cacheMs});
 const timing=(res,value,cacheState)=>{
  const {pool:wait,db}=value.timing;
  res.set('Cache-Control','private, no-cache');
  res.set('Server-Timing',cacheState==='hit'?'catalog;desc="cache"':`pool;dur=${wait.toFixed(1)}, db;dur=${db.toFixed(1)}`);
  if(cacheState)res.set('X-Study-Catalog-Cache',cacheState);
 };
 const unavailable=res=>res.status(503).json({error:'Studi temporaneamente non disponibili. Riprova tra poco.'});
 return {
  invalidate:()=>cache.invalidate(),
  async search(_req,res){
   try {const result=await cache.get();timing(res,result.value,result.cache);res.json(result.value.rows);}
   catch(_error){return unavailable(res);}
  },
  async details(req,res){
   try {const result=await read(DETAILS_SQL,[req.params.id],'details');timing(res,result);
    if(!result.rows.length)return res.status(404).send('Studio non trovato');
    res.json(result.rows[0]);
   } catch(_error){return unavailable(res);}
  },
  async filesMeta(req,res){
   try {const result=await read(FILES_META_SQL,[req.params.id],'files-meta');timing(res,result);
    if(!result.rows.length)return res.status(404).send('Studio non trovato');
    res.json(result.rows[0]);
   } catch(_error){return unavailable(res);}
  },
  async file(req,res){
   const field=req.params.field;
   let sql,values=[req.params.id],kind,index;
   if(field==='protocol_pdf'){sql='SELECT protocol_pdf AS data FROM studies WHERE id = $1';kind='protocol';}
   else if(field==='study_schema'){sql='SELECT study_schema AS data, study_schema_mime AS mime FROM studies WHERE id = $1';kind='schema';}
   else if(/^extra_\d+$/.test(field)){
    index=Number(field.slice(6));
    if(!Number.isSafeInteger(index))return res.status(400).send('Campo non valido');
    sql='SELECT extra_files->($2::int) AS extra_file FROM studies WHERE id = $1';values.push(index);kind='extra';
   } else return res.status(400).send('Campo non valido');
   try {
    const result=await read(sql,values,'file');
    if(!result.rows.length)return res.status(404).send('Studio non trovato');
    const row=result.rows[0],file=kind==='extra'?row.extra_file:row;
    if(!file?.data)return res.status(404).send('File non trovato');
    const mime=kind==='protocol'?'application/pdf':file.mime||(kind==='schema'?'application/pdf':'application/octet-stream');
    const name=kind==='protocol'?`protocollo_${req.params.id}.pdf`:kind==='schema'?`study_schema_${req.params.id}.${mime.includes('pdf')?'pdf':'png'}`:file.name||`allegato_${index}`;
    const buffer=Buffer.from(file.data.replace(/^data:[^;]+;base64,/,''),'base64');
    if(kind==='schema')res.set('Content-Disposition',`inline; filename="study_schema_${req.params.id}.${mime.includes('pdf')?'pdf':'png'}"`);
    else res.attachment(name);
    res.type(mime);res.send(buffer);
   } catch(_error){return unavailable(res);}
  }
 };
}

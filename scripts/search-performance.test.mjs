import {normalizeMapSummary} from '../lib/study-summary.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {createReadCache,createStudyReadHandlers,SEARCH_SQL,DETAILS_SQL,FILES_META_SQL} from '../lib/study-reads.js';
import '../public/js/study-eligibility.js';
import '../public/js/study-data.js';
const {createCatalogClient,matchesPatient}=globalThis.TrialsStudyData;
const base={clinical_areas:['Polmone'],specific_clinical_areas:['NSCLC'],treatment_setting:'Metastatico',min_treatment_line:1,max_treatment_line:3};
const patient={clinicalAreas:'Polmone',specificClinicalAreas:'NSCLC',treatmentSetting:'Metastatico',treatmentLine:2,furtherSpecifics:{}};
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

test('assenza di biomarcatori non esclude studi con requisiti strutturati',()=>{
 assert.equal(matchesPatient({...base,further_specifics:{EGFR:true,PDL1:{op:'>=',val:50}}},patient),true);
});
test('biomarcatori selezionati mantengono gli abbinamenti booleani e le incompatibilita istologiche',()=>{
 const study={...base,further_specifics:{EGFR:true,ADK:true}};
 assert.equal(matchesPatient(study,{...patient,furtherSpecifics:{EGFR:true,ADK:true}}),true);
 assert.equal(matchesPatient(study,{...patient,furtherSpecifics:{EGFR:false}}),false);
 assert.equal(matchesPatient(study,{...patient,furtherSpecifics:{SCC:true}}),false);
});
test('soglie numeriche e intervalli dei biomarcatori mantengono inclusi gli estremi',()=>{
 for(const [requirement,value,expected] of [[{op:'>=',val:50},49,false],[{op:'>=',val:50},50,true],[{op:'<=',val:1},2,false],[{op:'<=',val:1},1,true],[{op:'range',min:1,max:49},49,true],[{op:'range',min:1,max:49},50,false],[50,50,true],[50,49,false]]){
  assert.equal(matchesPatient({...base,further_specifics:{PDL1:requirement}},{...patient,furtherSpecifics:{PDL1:value}}),expected);
 }
});
test('specifiche JSON legacy, area, sottotipo, setting e linea conservano i filtri',()=>{
 const study={...base,further_specifics:'{"EGFR":true}'};
 assert.equal(matchesPatient(study,{...patient,furtherSpecifics:{EGFR:true}}),true);
 for(const change of [{clinicalAreas:'Mammella'},{specificClinicalAreas:'SCLC'},{treatmentSetting:'Adiuvante'},{treatmentLine:4}])assert.equal(matchesPatient(study,{...patient,...change}),false);
});
test('sottotipo assente negli studi non blocca le ricerche con sottotipo selezionato',()=>{
 assert.equal(matchesPatient({...base,specific_clinical_areas:null},patient),false);
 assert.equal(matchesPatient({...base,specific_clinical_areas:null},{...patient,specificClinicalAreas:''}),true);
});
test('precaricamento e clic simultanei condividono una sola richiesta e preservano i campi',async()=>{
 const request=deferred();let count=0,time=1;
 const catalog=[{...base,id:1,further_specifics:{EGFR:true}}];
 const client=createCatalogClient(async()=>{count++;await request.promise;return {ok:true,json:async()=>catalog};},{now:()=>time});
 const a=client.get(),b=client.get();assert.equal(count,1);request.resolve();
 assert.equal(await a,catalog);assert.equal(await b,catalog);assert.equal(await client.get(),catalog);assert.equal(count,1);
 time=60002;await client.get();assert.equal(count,2);client.invalidate();await client.get();assert.equal(count,3);
});
test('fallimento del catalogo non avvelena il caricamento successivo',async()=>{
 let count=0;const client=createCatalogClient(async()=>({ok:++count>1,json:async()=>[]}));
 await assert.rejects(client.get(),/temporaneamente/);assert.deepEqual(await client.get(),[]);assert.equal(count,2);
});
test('timeout del client termina l’attesa e consente di riprovare',async()=>{
 const client=createCatalogClient((_url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted')))),{timeoutMs:5});
 await assert.rejects(client.get(),/troppo tempo/);await assert.rejects(client.get(),/troppo tempo/);
});
test('invalidazione durante una lettura non conserva il vecchio catalogo',async()=>{
 const old=deferred();let count=0;const client=createCatalogClient(async()=>({ok:true,json:async()=>++count===1?old.promise:['new']}));
 const first=client.get();await Promise.resolve();client.invalidate();assert.deepEqual(await client.get(),['new']);old.resolve(['old']);await first;
 assert.deepEqual(await client.get(),['new']);
});
test('la cache server condivide le letture e scade dal completamento, non dall’avvio',async()=>{
 let calls=0,time=0;const request=deferred();const cache=createReadCache(async()=>{calls++;return request.promise;},{now:()=>time,ttlMs:100});
 const a=cache.get(),b=cache.get();await Promise.resolve();assert.equal(calls,1);time=500;request.resolve(['studies']);await Promise.all([a,b]);
 assert.equal((await cache.get()).cache,'hit');time=601;await cache.get();assert.equal(calls,2);
});
test('invalidazione server durante la query non ripopola la cache con dati vecchi',async()=>{
 const request=deferred();let count=0;const cache=createReadCache(()=>++count===1?request.promise:['new']);
 const first=cache.get();await Promise.resolve();cache.invalidate();assert.deepEqual((await cache.get()).value,['new']);request.resolve(['old']);await first;
 assert.deepEqual((await cache.get()).value,['new']);
});

function harness(rowsOrQuery){
 const queries=[],releases=[],messages=[];
 const pool={connect:async()=>({query:async q=>{queries.push(q);return {rows:typeof rowsOrQuery==='function'?await rowsOrQuery(q):rowsOrQuery};},release:error=>releases.push(error)})};
 const handlers=createStudyReadHandlers(pool,{log:(...args)=>messages.push(args)});
 const response=()=>({statusCode:200,headers:{},set(k,v){this.headers[k]=v;return this;},status(n){this.statusCode=n;return this;},json(v){this.body=v;return this;},send(v){this.body=v;return this;},type(v){this.mime=v;return this;},attachment(v){this.name=v;return this;}});
 return {handlers,queries,releases,messages,response};
}
test('la ricerca legge solo campi di ricerca, compresi tutti i biomarcatori',async()=>{
 const rows=[{id:1,...base,further_specifics:{EGFR:true,PDL1:{op:'>=',val:50}}}];const h=harness(rows),res=h.response();
 await h.handlers.search({},res);assert.deepEqual(res.body,rows);assert.equal(h.queries.length,1);
 assert.match(SEARCH_SQL,/further_specifics/);assert.doesNotMatch(SEARCH_SQL,/criteria|protocol_pdf|study_schema|extra_files|\*/);
 assert.equal(h.queries[0].query_timeout,10000);assert.match(res.headers['Server-Timing'],/db;dur=/);
 await h.handlers.search({},h.response());assert.equal(h.queries.length,1);
 h.handlers.invalidate();await h.handlers.search({},h.response());assert.equal(h.queries.length,2);
});
test('dettagli clinici caricano criteri e bracci senza allegati',async()=>{
 const h=harness([{id:1,criteria:[{type:'inclusion',text:'Criterio'}],arms:[]}]),res=h.response();
 await h.handlers.details({params:{id:'1'}},res);assert.equal(res.body.criteria.length,1);assert.deepEqual(h.queries[0].values,['1']);
 assert.match(DETAILS_SQL,/s\.criteria/);assert.match(DETAILS_SQL,/s\.cost_center/);assert.doesNotMatch(DETAILS_SQL,/protocol_pdf|s\.study_schema\b|extra_files|s\.\*/);
});
test('metadati allegati restituiscono nomi e MIME senza dati Base64',async()=>{
 const metadata={id:1,has_protocol_pdf:true,extra_files_meta:[{index:0,name:'file.pdf',mime:'application/pdf'}]};const h=harness([metadata]),res=h.response();
 await h.handlers.filesMeta({params:{id:'1'}},res);assert.deepEqual(res.body,metadata);
 assert.match(FILES_META_SQL,/octet_length\(protocol_pdf\)/);assert.doesNotMatch(FILES_META_SQL,/->>'data'/);
});
test('scaricare un protocollo non seleziona schemi o altri allegati e preserva i byte',async()=>{
 const bytes=Buffer.from('%PDF-1.7\ncontenuto originale\n'),h=harness([{data:'data:application/pdf;base64,'+bytes.toString('base64')}]),res=h.response();
 await h.handlers.file({params:{id:'1',field:'protocol_pdf'}},res);
 assert.deepEqual(res.body,bytes);assert.doesNotMatch(h.queries[0].text,/extra_files|study_schema/);assert.equal(res.mime,'application/pdf');
});
test('scaricare un extra seleziona soltanto il file richiesto e conserva nome e contenuto',async()=>{
 const bytes=Buffer.from('binary\u0000data'),h=harness([{extra_file:{data:bytes.toString('base64'),mime:'application/octet-stream',name:'allegato.pdf'}}]),res=h.response();
 await h.handlers.file({params:{id:'7',field:'extra_2'}},res);assert.deepEqual(h.queries[0].values,['7',2]);assert.equal(res.name,'allegato.pdf');assert.deepEqual(res.body,bytes);
});

test('gli extra usano un indice JSONB intero: il parametro non diventa una chiave testuale',async()=>{
 const bytes=Buffer.from('%PDF-1.7\n'),h=harness(q=>{
  assert.match(q.text,/extra_files->\(\$2::int\)/);
  return [{extra_file:q.values[1]===0?{name:'Sinossi.pdf',mime:'application/pdf',data:bytes.toString('base64')}:null}];
 }),res=h.response();
 await h.handlers.file({params:{id:'33',field:'extra_0'}},res);
 assert.equal(res.statusCode,200);assert.deepEqual(res.body,bytes);
 const absent=h.response();await h.handlers.file({params:{id:'33',field:'extra_5'}},absent);assert.equal(absent.statusCode,404);
});
test('file assenti, campi non validi e query fallite producono risposte gestibili',async()=>{
 const absent=harness([]),missing=absent.response();await absent.handlers.details({params:{id:'9'}},missing);assert.equal(missing.statusCode,404);
 const invalid=absent.response();await absent.handlers.file({params:{id:'9',field:'extra_2;DROP'}},invalid);assert.equal(invalid.statusCode,400);assert.equal(absent.queries.length,1);
 const broken=harness(()=>{throw Object.assign(Error('DB'),{code:'READ_TIMEOUT'});}),res=broken.response();await broken.handlers.search({},res);assert.equal(res.statusCode,503);assert.equal(broken.releases[0].code,'READ_TIMEOUT');
});
test('aggiornare il protocollo conserva gli altri allegati e restituisce soltanto metadati',async()=>{
 const source=await fs.readFile(new URL('../index.js',import.meta.url),'utf8');
 const start=source.indexOf('app.patch("/api/studies/:id/files"'),end=source.indexOf('/* GET /api/studies/:id/file/:field',start);
 const route=source.slice(start,end);let handler;const queries=[];
 const record={id:1,protocol_pdf:'old',study_schema:'schema',extra_files:[{name:'originale.pdf',mime:'application/pdf',data:'original-bytes'}]};
 const metadata=()=>({id:1,has_protocol_pdf:!!record.protocol_pdf,has_study_schema:!!record.study_schema,extra_files_meta:record.extra_files.map(({name,mime},index)=>({index,name,mime}))});
 const context=vm.createContext({normalizeMapSummary,console,FILES_META_SQL,editAuthLimiter:()=>{},requireEditAuth:()=>{},compressPdf:async data=>data,
  app:{patch:(_route,...args)=>{handler=args.at(-1);}},
  pool:{query:async(sql,values)=>{queries.push(sql);
   if(sql===FILES_META_SQL)return {rows:[metadata()]};
   if(sql.startsWith('SELECT id,'))return {rows:[{id:1,extra_files:structuredClone(record.extra_files)}]};
   if(sql.startsWith('SELECT id '))return {rows:[{id:1}]};
   if(sql.startsWith('UPDATE studies SET protocol_pdf'))record.protocol_pdf=values[0];
   else if(sql.startsWith('UPDATE studies SET extra_files'))record.extra_files=JSON.parse(values[0]);
   else throw Error('Query inattesa');
   return {rows:[]};
  }}});
 vm.runInContext(route,context);
 const res={status:()=>res,json:body=>{res.body=body;return res;}};
 await handler({params:{id:1},body:{field:'protocol_pdf',data:'new-protocol'}},res);
 assert.equal(record.protocol_pdf,'new-protocol');assert.equal(record.study_schema,'schema');assert.equal(record.extra_files[0].data,'original-bytes');
 assert.equal(queries[0],'SELECT id FROM studies WHERE id = $1');assert.equal('data' in res.body,false);
 await handler({params:{id:1},body:{field:'extra_files',data:'second-bytes',name:'second.pdf',mime:'application/pdf'}},res);
 assert.deepEqual(record.extra_files.map(f=>f.data),['original-bytes','second-bytes']);
 assert.equal(record.protocol_pdf,'new-protocol');assert.equal(res.body.extra_files_meta.length,2);
});

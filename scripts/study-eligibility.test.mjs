import {normalizeMapSummary} from '../lib/study-summary.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import '../public/js/study-eligibility.js';
import '../public/js/study-data.js';
const E=globalThis.TrialsEligibility,{matchesPatient}=globalThis.TrialsStudyData;
const group=(clinical_area,specific_clinical_areas,treatment_settings,extra={})=>({clinical_area,specific_clinical_areas,treatment_settings,...extra});
const study={id:'8',title:'Studio multicoorte',...E.normalizeProfiles({eligibility_profiles:[group('Mammella',['Luminali','TNBC'],['Adiuvante','Neo-adiuvante']),group('Polmone',['NSCLC'],['Metastatico'],{min_treatment_line:2,max_treatment_line:3})]})};
const patient=(area,specific,setting,line=null)=>({clinicalAreas:area,specificClinicalAreas:specific,treatmentSetting:setting,treatmentLine:line,furtherSpecifics:{}});
test('cerca uno studio nei due sottotipi e nei due setting realmente ammessi',()=>{
 for(const specific of ['Luminali','TNBC'])for(const setting of ['Adiuvante','Neo-adiuvante'])assert.equal(matchesPatient(study,patient('Mammella',specific,setting)),true);
});
test('le coorti non producono combinazioni false fra aree, sottotipi e setting',()=>{
 for(const args of [['Mammella','Luminali','Metastatico'],['Polmone','NSCLC','Adiuvante'],['Polmone','TNBC','Metastatico'],['Mammella','HER2 positive','Adiuvante'],['Polmone','SCLC','Metastatico']])assert.equal(matchesPatient(study,patient(...args)),false,args.join('/'));
});
test('linee di trattamento specifiche della coorte conservano gli estremi',()=>{
 for(const [line,expected] of [[1,false],[2,true],[3,true],[4,false],[null,true]])assert.equal(matchesPatient(study,patient('Polmone','NSCLC','Metastatico',line)),expected);
});
test('una linea esplicitamente non limitata nella coorte non eredita il limite globale',()=>{
 const unlimited={...study,min_treatment_line:3,max_treatment_line:4,eligibility_profiles:[group('Polmone',['NSCLC'],['Metastatico'],{min_treatment_line:null,max_treatment_line:null})]};
 assert.equal(matchesPatient(unlimited,patient('Polmone','NSCLC','Metastatico',1)),true);
 assert.equal(matchesPatient(unlimited,patient('Polmone','NSCLC','Metastatico',5)),true);
});
test('un gruppo esplicito senza restrizione sul sottotipo ammette tutti quelli dell’area',()=>{
 const broad={eligibility_profiles:[group('Mammella',[],['Metastatico','Adiuvante','Neo-adiuvante'])]};
 for(const specific of ['Luminali','TNBC','HER2 positive',''])assert.equal(matchesPatient(broad,patient('Mammella',specific,'Adiuvante')),true);
 assert.equal(matchesPatient(broad,patient('Polmone','NSCLC','Adiuvante')),false);
});
test('setting non specificati non diventano automaticamente tutti i setting',()=>{
 const unknown={eligibility_profiles:[group('Mammella',[],[])]};
 for(const setting of E.SETTINGS)assert.equal(matchesPatient(unknown,patient('Mammella','',setting)),false);
});
test('biomarcatori selezionati restano operativi per studi con più gruppi',()=>{
 const marked={...study,further_specifics:{BRCA:true}};
 assert.equal(matchesPatient(marked,{...patient('Mammella','Luminali','Adiuvante'),furtherSpecifics:{BRCA:true}}),true);
 assert.equal(matchesPatient(marked,{...patient('Mammella','Luminali','Adiuvante'),furtherSpecifics:{BRCA:false}}),false);
});
test('la mappa estende una card sui setting contigui realmente ammessi',()=>{
 const layout=E.mapSegments([study],E.SETTINGS,'Mammella','Luminali');
 assert.equal(layout.segments.length,1);assert.deepEqual([layout.segments[0].start,layout.segments[0].end],[2,4]);
 const lung=E.mapSegments([study],E.SETTINGS,'Polmone','NSCLC');assert.deepEqual([lung.segments[0].start,lung.segments[0].end],[0,1]);
});
test('la mappa non attraversa un setting escluso e non sovrappone le card',()=>{
 const separated={...study,id:'9',eligibility_profiles:[group('Mammella',['Luminali'],['Metastatico','Neo-adiuvante'])]};
 const {segments}=E.mapSegments([separated,study],E.SETTINGS,'Mammella','Luminali');assert.equal(segments.filter(s=>s.study.id==='9').length,2);
 for(let i=0;i<segments.length;i++)for(let j=i+1;j<segments.length;j++)if(segments[i].lane===segments[j].lane)assert.ok(segments[i].end<=segments[j].start||segments[j].end<=segments[i].start);
 for(const s of segments)for(const setting of E.SETTINGS.slice(s.start,s.end))assert.equal(matchesPatient(s.study,patient('Mammella','Luminali',setting)),true);
});
test('filtrare la mappa su un setting mantiene soltanto le coorti corrispondenti',()=>{
 assert.equal(E.mapSegments([study],['Metastatico'],'Mammella','Luminali').segments.length,0);
 assert.equal(E.mapSegments([study],['Adiuvante'],'Mammella','Luminali').segments.length,1);
});
test('il server deriva i riepiloghi dalle coorti e conserva le altre proprietà',()=>{
 const input={eligibility_profiles:study.eligibility_profiles,treatment_setting:'Neo-adiuvante',title:'Titolo',internal_notes:'Nota'};
 const output=E.normalizeProfiles(input);assert.deepEqual(output.clinical_areas,['Mammella','Polmone']);assert.deepEqual(output.specific_clinical_areas,['Luminali','TNBC','NSCLC']);assert.equal(output.treatment_setting,'Neo-adiuvante');assert.equal('title' in output,false);assert.equal('internal_notes' in output,false);
 assert.deepEqual(E.normalizeProfiles({internal_notes:'Cambiata'},study),{});
 assert.throws(()=>E.normalizeProfiles({clinical_areas:['Polmone']},study),/gruppi/);
});
test('validazione dei gruppi rifiuta input non strutturati, setting ignoti e linee invertite',()=>{
 for(const eligibility_profiles of [{},[],[group('Inventata',[],[])],[group('Mammella',[],['Inventato'])],[group('Mammella',null,[])],[group('Mammella',[],['Metastatico'],{min_treatment_line:3,max_treatment_line:2})]])assert.throws(()=>E.normalizeProfiles({eligibility_profiles}));
});
test('PATCH salva i gruppi in JSON e non include file, criteri o bracci nella modifica',async()=>{
 const source=await fs.readFile(new URL('../index.js',import.meta.url),'utf8');const start=source.indexOf('app.patch("/api/studies/:id",'),end=source.indexOf('// PUT:',start);
 let handler;const queries=[];const context=vm.createContext({normalizeMapSummary,console,normalizeProfiles:E.normalizeProfiles,normalizeWeekSettings:()=>({settings:{}}),toStrOrNull:v=>v??null,ALLOWED_STUDY_STATUSES:[],editAuthLimiter(){},requireEditAuth(){},app:{patch:(_route,...args)=>handler=args.at(-1)},pool:{query:async(sql,values)=>{queries.push({sql,values});return {rows:[study]};}}});
 vm.runInContext(source.slice(start,end),context);
 const res={status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
 await handler({params:{id:'8'},body:{eligibility_profiles:study.eligibility_profiles}},res);assert.equal(res.code,200);
 const update=queries.find(q=>q.sql.startsWith('UPDATE'));assert.ok(update);assert.match(update.sql,/eligibility_profiles/);assert.doesNotMatch(update.sql,/protocol_pdf|criteria|study_arms|internal_notes/);assert.equal(update.values.some(v=>typeof v==='string'&&v.startsWith('[{')),true);
});
for(const method of ['post','put'])test(method.toUpperCase()+' conserva i gruppi e serializza gli array JSON senza toccare allegati o bracci non inviati',async()=>{
 const source=await fs.readFile(new URL('../index.js',import.meta.url),'utf8');const route=method==='post'?'app.post("/api/studies",':'app.put("/api/studies/:id",';
 const start=source.indexOf(route),end=source.indexOf(method==='post'?'app.delete("/api/studies/:id",':'/* -------------------- API TIMELINE',start);
 const queries=[];let handler;const client={release(){},query:async(sql,values)=>{queries.push({sql,values});return {rows:sql.startsWith('SELECT id FROM studies WHERE LOWER')?[]:[study]};}};
 const context=vm.createContext({normalizeMapSummary,console,normalizeProfiles:E.normalizeProfiles,normalizeWeekSettings:()=>({settings:{}}),toStrOrNull:v=>String(v??'').trim()||null,ALLOWED_CLINICAL_AREAS:E.AREAS,ALLOWED_TREATMENT_SETTINGS:E.SETTINGS,ALLOWED_STUDY_TYPES:[],editAuthLimiter(){},requireEditAuth(){},app:{[method]:(_route,...args)=>handler=args.at(-1)},pool:{connect:async()=>client}});
 vm.runInContext(source.slice(start,end),context);
 const res={code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;},send(body){this.body=body;return this;}};
 await handler({params:{id:'8'},body:{title:study.title,eligibility_profiles:study.eligibility_profiles}},res);assert.equal(res.code,200,JSON.stringify(res.body));
 const write=queries.find(q=>q.sql.startsWith(method==='post'?'INSERT INTO studies':'UPDATE studies SET'));assert.ok(write);assert.match(write.sql,/eligibility_profiles/);assert.equal(write.values.some(v=>typeof v==='string'&&v.includes('"clinical_area":"Polmone"')),true);
 assert.equal(queries.some(q=>/DELETE FROM study_arms/.test(q.sql)),false);
 if(method==='put')assert.doesNotMatch(write.sql,/protocol_pdf|extra_files|study_schema|criteria|internal_notes/);
});

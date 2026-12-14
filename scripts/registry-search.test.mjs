import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/js/registry-search.js';
const R=globalThis.TrialsRegistry;
const patient={clinicalAreas:'Mammella',specificClinicalAreas:'TNBC',treatmentSetting:'Metastatico',furtherSpecifics:{'BRCA1/2mut':true}};
const maps={TNBC:/triple.negative/i,'BRCA1/2mut':/BRCA[12]?/i};
const settings={Metastatico:/metastatic/i};
const study=(id,extra={})=>({protocolSection:{identificationModule:{nctId:id,briefTitle:'Breast cancer'},...extra}});
test('quattro selezioni locali, inclusi entrambi i tipi di intervento e tipo ignoto solo in tutti',()=>{
 const records=['Interventistico con farmaco','Interventistico senza farmaco','Osservazionale',null].map(study_type=>({study_type}));
 for(const [choice,expected] of [['all',[true,true,true,true]],['interventional',[true,true,false,false]],['drug',[true,false,false,false]],['observational',[false,false,true,false]]])assert.deepEqual(records.map(s=>R.matchesType(s,choice)),expected);
});
test('stato sede assente non eredita recruiting generale; paese esatto',()=>{
 assert.equal(R.facilityStatus({}).isRecruiting,false);
 assert.equal(R.facilityStatus({status:'RECRUITING'}).isRecruiting,true);
 assert.equal(R.facilityStatus({status:'NOT_YET_RECRUITING'}).isPending,true);
 assert.equal(R.isItalian({country:'Italy'}),true);assert.equal(R.isItalian({country:'Italian Hospital'}),false);
 const result=R.analyze(study('NCT00000001',{statusModule:{overallStatus:'RECRUITING'},contactsLocationsModule:{locations:[{country:'Italy'}]}}),patient,{},maps,settings);
 assert.equal(result.unknownItalyCount,1);assert.equal(result.hasActiveItalySite,false);
});
test('biomarcatori nelle esclusioni e assenza di setting non sono idoneità confermata',()=>{
 const result=R.analyze(study('NCT00000001',{eligibilityModule:{eligibilityCriteria:'Inclusion Criteria: Breast cancer\nExclusion Criteria: BRCA mutation'}}),patient,{further:{'BRCA1/2mut':true}},maps,settings);
 assert.equal(result.isCompleteMatch,false);assert.equal(result.hasTextSupport,false);
 assert.deepEqual(result.evidence.find(e=>e.label==='BRCA1/2mut').locations,['criteri di esclusione']);
 assert.ok(result.unconfirmed.includes('Setting: Metastatico'));
});
test('ricerca ampia non perde coorti per AND di sottotipo, setting e mutazione; mantiene filtri strutturati',()=>{
 const p=R.buildParams(patient,'Italy','RECRUITING','INTERVENTIONAL',{}, {Mammella:'"breast cancer"'});
 assert.match(p.get('query.cond'),/breast cancer/);assert.match(p.get('query.cond'),/solid tumor/);
 assert.equal(p.has('query.term'),false);assert.equal(p.get('query.locn'),'Italy');assert.equal(p.get('pageSize'),'100');
 assert.equal(p.get('filter.advanced'),'AREA[StudyType]INTERVENTIONAL');
 assert.equal(R.buildParams(patient,'all','all','OBSERVATIONAL',{},{}).get('filter.advanced'),'AREA[StudyType]OBSERVATIONAL');
});

test('intestazioni Markdown o senza due punti mantengono separate le esclusioni',()=>{
 for(const heading of ['**Exclusion Criteria:**','Exclusion Criteria','* Key Exclusion Criteria:','Criteri di esclusione:']){
  const result=R.analyze(study('NCT00000001',{eligibilityModule:{eligibilityCriteria:'Inclusion Criteria:\nBreast cancer\n'+heading+'\nBRCA mutation'}}),patient,{further:{'BRCA1/2mut':true}},maps,settings);
  assert.deepEqual(result.evidence.find(e=>e.label==='BRCA1/2mut').locations,['criteri di esclusione'],heading);
  assert.equal(result.hasTextSupport,false);
 }
});

test('soglia biomarcatore leggibile senza dichiarare verificato il confronto numerico',()=>{
 const result=R.analyze(study('NCT00000001',{eligibilityModule:{eligibilityCriteria:'Inclusion Criteria:\nPD-L1 positive'}}),{furtherSpecifics:{'PD-L1':{operator:'>=',value:1}}},{further:{'PD-L1':true}},{},{});
 assert.equal(result.evidence[0].label,'PD-L1: >=1');assert.equal(result.isCompleteMatch,false);
 const legacy=R.analyze(study('NCT00000001'),{furtherSpecifics:{PDL1:{op:'range',min:1,max:10},EGFR:false}},{further:{PDL1:true,EGFR:true}},{},{});
 assert.deepEqual(legacy.evidence.map(e=>e.label),['PDL1: ≥1 e ≤10','EGFR: no']);
 const threshold=R.analyze(study('NCT00000001'),{furtherSpecifics:{PDL1:{op:'>=',val:50}}},{further:{PDL1:true}},{},{});
 assert.equal(threshold.evidence[0].label,'PDL1: >=50');
});

test('uno studio polmone o basket senza coorte mammella non va in evidenza per sola metastasi',()=>{
 const base={contactsLocationsModule:{locations:[{country:'Italy',status:'RECRUITING'}]},eligibilityModule:{eligibilityCriteria:'Inclusion Criteria:\nMetastatic solid tumors'}};
 const lung=study('NCT00000001',{...base,identificationModule:{nctId:'NCT00000001',briefTitle:'RAS-mutated NSCLC'},conditionsModule:{conditions:['Non Small Cell Lung Cancer','Solid Tumor']}});
 const result=R.analyze(lung,patient,{},maps,settings);
 assert.equal(result.hasAreaSupport,false);assert.equal(result.hasTextSupport,false);assert.equal(R.groupKey(result,'Italy','RECRUITING'),'areaUnknown');
 const basket=structuredClone(lung);basket.protocolSection.identificationModule.briefTitle='Advanced Solid Tumors';
 assert.equal(R.groupKey(R.analyze(basket,patient,{},maps,settings),'Italy','RECRUITING'),'areaUnknown');
 basket.protocolSection.eligibilityModule.eligibilityCriteria='Inclusion Criteria:\nCohort B: metastatic triple-negative breast cancer';
 assert.equal(R.analyze(basket,patient,{},maps,settings).hasAreaSupport,true);
 assert.equal(R.groupKey(R.analyze(basket,patient,{},maps,settings),'Italy','RECRUITING'),'italyActiveComplete');
});

test('area citata soltanto nella descrizione o tra le esclusioni resta da verificare',()=>{
 const record=study('NCT00000001',{identificationModule:{nctId:'NCT00000001',briefTitle:'Solid Tumors'},descriptionModule:{briefSummary:'Other trials in breast cancer'},eligibilityModule:{eligibilityCriteria:'Inclusion Criteria:\nLung cancer\nExclusion Criteria:\nBreast cancer'}});
 const a=R.analyze(record,patient,{},maps,settings);assert.equal(a.hasAreaSupport,false);assert.equal(a.hasTextSupport,false);
 assert.deepEqual(a.evidence.find(e=>e.label==='Area: Mammella').locations,['criteri di esclusione','titolo o descrizione']);
 assert.equal(R.groupKey({...a,hasItalySite:false},'Italy','RECRUITING'),null);
 assert.equal(R.groupKey({...a,hasItalySite:true,hasActiveItalySite:false,hasPendingItalySite:false,unknownItalyCount:0},'Italy','RECRUITING'),null);
});
test('paginazione accumula risultati unici, conserva totale e token con medesimi filtri',async()=>{
 const urls=[],responses=[{studies:[study('NCT00000001')],nextPageToken:'next',totalCount:2},{studies:[study('NCT00000001'),study('NCT00000002')],totalCount:2}];
 const client=R.createSearchClient(async url=>{urls.push(url);return {ok:true,json:async()=>responses.shift()};});
 const p=new URLSearchParams({pageSize:'100'});await client.search(p);
 const data=await client.search(p,{more:true});assert.equal(data.studies.length,2);assert.equal(data.nextPageToken,null);assert.match(urls[1],/pageToken=next/);
 assert.equal(data.totalCount,2);
 await assert.rejects(client.search(new URLSearchParams({pageSize:'10'}),{more:true}),/filtri/);
});
test('risposta precedente lenta non sovrascrive i nuovi filtri',async()=>{
 let firstResolve;const client=R.createSearchClient(async url=>url.includes('old')?new Promise(r=>firstResolve=r):{ok:true,json:async()=>({studies:[study('NCT00000002')]})});
 const old=client.search(new URLSearchParams({q:'old'}));
 const current=await client.search(new URLSearchParams({q:'new'}));
 firstResolve({ok:true,json:async()=>({studies:[study('NCT00000001')]})});
 assert.equal(await old,null);assert.equal(current.studies[0].protocolSection.identificationModule.nctId,'NCT00000002');
});
test('nuovo paziente invalida richieste e pagine precedenti',async()=>{
 const client=R.createSearchClient(async()=>({ok:true,json:async()=>({studies:[study('NCT00000001')],nextPageToken:'next'})}));
 const p=new URLSearchParams({q:'one'});await client.search(p);client.reset();await assert.rejects(client.search(p,{more:true}),/Ripeti/);
});

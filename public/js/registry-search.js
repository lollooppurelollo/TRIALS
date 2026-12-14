(function(root){
 'use strict';
 function matchesType(study,value='all'){
  if(value==='all')return true;
  const type=study.study_type;
  if(value==='interventional')return ['Interventistico con farmaco','Interventistico senza farmaco'].includes(type);
  if(value==='drug')return type==='Interventistico con farmaco';
  if(value==='observational')return type==='Osservazionale';
  return false;
 }
 function isItalian(loc){return ['italy','italia'].includes(String(loc?.country||'').trim().toLowerCase());}
 function facilityStatus(loc){
  // Lo stato generale non documenta l'apertura della singola sede.
  const code=String(loc?.status||'UNKNOWN').trim().toUpperCase();
  const labels={RECRUITING:'arruolante',NOT_YET_RECRUITING:'non ancora arruolante',ACTIVE_NOT_RECRUITING:'arruolamento terminato',COMPLETED:'completato',WITHDRAWN:'ritirato',TERMINATED:'interrotto',SUSPENDED:'sospeso',ENROLLING_BY_INVITATION:'solo su invito',UNKNOWN:'stato della sede non indicato'};
  const isRecruiting=code==='RECRUITING',isPending=code==='NOT_YET_RECRUITING',isClosed=['ACTIVE_NOT_RECRUITING','COMPLETED','WITHDRAWN','TERMINATED','SUSPENDED'].includes(code);
  return {code,label:labels[code]||'stato della sede non indicato',isRecruiting,isPending,isClosed,badge:isRecruiting?'🟢':isPending?'🟡':isClosed?'🔴':'⚪',bgClass:isRecruiting?'bg-emerald-50 text-emerald-900 border-emerald-300':isPending?'bg-amber-50 text-amber-900 border-amber-300':isClosed?'bg-rose-50 text-rose-900 border-rose-300':'bg-slate-100 text-slate-700 border-slate-300'};
 }
 function buildParams(patient,country,status,type,enabled,areaMap){
  const params=new URLSearchParams({format:'json',pageSize:'100',countTotal:'true'});
  if(enabled.area!==false&&patient.clinicalAreas){
   const area=areaMap[patient.clinicalAreas];
   if(area)params.set('query.cond',`(${area}) OR "solid tumor" OR "solid neoplasm"`);
  }
  if(!params.has('query.cond'))params.set('query.cond','cancer');
  // Sottotipo, setting e biomarcatori servono a leggere e ordinare i candidati.
  // Un AND di parole libere eliminerebbe studi multicoorte o con criteri generali.
  if(country&&country!=='all')params.set('query.locn',country);
  if(status&&status!=='all')params.set('filter.overallStatus',status);
  if(type==='INTERVENTIONAL')params.set('filter.advanced','AREA[StudyType]INTERVENTIONAL');
  if(type==='OBSERVATIONAL')params.set('filter.advanced','AREA[StudyType]OBSERVATIONAL');
  return params;
 }
 function sections(text=''){
  const heading=/^[ \t]*(?:[-*#]+[ \t]*)?(?:(?:key[ \t]+)?exclusion[ \t]+criteria|criteri[ \t]+di[ \t]+esclusione)[ \t:*#]*(?:\r?$)/im;
  const match=heading.exec(text);
  if(match)return {inclusion:text.slice(0,match.index),exclusion:text.slice(match.index+match[0].length)};
  // Alcuni record mettono tutte le sezioni sulla stessa riga.
  const inline=/\b((?:key\s+)?exclusion criteria|criteri di esclusione)[ \t*]*:/i.exec(text);
  return inline?{inclusion:text.slice(0,inline.index),exclusion:text.slice(inline.index+inline[0].length)}:{inclusion:text,exclusion:''};
 }
 function markerLabel(key,value){
  if(value===false)return `${key}: no`;
  if(typeof value==='number')return `${key}: ${value}`;
  if(value&&typeof value==='object'){
   if(value.op==='range')return `${key}: ${[value.min!==undefined?'≥'+value.min:'',value.max!==undefined?'≤'+value.max:''].filter(Boolean).join(' e ')}`;
   const number=value.value??value.val??value.threshold??value.score;
   const op=value.operator??value.op??value.comparator??'';
   return number!==undefined?`${key}: ${op}${number}`:key;
  }
  return key;
 }
 function escapedRx(value){return new RegExp(String(value).replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i');}
 const areaTerms={
  Mammella:/\b(breast|mammary|mammella|mammari[oa])\b/i,
  Polmone:/\b(lung|pulmonary|NSCLC|SCLC|mesothelioma|pleural|polmone)\b/i,
  'Gastro-Intestinale':/gastrointestinal|gastro.?esoph|oesophag|esophag|gastric|stomach|colorectal|colon|rectal|pancrea|biliary|bile duct|cholangiocarcinoma|hepatocellular|liver cancer/i,
  Ginecologico:/ovarian|ovary|fallopian|endometrial|endometrium|uterine|cervical cancer|cervix|vulvar|vaginal|gynecolog/i,
  'Prostata e Vie Urinarie':/prostat|urothelial|bladder|renal.cell|kidney.cancer|urinary/i,
  'Melanoma e Cute':/melanoma|cutaneous|skin.cancer|skin.carcinoma/i,
  'Testa-Collo':/head.and.neck|oral.cavity|oropharyn|nasopharyn|hypopharyn|laryngeal|salivary/i
 };
 function analyze(study,patient,enabled,regexMap,settingMap){
  const p=study.protocolSection||{},id=p.identificationModule||{},desc=p.descriptionModule||{};
  const locs=(p.contactsLocationsModule?.locations||[]).filter(isItalian);
  const itStatusList=locs.map(loc=>({loc,statusInfo:facilityStatus(loc)}));
  const count=fn=>itStatusList.filter(x=>fn(x.statusInfo)).length;
  const eligibility=sections(p.eligibilityModule?.eligibilityCriteria||'');
  const population=[id.briefTitle,id.officialTitle,...(p.conditionsModule?.conditions||[])].filter(Boolean).join(' ');
  const summary=[population,desc.briefSummary,desc.detailedDescription].filter(Boolean).join(' ');
  const requested=[];
  const areaRx=enabled.area!==false?areaTerms[patient.clinicalAreas]:null;
  const hasAreaSupport=!areaRx||areaRx.test(population)||areaRx.test(eligibility.inclusion);
  if(areaRx)requested.push({label:'Area: '+patient.clinicalAreas,rx:areaRx});
  if(enabled.setting!==false&&patient.treatmentSetting)requested.push({label:'Setting: '+patient.treatmentSetting,rx:settingMap[patient.treatmentSetting]||escapedRx(patient.treatmentSetting)});
  if(enabled.specific!==false&&patient.specificClinicalAreas)requested.push({label:patient.specificClinicalAreas,rx:regexMap[patient.specificClinicalAreas]||escapedRx(patient.specificClinicalAreas)});
  if(enabled.line===true&&patient.treatmentLine!=null)requested.push({label:patient.treatmentLine+'ª linea',rx:regexMap[patient.treatmentLine]||escapedRx(patient.treatmentLine+' line')});
  for(const [key,active] of Object.entries(enabled.further||{})){
   const value=patient.furtherSpecifics?.[key];
   if(active===true&&value!==undefined&&value!==null&&value!=='')requested.push({label:markerLabel(key,value),rx:regexMap[key]||escapedRx(key)});
  }
  const evidence=requested.map(({label,rx})=>{
   const locations=[];
   if(rx.test(eligibility.inclusion))locations.push('criteri di inclusione');
   if(rx.test(eligibility.exclusion))locations.push('criteri di esclusione');
   if(rx.test(summary))locations.push('titolo o descrizione');
   return {label,locations};
  });
  const confirmed=evidence.filter(e=>e.locations.length).map(e=>e.label);
  const unconfirmed=evidence.filter(e=>!e.locations.length).map(e=>e.label);
  const activeItalyCount=count(s=>s.isRecruiting),pendingItalyCount=count(s=>s.isPending),closedItalyCount=count(s=>s.isClosed),unknownItalyCount=count(s=>!s.isRecruiting&&!s.isPending&&!s.isClosed);
  return {hasItalySite:locs.length>0,hasActiveItalySite:activeItalyCount>0,hasPendingItalySite:pendingItalyCount>0,activeItalyCount,pendingItalyCount,closedItalyCount,unknownItalyCount,totalItalyCount:locs.length,itStatusList,confirmed,unconfirmed,evidence,isCompleteMatch:false,hasAreaSupport,hasTextSupport:hasAreaSupport&&requested.length>0&&unconfirmed.length===0&&evidence.every(e=>!e.locations.includes('criteri di esclusione'))};
 }
 function groupKey(a,country,status){
  if(country==='Italy'&&!a.hasItalySite)return null;
  if(a.hasItalySite&&status==='RECRUITING'&&!a.hasActiveItalySite&&!a.hasPendingItalySite&&!a.unknownItalyCount)return null;
  if(!a.hasAreaSupport)return 'areaUnknown';
  if(a.hasItalySite){
   if(a.hasActiveItalySite)return a.hasTextSupport?'italyActiveComplete':'italyActivePartial';
   if(a.hasPendingItalySite)return 'italyPending';
   if(a.unknownItalyCount)return 'italyUnknown';
   return 'italyClosed';
  }
  return a.hasTextSupport?'intlComplete':'intlPartial';
 }
 function createSearchClient(fetcher,{timeoutMs=30000}={}){
  let generation=0,controller=null,state=null;
  function reset(){generation++;controller?.abort();controller=null;state=null;}
  async function search(params,{more=false,onProgress=()=>{}}={}){
   const key=params.toString();
   if(!more)reset();
   if(more&&(!state||state.key!==key))throw Error('Ripeti la ricerca con i filtri attuali.');
   if(more&&state.loading)return null;
   if(more&&!state.nextPageToken)return state;
   state??={key,studies:[],nextPageToken:null,totalCount:null,loading:false};
   const current=state,version=generation;
   current.loading=true;controller=new AbortController();const requestController=controller;
   const timer=setTimeout(()=>requestController.abort(),timeoutMs);
   try{
    const request=new URLSearchParams(params);
    if(more)request.set('pageToken',current.nextPageToken);
    const response=await fetcher('https://clinicaltrials.gov/api/v2/studies?'+request,{signal:requestController.signal});
    if(!response.ok)throw Error('ClinicalTrials.gov non disponibile (HTTP '+response.status+'). Riprova.');
    const data=await response.json();
    if(version!==generation)return null;
    const merged=new Map(current.studies.map(s=>[s.protocolSection?.identificationModule?.nctId,s]));
    for(const s of data.studies||[]){const id=s.protocolSection?.identificationModule?.nctId;if(id)merged.set(id,s);}
    current.studies=[...merged.values()];current.nextPageToken=data.nextPageToken||null;
    current.totalCount=data.totalCount??current.totalCount;onProgress(current);return current;
   }catch(error){if(version!==generation)return null;if(requestController.signal.aborted)throw Error('ClinicalTrials.gov sta impiegando troppo tempo. Riprova.');throw error;}
   finally{clearTimeout(timer);current.loading=false;if(controller===requestController)controller=null;}
  }
  return {search,reset};
 }
 root.TrialsRegistry=Object.freeze({matchesType,isItalian,facilityStatus,buildParams,sections,analyze,groupKey,createSearchClient});
})(globalThis);

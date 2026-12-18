(function(root) {
 'use strict';
 const SETTINGS=Object.freeze(['Metastatico','Localmente Avanzato','Adiuvante','Neo-adiuvante']);
 const AREAS=Object.freeze(['Mammella','Polmone','Gastro-Intestinale','Ginecologico','Prostata e Vie Urinarie','Melanoma e Cute','Testa-Collo','Fase 1','Altro']);
 const unique=values=>[...new Set(values)];
 const has=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
 function settingsForAreas(areaOrAreas) {
  const areas=(Array.isArray(areaOrAreas)?areaOrAreas:[areaOrAreas]).filter(Boolean);
  return SETTINGS.filter(setting=>setting!=='Localmente Avanzato'||!areas.length||areas.some(area=>area!=='Mammella'));
 }
 function profiles(study) {
  if(Array.isArray(study.eligibility_profiles))return study.eligibility_profiles;
  return (study.clinical_areas||[]).map(clinical_area=>({clinical_area,specific_clinical_areas:study.specific_clinical_areas||[],treatment_settings:study.treatment_setting?[study.treatment_setting]:[]}));
 }
 function scopedProfiles(study,area='',specific='') {
  if(!Array.isArray(study.eligibility_profiles)&&specific&&!(study.specific_clinical_areas||[]).includes(specific))return [];
  return profiles(study).filter(p=>(!area||p.clinical_area===area)&&(!specific||!p.specific_clinical_areas?.length||p.specific_clinical_areas.includes(specific)));
 }
 function settings(study,area='',specific='') {
  const values=scopedProfiles(study,area,specific).flatMap(p=>(p.treatment_settings||[]).filter(s=>settingsForAreas(p.clinical_area).includes(s)));
  return SETTINGS.filter(s=>values.includes(s));
 }
 function treatmentLineBounds(study,profile) {
  return {
   min: has(profile,'min_treatment_line') ? profile.min_treatment_line : study.min_treatment_line,
   max: has(profile,'max_treatment_line') ? profile.max_treatment_line : study.max_treatment_line
  };
 }
 function matchesScope(study,{area='',specific='',setting='',line=null}={}) {
  return scopedProfiles(study,area,specific).some(profile=>{
   if(setting&&(!settingsForAreas(profile.clinical_area).includes(setting)||!(profile.treatment_settings||[]).includes(setting)))return false;
   if(setting!=='Metastatico'||line==null)return true;
   const {min,max}=treatmentLineBounds(study,profile);
   return line>=(min??0)&&line<=(max??Infinity);
  });
 }
 function normalizeProfiles(input,existing={}) {
  if(!has(input,'eligibility_profiles')) {
   // Un vecchio client non deve cancellare o rendere incoerenti le coorti già salvate.
   if(Array.isArray(existing.eligibility_profiles))for(const key of ['clinical_areas','specific_clinical_areas','treatment_setting','min_treatment_line','max_treatment_line']) {
    if(has(input,key)&&JSON.stringify(input[key]??null)!==JSON.stringify(existing[key]??null))throw Error('Aggiorna i gruppi di eleggibilità per modificare aree, sottotipi o setting.');
   }
   return {};
  }
  const raw=input.eligibility_profiles;
  if(raw===null)return {eligibility_profiles:null};
  if(!Array.isArray(raw)||!raw.length)throw Error('Indica almeno un gruppo di eleggibilità.');
  const clean=raw.map(p=>{
   if(!p||typeof p!=='object'||!AREAS.includes(p.clinical_area))throw Error('Area clinica del gruppo non valida.');
   if(!Array.isArray(p.specific_clinical_areas)||p.specific_clinical_areas.some(s=>typeof s!=='string'||!s.trim()))throw Error('Sottotipi del gruppo non validi.');
   if(!Array.isArray(p.treatment_settings)||p.treatment_settings.some(s=>!SETTINGS.includes(s)))throw Error('Setting del gruppo non validi.');
   const result={clinical_area:p.clinical_area,specific_clinical_areas:unique(p.specific_clinical_areas.map(s=>s.trim())),treatment_settings:settingsForAreas(p.clinical_area).filter(s=>p.treatment_settings.includes(s))};
   if(p.label)result.label=String(p.label).trim();
   for(const key of ['biomarker_summary','line_summary'])if(typeof p[key]==='string'&&p[key].trim())result[key]=p[key].trim();
   if(Array.isArray(p.biomarker_tags))result.biomarker_tags=unique(p.biomarker_tags.filter(tag=>typeof tag==='string').map(tag=>tag.trim()).filter(Boolean));
   for(const key of ['min_treatment_line','max_treatment_line'])if(has(p,key)){
    if(p[key]!==null&&(!Number.isInteger(p[key])||p[key]<0))throw Error('Linea di trattamento del gruppo non valida.');
    result[key]=p[key];
   }
   if(result.min_treatment_line!=null&&result.max_treatment_line!=null&&result.min_treatment_line>result.max_treatment_line)throw Error('Intervallo delle linee del gruppo non valido.');
   return result;
  });
  const allSettings=SETTINGS.filter(s=>clean.some(p=>p.treatment_settings.includes(s)));
  const primary=input.treatment_setting??existing.treatment_setting;
  return {eligibility_profiles:clean,clinical_areas:unique(clean.map(p=>p.clinical_area)),specific_clinical_areas:unique(clean.flatMap(p=>p.specific_clinical_areas)),treatment_setting:allSettings.includes(primary)?primary:(allSettings[0]||null)};
 }
 // Una card attraversa soltanto colonne adiacenti ammesse. I vuoti non diventano eleggibilità.
 function mapSegments(studies,visibleSettings,area,specific) {
  const lanes=[],segments=[];
  for(const study of studies){
   const runs=[];
   visibleSettings.forEach((setting,index)=>{
    if(!matchesScope(study,{area,specific,setting}))return;
    const last=runs.at(-1);
    if(last&&last.end===index)last.end=index+1;else runs.push({start:index,end:index+1});
   });
   for(const run of runs){
    let lane=lanes.findIndex(used=>used.every(other=>run.end<=other.start||run.start>=other.end));
    if(lane<0){lane=lanes.length;lanes.push([]);}
    lanes[lane].push(run);segments.push({study,...run,lane});
   }
  }
  return {segments,lanes:Math.max(1,lanes.length)};
 }
 root.TrialsEligibility=Object.freeze({SETTINGS,AREAS,settingsForAreas,profiles,settings,scopedProfiles,treatmentLineBounds,matchesScope,normalizeProfiles,mapSegments});
})(globalThis);

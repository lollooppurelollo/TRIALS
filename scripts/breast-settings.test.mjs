import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/js/study-eligibility.js';
const E=globalThis.TrialsEligibility;
const group=area=>({clinical_area:area,specific_clinical_areas:[],treatment_settings:[...E.SETTINGS]});
test('Mammella espone tre setting, le altre aree e le selezioni miste mantengono il localmente avanzato',()=>{
 assert.deepEqual(E.settingsForAreas('Mammella'),['Metastatico','Adiuvante','Neo-adiuvante']);
 for(const areas of ['Polmone',['Mammella','Polmone'],[],null])assert.deepEqual(E.settingsForAreas(areas),E.SETTINGS);
});
test('le coorti multiple escludono il localmente avanzato soltanto dal gruppo Mammella',()=>{
 const study={eligibility_profiles:[group('Mammella'),group('Polmone')]};
 const result=E.normalizeProfiles(study);
 assert.deepEqual(result.eligibility_profiles[0].treatment_settings,['Metastatico','Adiuvante','Neo-adiuvante']);
 assert.deepEqual(result.eligibility_profiles[1].treatment_settings,E.SETTINGS);
 assert.equal(E.matchesScope(study,{area:'Mammella',setting:'Localmente Avanzato'}),false);
 assert.equal(E.matchesScope(study,{area:'Polmone',setting:'Localmente Avanzato'}),true);
});
test('ricerca e mappa non mostrano vecchi record Mammella come localmente avanzati',()=>{
 const legacy={clinical_areas:['Mammella'],specific_clinical_areas:['TNBC'],treatment_setting:'Localmente Avanzato'};
 assert.deepEqual(E.settings(legacy,'Mammella'),[]);
 assert.equal(E.mapSegments([legacy],E.SETTINGS,'Mammella','TNBC').segments.length,0);
 const multi={eligibility_profiles:[group('Mammella')]};
 assert.equal(E.mapSegments([multi],E.settingsForAreas('Mammella'),'Mammella','TNBC').segments.length,1);
});

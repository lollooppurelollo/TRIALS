import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import '../public/js/study-eligibility.js';
const source=await fs.readFile(new URL('../public/js/client.js',import.meta.url),'utf8');
const applyCode=source.slice(source.indexOf('    function setMultiSelectValues('),source.indexOf('    const areaPrefixes ='));
const field=()=>({value:''});
const classes=()=>({add(){},remove(){}});
function setup(){
 const calls={criteria:[],areas:[],generated:[],armsCounts:[],further:[]},area=field(),specific=field();
 area.options=['Mammella','Polmone'].map(value=>({value,selected:false}));specific.options=['Luminali','TNBC'].map(value=>({value,selected:false}));
 for(const select of [area,specific])Object.defineProperty(select,'selectedOptions',{get:()=>select.options.filter(o=>o.selected)});
 const settingGrid={},input=Object.fromEntries(['studyTitleInput','studyMapSummaryInput','studySubtitleInput','studyCodeInput','studyTreatmentSettingSelect','minTreatmentLineInput','maxTreatmentLineInput','studyInternalNotesInput','studyPiContactsInput','studyStatusSelect','studyTypeSelect','studyArmsCount'].map(k=>[k,field()]));
 input.studyTreatmentSettingSelect.options=globalThis.TrialsEligibility.SETTINGS.map(value=>({value,selected:false}));
 Object.defineProperty(input.studyTreatmentSettingSelect,'value',{get(){return this.options.find(o=>o.selected)?.value||'';},set(v){this.options.forEach(o=>o.selected=o.value===v);}});
 const context=vm.createContext({...input,eligibility:globalThis.TrialsEligibility,window:{},document:{getElementById:id=>id==='studyTreatmentSettingCardGrid'?settingGrid:null,createElement:()=>({innerHTML:''})},
  studyClinicalAreasSelect:area,studySpecificClinicalAreasSelect:specific,studySpecificClinicalAreaContainer:{classList:classes()},studyTreatmentLineContainer:{classList:classes()},
  criteriaListDiv:{innerHTML:''},armsList:{innerHTML:'',appendChild(){}},studyArmsContainer:{classList:classes()},
  updateSpecificAreasDropdown:areas=>calls.areas.push([...areas]),renderVisualSettingSelector:(_select,_grid,areas)=>calls.renderAreas=[...areas],
  syncVisualAreaState(){},syncVisualSettingState(){},renderVisualSubtypePills(){},syncVisualArmsCountState:select=>calls.armsCounts.push(select.value),syncVisualStudyStatusState(){},syncVisualStudyTypeState(){},
  validateStudyCode(){},autoGenerateStudyCode:areas=>calls.generated.push([...areas]),addCriteriaRow:(text,type)=>calls.criteria.push({text,type}),
  updateStudyFurtherSpecifics:(areas,values)=>calls.further.push({areas,values}),escapeHtml:value=>String(value??'')});
 vm.runInContext(applyCode,context);return {context,calls};
}
const study={title:'Studio di prova',subtitle:'Sottotitolo',map_summary:'Popolazione e trattamento',study_code:'TEST',clinical_areas:['Mammella'],specific_clinical_areas:['Luminali'],treatment_setting:'Metastatico',min_treatment_line:1,max_treatment_line:3,internal_notes:'Nota clinica',pi_contacts:'PI',status:'attivo',study_type:'Interventistico con farmaco',criteria:[{type:'inclusion',text:'Criterio conservato'}],arms:[{arm_code:'RIBO',arm_label:'Coorte originale'}],further_specifics:{ESR1mut:true},total_weeks:262,cycle_weeks:4};
test('precompila la modifica usando le aree selezionate senza errori di ambito',()=>{
 const {context,calls}=setup();context.applyStudyImportToForm(study);
 assert.deepEqual(calls.renderAreas,['Mammella']);assert.equal(context.studyTitleInput.value,study.title);assert.equal(context.studyTreatmentSettingSelect.value,'Metastatico');
 assert.equal(context.studyMapSummaryInput.value,study.map_summary);assert.equal(context.studyInternalNotesInput.value,study.internal_notes);assert.deepEqual(calls.criteria,study.criteria);
 assert.equal(context.window._importedTotalWeeks,262);assert.equal(context.window._importedCycleWeeks,4);
 assert.equal(calls.further[0].values.ESR1mut,true);
});
test('carica studi senza codice, sottotipo o linee senza inventare valori',()=>{
 const {context,calls}=setup();context.applyStudyImportToForm({...study,study_code:null,clinical_areas:['Polmone'],specific_clinical_areas:null,treatment_setting:'Localmente Avanzato',min_treatment_line:null,max_treatment_line:null});
 assert.deepEqual(calls.generated,[['Polmone']]);assert.equal(context.studyTreatmentSettingSelect.value,'Localmente Avanzato');assert.equal(context.minTreatmentLineInput.value,'');assert.equal(context.maxTreatmentLineInput.value,'');
});
test('conserva codice e descrizione del braccio singolo per il successivo salvataggio',()=>{
 const {context}=setup();context.applyStudyImportToForm(study);
 assert.deepEqual(JSON.parse(JSON.stringify(context.window._formStudyArms)),study.arms);
 const start=source.indexOf('                const arms = [];'),end=source.indexOf('                // Leggi i file caricati nel form',start);
 vm.runInContext(source.slice(start,end)+';globalThis.savedArms=arms;',context);
 assert.deepEqual(JSON.parse(JSON.stringify(context.savedArms)),study.arms);
});
test('la verifica del codice non considera duplicato lo studio in modifica',async()=>{
 const code=source.slice(source.indexOf('    async function validateStudyCode('),source.indexOf('    async function autoGenerateStudyCode('));
 let flagged=false;const context=vm.createContext({studyCodeInput:{value:'TEST'},codeErrorMsg:{classList:{add(){flagged=false;},remove(){flagged=true;}}},isCodeDuplicate:false,window:{_editingStudyId:'8'},getStudies:async()=>[{id:'8',study_code:'TEST'}],console});
 vm.runInContext(code,context);await context.validateStudyCode();assert.equal(flagged,false);
 context.getStudies=async()=>[{id:'8',study_code:'TEST'},{id:'9',study_code:'TEST'}];await context.validateStudyCode();assert.equal(flagged,true);
});

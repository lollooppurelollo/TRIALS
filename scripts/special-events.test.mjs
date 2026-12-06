import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import '../public/js/timeline-schedule.js';
import {validateImport} from './study-import.js';
const api=globalThis.TrialsTimelineSchedule;
const special={id:1,title:'Condizione',event_type:'custom',one_shot:true,at_day:null,notes:'Si condition presente, appliquer la procedure.',arm_codes:['ALL']};
const input=events=>({source_key:'special-study',study:{title:'Study'},sources:[{name:'protocol.pdf',sha256:'a'.repeat(64)}],arms:[],events,attachments:[]});
test('separa la condizione dal controllo programmato senza perderli',()=>{
 const dated={...special,id:2,at_day:29};
 const groups=api.partitionEvents([special,dated]);assert.deepEqual(groups.special,[special]);assert.deepEqual(groups.scheduled,[dated]);
});
test('una ricorrenza non diventa speciale perche at_day e null',()=>assert.equal(api.isSpecialEvent({...special,one_shot:false,start_day:1,repeat_every_days:21}),false));
test('record con giorno omesso o zero non viene classificato come condizione',()=>{
 assert.equal(api.isSpecialEvent({...special,at_day:undefined}),false);assert.equal(api.isSpecialEvent({...special,at_day:0}),false);
});
test('gli eventi speciali non spostano le visite del calendario',()=>{
 const dates=api.makeSchedule([special,{...special,id:2,at_day:29}],8).byDay;
 assert.deepEqual([...dates.keys()],[28]);assert.equal(dates.get(28)[0].ev.id,2);
});
test('importa condizioni senza prefissi tecnici ne vincoli sulla lingua',()=>assert.doesNotThrow(()=>validateImport(input([special]))));
test('rifiuta condizioni vuote e tempi misti non documentati',()=>{
 assert.throws(()=>validateImport(input([{...special,notes:''}])));
 assert.throws(()=>validateImport(input([{...special,start_day:1,repeat_every_days:21}])));
});
const template=await fs.readFile(new URL('../views/timeline.ejs',import.meta.url),'utf8');
const validateCode=template.slice(template.indexOf('  function validateEvent('),template.indexOf('  async function importEvents('));
const importCode=template.slice(template.indexOf('  async function importEvents('),template.indexOf('  function syncImportVisibility('));
test('anche il validatore JSON manuale accetta condizioni e rifiuta giorno zero',()=>{
 const context=vm.createContext({isSpecialEvent:api.isSpecialEvent});vm.runInContext(validateCode,context);
 assert.equal(context.validateEvent(special,0),null);assert.match(context.validateEvent({...special,at_day:0},0),/at_day/);
});
test('import manuale conserva null anche se il testo cita screening',async()=>{
 const calls=[],context=vm.createContext({isSpecialEvent:api.isSpecialEvent,isPreTherapy:()=>true,createEvent:async p=>{calls.push(p);return true;}});
 vm.runInContext(validateCode+importCode,context);const result=await context.importEvents([{...special,title:'Condizione dopo screening'}]);
 assert.equal(result.created,1);assert.equal(calls[0].at_day,null);assert.equal(calls[0].one_shot,true);
});

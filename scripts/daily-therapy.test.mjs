import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/js/timeline-schedule.js';
const {makeSchedule,compactDailyTherapies}=globalThis.TrialsTimelineSchedule;
const daily={id:'drug',event_type:'therapy',title:'Farmaco 120 mg/die',notes:'Una volta al giorno.',start_day:1,repeat_every_days:1,stop_day:28,one_shot:false,arm_codes:['A']};
const visit=(day,arm='A')=>({id:`visit-${day}-${arm}`,event_type:'oncological_visit',one_shot:true,at_day:day,arm_codes:[arm]});
const days=(schedule,id='drug')=>[...schedule.byDay].filter(([,entries])=>entries.some(e=>e.ev.id===id)).map(([day])=>day).sort((a,b)=>a-b);

test('terapia quotidiana richiamata al primo giorno e alle visite, senza mutare le ricorrenze',()=>{
 const full=makeSchedule([daily,visit(1),visit(15),visit(29)],5),compact=compactDailyTherapies(full);
 assert.deepEqual(days(compact),[0,14]);assert.equal(days(full).length,28);
 assert.equal(compact.byDay.get(14).find(e=>e.ev.id==='drug').occKey,'drug:14');
 assert.equal(compact.byDay.get(14).find(e=>e.ev.id==='drug').ev,daily);
 assert.equal(daily.notes,'Una volta al giorno.');assert.equal(daily.repeat_every_days,1);
});
test('nessun richiamo alle visite di altri bracci o alle sole finestre della visita',()=>{
 const windowVisit={...visit(15),window_before_days:2,window_after_days:2};
 const compact=compactDailyTherapies(makeSchedule([daily,visit(8,'B'),windowVisit],4));
 assert.deepEqual(days(compact),[0,14]);
});
test('visite comuni valgono per la terapia del braccio e i richiami restano nel periodo di assunzione',()=>{
 const compact=compactDailyTherapies(makeSchedule([{...daily,start_day:8,stop_day:20},visit(1),visit(15,'ALL'),visit(29)],5));
 assert.deepEqual(days(compact),[7,14]);
});
test('terapie a intervalli maggiori, eventi singoli e altre prestazioni non vengono compressi',()=>{
 const injection={...daily,id:'injection',repeat_every_days:14},lab={...daily,id:'lab',event_type:'blood_test'};
 const once={...daily,id:'once',one_shot:true,at_day:10};
 const full=makeSchedule([daily,injection,lab,once],4),compact=compactDailyTherapies(full);
 for(const id of ['injection','lab','once'])assert.deepEqual(days(compact,id),days(full,id));
 assert.deepEqual(days(compact),[0]);
});
test('personalizzazioni di singole dosi restano visibili e mantengono il proprio giorno',()=>{
 const full=makeSchedule([daily],4),compact=compactDailyTherapies(full,[{event_id:'drug',day_index:8,billing:'SP'}]);
 assert.deepEqual(days(compact),[0,8]);assert.equal(compact.byDay.get(8)[0].occKey,'drug:8');
});
test('finestre delle dosi nascoste non ricreano somministrazioni nel calendario',()=>{
 const ev={...daily,window_before_days:1,window_after_days:1};
 const compact=compactDailyTherapies(makeSchedule([ev,visit(15)],4));
 assert.deepEqual(days(compact),[0,14]);
 assert.ok([...compact.windows.values()].flat().filter(e=>e.ev===ev).every(e=>[0,14].includes(e.occDay)));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/js/timeline-schedule.js';
const {makeSchedule,makeWeekLanes}=globalThis.TrialsTimelineSchedule;
const daily={id:'drug',event_type:'therapy',title:'Farmaco quotidiano',one_shot:false,start_day:1,repeat_every_days:1,stop_day:14};

test('sette dosi quotidiane usano una riga mantenendo sette occorrenze distinte',()=>{
 const lanes=makeWeekLanes(makeSchedule([daily],2),0);
 assert.equal(lanes.length,1);assert.deepEqual([...lanes[0].byDay.keys()],[0,1,2,3,4,5,6]);
 assert.equal(new Set([...lanes[0].byDay.values()].map(hit=>hit.occKey)).size,7);
});
test('la seconda settimana conserva giorni assoluti e identita per gli override',()=>{
 const lane=makeWeekLanes(makeSchedule([daily],2),7)[0];
 assert.equal(lane.byDay.get(8).occDay,8);assert.equal(lane.byDay.get(8).occKey,'drug:8');assert.equal(lane.byDay.get(8).ev,daily);
});
test('farmaci distinti con lo stesso titolo non si fondono',()=>{
 const other={...daily,id:'other'};const lanes=makeWeekLanes(makeSchedule([daily,other],2),0);
 assert.equal(lanes.length,2);assert.notEqual(lanes[0].ev.id,lanes[1].ev.id);
});
test('finestre sovrapposte mantengono tutte le occorrenze e i rispettivi tipi',()=>{
 const ev={...daily,stop_day:7,window_before_days:1,window_after_days:1};
 const lanes=makeWeekLanes(makeSchedule([ev],2),0);assert.equal(lanes.length,3);
 const hits=lanes.flatMap(l=>[...l.byDay.values()]);
 assert.equal(hits.filter(h=>h.kind==='main').length,7);assert.equal(hits.filter(h=>h.kind==='win').length,12);
 assert.ok(lanes.some(l=>l.byDay.get(1)?.occKey==='drug:1'&&l.byDay.get(1)?.kind==='main'));
});
test('la finestra della visita della settimana successiva rimane visibile',()=>{
 const ev={id:'visit',event_type:'radiology',one_shot:true,at_day:8,window_before_days:2};
 const lanes=makeWeekLanes(makeSchedule([ev],2),0);
 assert.equal(lanes.length,1);assert.deepEqual([...lanes[0].byDay.keys()],[5,6]);
 assert.equal(lanes[0].byDay.get(6).kind,'win');assert.equal(lanes[0].byDay.get(6).occDay,7);
});
test('una visita isolata non aumenta il numero di righe del farmaco quotidiano',()=>{
 const ev={id:'visit',event_type:'oncological_visit',one_shot:true,at_day:1};
 const lanes=makeWeekLanes(makeSchedule([daily,ev],2),0);
 assert.equal(lanes.length,2);assert.equal(lanes.find(l=>l.ev.id==='drug').byDay.size,7);
});

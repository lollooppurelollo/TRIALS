import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/js/timeline-schedule.js';
const {resolveWeeks,requiredWeeks,makeSchedule,weekForDay}=globalThis.TrialsTimelineSchedule;
test('giorni 1, 7 e 8 sono nelle settimane 1, 1 e 2',()=>assert.deepEqual([1,7,8].map(weekForDay),[1,1,2]));
test('C2D1 di ciclo 21 giorni è giorno 22 e settimana 4',()=>{const {byDay}=makeSchedule([{id:1,one_shot:false,start_day:1,repeat_every_days:21,stop_day:43}],7);assert.deepEqual([...byDay.keys()],[0,21,42]);assert.equal(weekForDay(22),4);});
test('l’ultima settimana include il giorno finale, senza generare il successivo',()=>{const {byDay}=makeSchedule([{id:1,one_shot:false,start_day:1,repeat_every_days:7,stop_day:28}],4);assert.deepEqual([...byDay.keys()],[0,7,14,21]);});
test('una visita alla settimana 312 non viene tagliata dal vecchio default 120',()=>assert.equal(resolveWeeks(120,[{one_shot:true,at_day:2184}]),312));
test('include la finestra successiva all’ultima occorrenza',()=>assert.equal(requiredWeeks([{one_shot:true,at_day:2184,window_after_days:28}]),316));
test('la fine numerica di una ricorrenza estende la vista fino all’ultima occorrenza reale',()=>assert.equal(requiredWeeks([{one_shot:false,start_day:1,repeat_every_days:84,stop_day:1100,window_after_days:7}]),158));
test('nessun limite artificiale di 104 o 504 settimane: studio di 15 anni',()=>assert.equal(resolveWeeks(784,[]),784));
test('durata estesa non genera giorni dagli eventi solo descrittivi',()=>assert.equal(makeSchedule([{id:1,one_shot:true,at_day:null}],784).byDay.size,0));
test('una ricorrenza senza fine non inventa un termine clinico',()=>{const ev={id:1,one_shot:false,start_day:1,repeat_every_days:28};assert.equal(requiredWeeks([ev]),1);assert.equal(makeSchedule([ev],4).byDay.size,1);assert.equal(makeSchedule([ev],12).byDay.size,3);});
test('una ricorrenza invalida non diventa una somministrazione giornaliera',()=>assert.equal(makeSchedule([{id:1,one_shot:false,start_day:1,repeat_every_days:null}],10).byDay.size,0));
test('screening e randomizzazione conservano i codici speciali',()=>assert.deepEqual([...makeSchedule([{id:1,one_shot:true,at_day:-2},{id:2,one_shot:true,at_day:-1}],4).byDay.keys()],[-2,-1]));

test('durata di una sola settimana senza minimo artificiale di quattro',()=>assert.equal(resolveWeeks(1,[]),1));
test('protocollo oltre venti anni senza taglio a 1044 settimane',()=>assert.equal(resolveWeeks(2000,[]),2000));
test('evento finale e finestra oltre 1044 settimane',()=>{const events=[{id:1,one_shot:true,at_day:10950,window_after_days:28}];const weeks=resolveWeeks(120,events);assert.equal(weeks,1569);assert.ok(makeSchedule(events,weeks).byDay.has(10949));});

test('assenza di durata e di date numeriche non crea un calendario di 120 settimane',()=>{const v=globalThis.TrialsTimelineSchedule.planTimelineView(null,[{one_shot:true,at_day:null}]);assert.equal(v.hasGrid,false);assert.equal(v.sourceDuration,false);});
test('scadenze numeriche senza durata coprono la visita e la finestra',()=>{const v=globalThis.TrialsTimelineSchedule.planTimelineView(null,[{one_shot:true,at_day:2184,window_after_days:28}]);assert.equal(v.hasGrid,true);assert.equal(v.weeks,316);assert.equal(v.sourceDuration,false);});
test('ricorrenza senza fine apre solo una finestra di consultazione',()=>{const v=globalThis.TrialsTimelineSchedule.planTimelineView(null,[{one_shot:false,start_day:1,repeat_every_days:28}]);assert.equal(v.weeks,120);assert.equal(v.openEnded,true);assert.equal(v.sourceDuration,false);});
test('durata documentata resta visibile anche con attività per fasi',()=>{const v=globalThis.TrialsTimelineSchedule.planTimelineView(783,[{one_shot:true,at_day:null}]);assert.equal(v.weeks,783);assert.equal(v.hasGrid,true);assert.equal(v.sourceDuration,true);});
test('finestra scelta dal lettore non diventa durata della fonte',()=>{const v=globalThis.TrialsTimelineSchedule.planTimelineView(null,[],260);assert.equal(v.weeks,260);assert.equal(v.hasGrid,true);assert.equal(v.sourceDuration,false);});

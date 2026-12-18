import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {normalizeMapSummary} from '../lib/study-summary.js';
import {SEARCH_SQL,DETAILS_SQL} from '../lib/study-reads.js';
import '../public/js/study-map.js';
test('la sintesi è facoltativa, mantiene testo libero e si può cancellare esplicitamente',()=>{
 assert.deepEqual(normalizeMapSummary({title:'Conservato'}),{});
 assert.deepEqual(normalizeMapSummary({map_summary:'  HR+ : trattamento X  '}),{map_summary:'HR+ : trattamento X'});
 assert.deepEqual(normalizeMapSummary({map_summary:'English is allowed'}),{map_summary:'English is allowed'});
 for(const map_summary of [null,'','   '])assert.deepEqual(normalizeMapSummary({map_summary}),{map_summary:null});
 for(const map_summary of [[],{},42])assert.throws(()=>normalizeMapSummary({map_summary}));
});
test('la mappa usa la sintesi clinica solo se la descrizione dello studio è assente',()=>{
 const M=globalThis.TrialsStudyMap;assert.equal(M.descriptionFor({map_summary:'Sintesi clinica',subtitle:'  Descrizione completa '}),'Descrizione completa');
 assert.equal(M.descriptionFor({map_summary:' Sintesi clinica ',subtitle:''}),'Sintesi clinica');assert.equal(M.descriptionFor({}),'');
 assert.match(SEARCH_SQL,/map_summary/);assert.match(DETAILS_SQL,/s\.map_summary/);assert.doesNotMatch(SEARCH_SQL,/protocol_pdf|extra_files/);
});
test('PATCH della sola sintesi modifica e restituisce soltanto quel campo, senza file o criteri',async()=>{
 const source=await fs.readFile(new URL('../index.js',import.meta.url),'utf8'),start=source.indexOf('app.patch("/api/studies/:id",'),end=source.indexOf('// PUT:',start);
 let handler;const queries=[];const context=vm.createContext({console,normalizeMapSummary,normalizeProfiles:()=>({}),normalizeWeekSettings:()=>({settings:{}}),toStrOrNull:v=>v??null,ALLOWED_STUDY_STATUSES:[],editAuthLimiter(){},requireEditAuth(){},app:{patch:(_route,...args)=>handler=args.at(-1)},pool:{query:async(sql,values)=>{queries.push({sql,values});return {rows:[{id:7,map_summary:'Sintesi'}]};}}});
 vm.runInContext(source.slice(start,end),context);
 const res={status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
 await handler({params:{id:'7'},body:{map_summary:' Sintesi '}},res);assert.equal(res.code,200);
 const update=queries.find(q=>q.sql.startsWith('UPDATE'));assert.ok(update);assert.match(update.sql,/SET map_summary = \$1/);assert.match(update.sql,/RETURNING id, map_summary/);assert.doesNotMatch(update.sql,/subtitle|criteria|protocol_pdf|extra_files|\*/);assert.deepEqual(Array.from(update.values),['Sintesi','7']);
});

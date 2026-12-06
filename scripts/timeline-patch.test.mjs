import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
const source=await fs.readFile(new URL('../index.js',import.meta.url),'utf8');
const helpers=source.slice(source.indexOf('function toIntOrNull('),source.indexOf('/** Normalizza il payload'));
const route=source.slice(source.indexOf('app.patch("/api/timeline/:eventId"'),source.indexOf('app.delete("/api/timeline/:eventId"'));
async function update(body,existing={id:42,notes:'Nota locale',title:'Titolo locale',billing:'SP',at_day:15}){
 let handler,query,stored={...existing};
 const context=vm.createContext({console,ALLOWED_EVENT_TYPES:['therapy','custom'],editAuthLimiter:()=>{},requireEditAuth:()=>{},
  app:{patch:(_path,...args)=>{handler=args.at(-1);}},
  pool:{query:async(sql,values)=>{
   query={sql,values};
   for(const pair of sql.matchAll(/([a-z_]+) = \$(\d+)/g))stored[pair[1]]=values[Number(pair[2])-1];
   return {rows:[stored]};
  }}});
 vm.runInContext(helpers+route,context);
 let status=200,response;const res={status:code=>{status=code;return res;},json:value=>{response=value;return res;}};
 await handler({body,params:{eventId:42}},res);return {query,stored,status,response};
}
test('PATCH converte una ricorrenza in condizione cancellando tutte le date e preservando identita',async()=>{
 const existing={id:42,one_shot:false,start_day:1,repeat_every_days:28,stop_day:365,at_day:15,window_before_days:3,window_after_days:4,window_days:5};
 const dateKeys=['at_day','repeat_every_days','start_day','stop_day','window_before_days','window_after_days','window_days'];
 const result=await update({one_shot:true,notes:'Alla comparsa della condizione.',...Object.fromEntries(dateKeys.map(k=>[k,null]))},existing);
 assert.equal(result.status,200);assert.equal(result.stored.id,42);assert.equal(result.stored.one_shot,true);
 for(const key of dateKeys)assert.equal(result.stored[key],null,key);
 assert.match(result.query.sql,/UPDATE study_events SET/);assert.equal(result.query.values.at(-1),42);
});
test('PATCH parziale conserva campi clinici, solvenza e tempi non specificati',async()=>{
 const result=await update({title:'Titolo aggiornato'});
 assert.equal(result.stored.title,'Titolo aggiornato');assert.equal(result.stored.notes,'Nota locale');
 assert.equal(result.stored.billing,'SP');assert.equal(result.stored.at_day,15);
 assert.equal(result.query.values.length,2);
});
test('PATCH distingue cancellazione esplicita di testo e termine dalla loro omissione',async()=>{
 const result=await update({notes:null,billing:null,stop_day:null},{id:42,notes:'Nota',billing:'SP',stop_day:90,start_day:1});
 assert.equal(result.stored.notes,null);assert.equal(result.stored.billing,null);assert.equal(result.stored.stop_day,null);assert.equal(result.stored.start_day,1);
});

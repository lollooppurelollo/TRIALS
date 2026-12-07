import {normalizeMapSummary} from '../lib/study-summary.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeWeekSettings} from '../lib/study-weeks.js';
test('studi oltre venti anni e cicli oltre dodici settimane',()=>assert.deepEqual(normalizeWeekSettings({total_weeks:2000,cycle_weeks:26}).settings,{total_weeks:2000,cycle_weeks:26}));
test('una settimana e campi non specificati restano distinti',()=>{assert.deepEqual(normalizeWeekSettings({total_weeks:1}).settings,{total_weeks:1});assert.deepEqual(normalizeWeekSettings({}).settings,{});assert.deepEqual(normalizeWeekSettings({total_weeks:null,cycle_weeks:''}).settings,{total_weeks:null,cycle_weeks:null});});
test('non tronca frazioni né accetta valori non validi',()=>{for(const total_weeks of [0,-1,1.5,'1.5','2x',true,{},Infinity,Number.MAX_SAFE_INTEGER+1])assert.ok(normalizeWeekSettings({total_weeks}).error);});
test('valori numerici dal form sono accettati senza soglia convenzionale',()=>assert.deepEqual(normalizeWeekSettings({total_weeks:'1569',cycle_weeks:'52'}).settings,{total_weeks:1569,cycle_weeks:52}));

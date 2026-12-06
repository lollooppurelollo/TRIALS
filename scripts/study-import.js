import { createHash } from 'node:crypto';
import {normalizeProfiles} from '../lib/study-eligibility.js';

export const normalize = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const empty = value => value == null || value === '' || (Array.isArray(value) && !value.length) || (typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length);
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
export const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const FIELDS = new Set(['title','subtitle','study_code','clinical_areas','specific_clinical_areas','further_specifics','treatment_setting','eligibility_profiles','min_treatment_line','max_treatment_line','cycle_weeks','total_weeks','study_type','pi_contacts','status','criteria']);
const STATUSES = new Set(['attivo','in_attivazione','arruolamento_terminato']);
const TYPES = new Set(['Osservazionale','Interventistico senza farmaco','Interventistico con farmaco']);
const EVENT_FIELDS = ['event_type','title','notes','indications','billing','arm_codes','one_shot','at_day','repeat_every_days','start_day','stop_day','window_before_days','window_after_days','window_days'];
export const eventIdentity = event => digest(Object.fromEntries(EVENT_FIELDS.map(k => [k, k === 'arm_codes' ? [...(event[k] || ['ALL'])].sort() : ['notes','indications','billing'].includes(k) && typeof event[k]==='string' && !event[k].trim() ? null : event[k] ?? null])));

export function validateImport(body) {
  if (!body || typeof body !== 'object') throw new Error('Payload richiesto');
  if (!/^[a-zA-Z0-9._-]{3,160}$/.test(body.source_key || '')) throw new Error('source_key non valido');
  if (body.study) normalizeProfiles(body.study);
  if (!body.study || !String(body.study.title || '').trim()) throw new Error('Titolo richiesto');
  for (const key of Object.keys(body.study)) if (!FIELDS.has(key)) throw new Error(`Campo non consentito: ${key}`);
  if (body.study.status != null && !STATUSES.has(body.study.status)) throw new Error('Stato non valido');
  if (body.study.study_type != null && !TYPES.has(body.study.study_type)) throw new Error('Tipo studio non valido');
  for (const key of ['clinical_areas','specific_clinical_areas','criteria']) if (body.study[key] != null && !Array.isArray(body.study[key])) throw new Error(`${key} deve essere un array`);
  for (const c of body.study.criteria || []) if (!['inclusion','exclusion'].includes(c.type) || !String(c.text || '').trim()) throw new Error('Criterio non valido');
  if (!Array.isArray(body.sources) || !body.sources.length || body.sources.some(s => !s.name || !/^[a-f0-9]{64}$/.test(s.sha256))) throw new Error('Fonti con hash SHA-256 richieste');
  if (!Array.isArray(body.arms) || !Array.isArray(body.events) || !Array.isArray(body.attachments)) throw new Error('arms/events/attachments devono essere array');
  if (new Set(body.arms.map(a=>a.arm_code)).size !== body.arms.length || body.arms.some(a=>!a.arm_code || !a.arm_label)) throw new Error('Bracci vuoti o duplicati');
  const codes = new Set(['ALL',...body.arms.map(a=>a.arm_code)]);
  for (const ev of body.events) {
    if (!['oncological_visit','blood_test','radiology','therapy','custom'].includes(ev.event_type) || !ev.title || typeof ev.one_shot !== 'boolean') throw new Error('Evento non valido');
    if (!Array.isArray(ev.arm_codes) || !ev.arm_codes.length || ev.arm_codes.some(c=>!codes.has(c))) throw new Error('Braccio evento non valido');
    for (const key of ['at_day','repeat_every_days','start_day','stop_day','window_before_days','window_after_days','window_days']) if (ev[key] != null && !Number.isInteger(ev[key])) throw new Error(`Giorno non intero: ${key}`);
    const descriptive=ev.one_shot === true && ev.at_day === null && ev.repeat_every_days == null && ev.start_day == null && ev.stop_day == null && !!String(ev.notes || '').trim();
    if (!descriptive && (ev.one_shot ? !Number.isInteger(ev.at_day) || ev.at_day===0 : !Number.isInteger(ev.start_day) || ev.start_day<1 || !(ev.repeat_every_days > 0))) throw new Error('Temporizzazione evento incompleta');
    if (!ev.one_shot && ev.stop_day != null && ev.stop_day < ev.start_day) throw new Error('Fine evento prima dell’inizio');
  }
  for (const file of body.attachments) {
    if (!file.name || !file.mime || !/^data:[^;]+;base64,[A-Za-z0-9+/=\r\n]+$/.test(file.data || '')) throw new Error('Allegato non valido');
    const bytes=Buffer.from(file.data.split(',')[1], 'base64');
    if (file.sha256 !== createHash('sha256').update(bytes).digest('hex')) throw new Error('Hash allegato non corrispondente');
    if (file.field && !['protocol_pdf','study_schema'].includes(file.field)) throw new Error('Campo allegato non valido');
    if (file.field === 'protocol_pdf' && file.mime !== 'application/pdf') throw new Error('Il protocollo deve essere PDF');
  }
  if (body.attachments.filter(f=>f.field === 'protocol_pdf').length > 1) throw new Error('Più protocolli principali');
  if (body.attachments.filter(f=>f.field === 'study_schema').length > 1) throw new Error('Più schemi principali');
  if (new Set(body.attachments.map(f=>normalize(f.name))).size!==body.attachments.length) throw new Error('Nomi allegati duplicati');
}

// Non sovrascrive i valori locali. Le differenze restano nel rapporto di conflitto.
export function mergeStudy(existing, incoming) {
  const patch = {}, conflicts = [];
  for (const [field, value] of Object.entries(incoming)) {
    if (empty(value)) continue;
    if (empty(existing[field])) patch[field] = value;
    else if (digest(existing[field]) !== digest(value)) conflicts.push({field, local:existing[field], proposed:value});
  }
  return {patch,conflicts};
}


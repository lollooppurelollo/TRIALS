import {getPresetMap,listPresetMaps,refreshPresetMaps,resolveMapSelection} from './admin-maps.js';
import {adminCredentials} from './admin-auth.js';
import {gmailSettings} from './admin-gmail.js';
import express from 'express';
import rateLimit from 'express-rate-limit';
import {randomUUID} from 'node:crypto';
import {token,digest,equal,checkPassword,cookie,isNavigation,profile,mailingList,mailContent,recurrence,nextRun,text,email,AREAS,TYPES,SETTINGS,SUBTYPES} from './admin-core.js';
import {initAdminSchema,readRecords,saveRecord,stats} from './admin-store.js';
import {mailTransport,buildMap,archiveMap,startMailWorker,unsubscribeToken,validPublicOrigin} from './admin-mail.js';
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(s);
export async function installAdmin(app,pool,{env=process.env,worker=true,transportOverride}={}){
 await initAdminSchema(pool);
 const secret=env.ADMIN_SECRET||'',secretReady=secret.length>=32;
 const credentials=adminCredentials(pool,env);
 let configured=secretReady&&Boolean((await credentials.current()).password_hash);
 if(configured)await pool.query("INSERT INTO trials_admin_meta(key,value) VALUES ('analytics_started_at',now()::text) ON CONFLICT DO NOTHING");
 async function configuredNow(){configured=secretReady&&Boolean((await credentials.current()).password_hash);return configured;}
 const secure=env.NODE_ENV!=='development',cookieOptions={httpOnly:true,secure,sameSite:'strict',path:'/'};
 const mailSettings=gmailSettings(pool,env,secret,transportOverride);
 const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(error=>{console.warn('Area riservata: operazione non riuscita.',error.code||error.name);res.status(error.code?503:400).json({error:error.code?'Servizio temporaneamente non disponibile.':error.message||'Operazione non riuscita.'});});
 const tokenHash=(value,hash)=>digest(secret,'session:'+value+':'+hash);
 async function session(req){const value=cookie(req,'trials_admin');if(!await configuredNow()||!value)return null;const r=await pool.query('SELECT * FROM trials_admin_sessions WHERE token_hash=$1 AND expires_at>now()',[tokenHash(value,(await credentials.current()).password_hash)]);return r.rows[0]||null;}
 const authenticate=wrap(async(req,res,next)=>{const s=await session(req);if(!s)return res.status(401).json({error:'Accedi all’area riservata.'});if(!['GET','HEAD'].includes(req.method)&&!equal(req.get('x-admin-csrf'),s.csrf))return res.status(403).json({error:'Sessione non valida: aggiorna la pagina.'});req.adminSession=s;next();});
 const router=express.Router();router.use(express.json({limit:'150kb'}));router.use((_req,res,next)=>{res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');next();});
 router.get('/session',wrap(async(req,res)=>{const s=await session(req);res.json({authenticated:Boolean(s),configured,csrf:s?.csrf,mail_ready:(await mailSettings.get()).ready,setup_available:secretReady&&!configured&&(env.ADMIN_SETUP_TOKEN||'').length>=32,recovery_available:Boolean((await credentials.current()).recovery_hash)});}));
 router.post('/login',rateLimit({windowMs:15*60000,max:10,standardHeaders:true,legacyHeaders:false,skipSuccessfulRequests:true,message:{error:'Troppi tentativi: riprova fra 15 minuti.'}}),wrap(async(req,res)=>{
  if(!await configuredNow())return res.status(503).json({error:'Configurare ADMIN_PASSWORD_HASH e ADMIN_SECRET sul server.'});
  if(req.body.password===env.EDIT_PASSWORD)return res.status(403).json({error:'Usa la password dedicata all’area riservata.'});
  const auth=await credentials.current();
  if(!await checkPassword(req.body.password,auth.password_hash))return res.status(403).json({error:'Password non valida.'});
  const value=token(),csrf=token();await pool.query("INSERT INTO trials_admin_sessions(token_hash,csrf,expires_at) VALUES ($1,$2,now()+interval '8 hours')",[tokenHash(value,auth.password_hash),csrf]);res.cookie('trials_admin',value,{...cookieOptions,maxAge:8*3600000});res.json({csrf});
 }));
 const recoveryLimit=rateLimit({windowMs:15*60000,max:8,standardHeaders:true,legacyHeaders:false,message:{error:'Troppi tentativi: riprova fra 15 minuti.'}});
 router.post('/setup',recoveryLimit,wrap(async(req,res)=>{if(!secretReady)throw Error('Configurare prima la chiave interna sul server.');await credentials.setup(req.body||{});configured=true;await pool.query("INSERT INTO trials_admin_meta(key,value) VALUES ('analytics_started_at',now()::text) ON CONFLICT DO NOTHING");res.json({ok:true});}));
 router.post('/recover',recoveryLimit,wrap(async(req,res)=>{if(!secretReady)throw Error('Area non disponibile.');await credentials.recover(req.body||{});res.clearCookie('trials_admin',cookieOptions);res.json({ok:true});}));
 router.use(authenticate);
 router.post('/credentials',recoveryLimit,wrap(async(req,res)=>{await credentials.change(req.body||{});res.clearCookie('trials_admin',cookieOptions);res.json({ok:true});}));
 router.post('/recovery-code',recoveryLimit,wrap(async(req,res)=>{await credentials.changeRecovery(req.body||{});res.clearCookie('trials_admin',cookieOptions);res.json({ok:true});}));

 router.post('/logout',wrap(async(req,res)=>{await pool.query('DELETE FROM trials_admin_sessions WHERE token_hash=$1',[req.adminSession.token_hash]);res.clearCookie('trials_admin',cookieOptions);res.json({ok:true});}));
 router.get('/state',wrap(async(_req,res)=>{
  const records=await readRecords(pool);const documents=await pool.query('SELECT id,name,created_at,filters,print_info FROM trials_map_documents ORDER BY created_at DESC LIMIT 50');const jobs=await pool.query('SELECT id,schedule_id,status,error,document_id,created_at,finished_at,data->>\'subject\' AS subject FROM trials_mail_jobs ORDER BY created_at DESC LIMIT 50');const deliveries=await pool.query('SELECT job_id,email,status,error,updated_at,sent_parts,total_parts FROM trials_mail_deliveries WHERE job_id=ANY($1::uuid[]) ORDER BY updated_at DESC',[jobs.rows.map(j=>j.id)]);const suppressions=await pool.query('SELECT email,reason,at FROM trials_mail_suppressions ORDER BY at DESC');
  res.json({records,documents:documents.rows,preset_maps:await listPresetMaps(pool),jobs:jobs.rows,deliveries:deliveries.rows,suppressions:suppressions.rows,mail_ready:(await mailSettings.get()).ready,sender:(await mailSettings.get()).env.SMTP_FROM||'',gmail_configured:(await mailSettings.get()).gmail_configured,proxy_configured:Boolean(env.TRUST_PROXY),areas:AREAS,types:TYPES,settings:SETTINGS,subtypes:SUBTYPES});
 }));
 router.get('/stats',wrap(async(req,res)=>res.json(await stats(pool,req.query.days==='30'?30:7))));
 router.put('/records/:id',wrap(async(req,res)=>{
  const id=req.params.id;if(!uuid(id))throw Error('Identificatore non valido.');const {kind,version}=req.body;let data;
  if(kind==='profile')data=profile(req.body.data||{});
  else if(kind==='list')data=mailingList(req.body.data||{});
  else if(kind==='schedule'){
   const input=req.body.data||{};
   if(!uuid(input.list_id))throw Error('Seleziona una mailing list.');
   const records=await readRecords(pool);
   const list=records.find(record=>record.kind==='list'&&record.id===input.list_id);
   if(!list)throw Error('Lista non disponibile.');
   const mapKeys=input.map_keys===undefined?undefined:resolveMapSelection(input.map_keys,records).map(map=>map.key);
   if(!mapKeys&&!records.some(record=>record.kind==='profile'&&record.id===input.profile_id))throw Error('Profilo mappa non disponibile.');
   if(input.enabled&&!(await mailSettings.get()).ready)throw Error('Configura il mittente SMTP e PUBLIC_BASE_URL prima di attivare un invio.');
   if(input.enabled&&!list.data.recipients.some(recipient=>recipient.active))throw Error('La lista non ha destinatari attivi.');
   const r=recurrence(input.recurrence||{}),previous=records.find(record=>record.id===id&&record.kind==='schedule')?.data;
   const same=previous&&JSON.stringify(previous.recurrence)===JSON.stringify(r);
   const next=same&&new Date(previous.next_run)>new Date()?new Date(previous.next_run):nextRun(r);
   const profileId=mapKeys?undefined:input.profile_id;
   const sameMaps=JSON.stringify(previous?.map_keys)===JSON.stringify(mapKeys)&&previous?.profile_id===profileId;
   data={name:text(input.name,100),profile_id:profileId,map_keys:mapKeys,list_id:input.list_id,...mailContent(input),recurrence:r,enabled:input.enabled===true,only_changed:input.only_changed===true,next_run:next.toISOString(),anchor:same?previous.anchor:next.toISOString(),last_hash:sameMaps&&previous?.list_id===input.list_id?previous.last_hash:null};
  }else throw Error('Tipo non valido.');
  const saved=await saveRecord(pool,{id,kind,data,version});if(!saved)return res.status(409).json({error:'La voce è cambiata nel frattempo: ricarica prima di salvare.'});res.json(saved);
 }));
 router.delete('/records/:id',wrap(async(req,res)=>{if(!uuid(req.params.id)||!Number.isInteger(req.body.version))throw Error('Voce non valida.');const result=await pool.query('DELETE FROM trials_admin_records r WHERE id=$1 AND version=$2 AND NOT EXISTS (SELECT 1 FROM trials_admin_records s WHERE s.kind=\'schedule\' AND (s.data->>\'profile_id\'=r.id::text OR s.data->>\'list_id\'=r.id::text OR (s.data->\'map_keys\') ? (\'profile:\'||r.id::text))) RETURNING id',[req.params.id,req.body.version]);if(!result.rows.length)return res.status(409).json({error:'Voce modificata o usata da un invio programmato: modifica/elimina prima la programmazione.'});res.json({ok:true});}));
 router.post('/maps',wrap(async(req,res)=>{const p=profile(req.body);const built=await buildMap(pool,p);res.json(await archiveMap(pool,p,built));}));
 router.get('/maps/:id.pdf',wrap(async(req,res)=>{if(!uuid(req.params.id))throw Error('Documento non valido.');const r=await pool.query('SELECT pdf FROM trials_map_documents WHERE id=$1',[req.params.id]);if(!r.rows.length)return res.status(404).json({error:'PDF non disponibile.'});res.type('pdf').attachment('mappa_studi_A3.pdf').send(Buffer.from(r.rows[0].pdf));}));
 router.post('/maps/presets/refresh',wrap(async(_req,res)=>{
  const count=await refreshPresetMaps(pool);
  res.json({count,preset_maps:await listPresetMaps(pool)});
 }));
 router.get('/maps/presets/:key.pdf',wrap(async(req,res)=>{
  const map=await getPresetMap(pool,req.params.key);
  if(!map)return res.status(404).json({error:'PDF non ancora disponibile.'});
  res.type('pdf').attachment(map.filename).send(map.pdf);
 }));
 router.post('/send',wrap(async(req,res)=>{
  if(!(await mailSettings.get()).ready)return res.status(503).json({error:'Configura SMTP e PUBLIC_BASE_URL HTTPS per inviare.'});
  const id=req.get('idempotency-key');
  if(!uuid(id))throw Error('Identificatore invio non valido.');
  const input=req.body||{},content=mailContent(input),records=await readRecords(pool);
  const maps=input.map_keys===undefined?undefined:resolveMapSelection(input.map_keys,records);
  const customProfile=maps?undefined:profile(input.profile||{});
  let recipients;
  if(input.test_email)recipients=[{email:email(input.test_email),active:true}];
  else{
   const list=records.find(record=>record.kind==='list'&&record.id===input.list_id);
   if(!list)throw Error('Lista non disponibile.');
   recipients=list.data.recipients.filter(recipient=>recipient.active);
  }
  if(!recipients.length)throw Error('Nessun destinatario attivo.');
  const data={...content,maps,profile:customProfile,recipients,only_changed:false};
  await pool.query('INSERT INTO trials_mail_jobs(id,data) VALUES ($1,$2) ON CONFLICT(id) DO NOTHING',[id,data]);
  res.status(202).json({id});
 }));
 router.put('/gmail',wrap(async(req,res)=>{res.json(await mailSettings.save(req.body||{}));}));
 router.post('/smtp-test',wrap(async(_req,res)=>{const {transport}=await mailSettings.get();if(!transport)throw Error('SMTP non configurato.');try{await transport.verify();res.json({ok:true});}catch{res.status(503).json({error:'Connessione SMTP non riuscita: controlla host, porta e credenziali sul server.'});}}));
 app.use('/api/admin',router);
 app.get('/admin',(_req,res)=>{res.set('Cache-Control','no-store');res.set('X-Frame-Options','DENY');res.render('admin',{adminPage:true});});
 function validUnsubscribe(req){try{const address=email(req.query.email);return configured&&equal(req.query.token,unsubscribeToken(secret,address))?address:null;}catch{return null;}}
 app.get('/mail/unsubscribe',(req,res)=>{res.set('Cache-Control','no-store');if(!validUnsubscribe(req))return res.status(400).send('Link non valido.');res.type('html').send('<!doctype html><html lang="it"><meta charset="utf-8"><title>Disiscrizione TRIALS</title><body><h1>Disiscrizione dalle mappe TRIALS</h1><p>Non riceverai più gli invii a questo indirizzo.</p><form method="post"><button type="submit">Conferma disiscrizione</button></form></body></html>');});
 app.post('/mail/unsubscribe',wrap(async(req,res)=>{const address=validUnsubscribe(req);if(!address)return res.status(400).send('Link non valido.');await pool.query("INSERT INTO trials_mail_suppressions(email,reason) VALUES ($1,'disiscrizione') ON CONFLICT(email) DO UPDATE SET reason='disiscrizione',at=now()",[address]);res.type('html').send('<!doctype html><html lang="it"><meta charset="utf-8"><title>TRIALS</title><p>Disiscrizione completata. Non riceverai altri invii delle mappe TRIALS.</p></html>');}));
 // Public page tracking never awaits a database write and never stores query strings or patient data.
 app.use((req,res,next)=>{if(!secretReady||!isNavigation(req)||cookie(req,'trials_admin'))return next();let visit=cookie(req,'trials_visit');const [value,signature]=visit.split('.');if(!value||!equal(signature,digest(secret,'visit:'+value)))visit=token();else visit=value;res.cookie('trials_visit',visit+'.'+digest(secret,'visit:'+visit),{...cookieOptions,sameSite:'lax',maxAge:30*60000});res.on('finish',()=>{if(res.statusCode<200||res.statusCode>=400)return;pool.query('INSERT INTO trials_page_views(page,ip_key,visit_key) SELECT $1,$2,$3 WHERE EXISTS (SELECT 1 FROM trials_admin_meta WHERE key=\'analytics_started_at\')',[req.path,req.ip?digest(secret,'ip:'+req.ip.replace(/^::ffff:/,'')):null,digest(secret,'visit-id:'+visit)]).catch(()=>console.warn('Statistiche: registrazione non disponibile.'));});next();});
 return secretReady&&worker?startMailWorker(pool,{env,secret,resolveMail:mailSettings.get}):null;
}

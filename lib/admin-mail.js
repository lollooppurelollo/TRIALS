import nodemailer from 'nodemailer';
import {randomUUID} from 'node:crypto';
import {digest,email,nextRun} from './admin-core.js';
import {archiveMap,buildMap,prepareJobMaps,refreshPresetMaps,resolveMapSelection,splitPdfAttachments} from './admin-maps.js';
import {readRecords} from './admin-store.js';
export {archiveMap,buildMap} from './admin-maps.js';

export function mailTransport(env){if(!env.SMTP_HOST||!env.SMTP_FROM) return null;const port=Number(env.SMTP_PORT||587);if(![465,587,2525,25].includes(port))throw Error('Porta SMTP non valida.');email(env.SMTP_FROM);return nodemailer.createTransport({host:env.SMTP_HOST,port,secure:port===465,requireTLS:port!==465,auth:env.SMTP_USER?{user:env.SMTP_USER,pass:env.SMTP_PASSWORD}:undefined,connectionTimeout:15000,greetingTimeout:15000,socketTimeout:45000,disableFileAccess:true,disableUrlAccess:true,tls:{minVersion:'TLSv1.2'}});}
export function unsubscribeToken(secret,address){return digest(secret,'unsubscribe:'+address);}
export function validPublicOrigin(value){try{const u=new URL(value);return u.protocol==='https:'&&u.pathname==='/'&&!u.username&&!u.password&&!u.search&&!u.hash?u.origin:null;}catch{return null;}}
async function prepareLegacyMap(db,job,build){
 let built;
 if (job.document_id) {
  const {rows}=await db.query('SELECT pdf,content_hash FROM trials_map_documents WHERE id=$1',[job.document_id]);
  if (!rows.length) throw Error('PDF archiviato non disponibile.');
  built={pdf:Buffer.from(rows[0].pdf),contentHash:rows[0].content_hash};
 } else {
  built=await build(db,job.data.profile);
  if (job.data.only_changed && job.data.previous_hash===built.contentHash) return null;
  const archived=await archiveMap(db,job.data.profile,built);
  await db.query('UPDATE trials_mail_jobs SET document_id=$1 WHERE id=$2',[archived.id,job.id]);
 }
 return {contentHash:built.contentHash,parts:splitPdfAttachments([{filename:'mappa_studi_A3.pdf',content:built.pdf,contentType:'application/pdf'}])};
}
export async function processJob(db,job,{transport,env,secret,build=buildMap}){
 const data=job.data;
 if(!transport||!validPublicOrigin(env.PUBLIC_BASE_URL))throw Error('Configurare SMTP e PUBLIC_BASE_URL HTTPS prima degli invii.');
 const prepared = data.maps ? await prepareJobMaps(db,job) : await prepareLegacyMap(db,job,build);
 if (!prepared) {
  await db.query("UPDATE trials_mail_jobs SET status='unchanged',finished_at=now() WHERE id=$1",[job.id]);
  return;
 }

 const totalParts=prepared.parts.length;
 for(const recipient of data.recipients){
  await db.query('INSERT INTO trials_mail_deliveries(job_id,email,total_parts) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',[job.id,recipient.email,totalParts]);
 }
 const {rows:deliveries}=await db.query('SELECT * FROM trials_mail_deliveries WHERE job_id=$1 ORDER BY email',[job.id]);
 await transport.verify();
 for(const delivery of deliveries){
  if(delivery.status==='ready')await deliverParts(db,job,delivery,prepared.parts,{transport,env,secret});
 }
 const {rows:outcomes}=await db.query('SELECT status,count(*)::int AS n,bool_or(sent_parts>0) AS sent_any FROM trials_mail_deliveries WHERE job_id=$1 GROUP BY status',[job.id]);
 const counts=Object.fromEntries(outcomes.map(row=>[row.status,row.n]));
 const incomplete=outcomes.some(row=>row.sent_any&&row.status!=='sent');
 const status=counts.uncertain?'uncertain':counts.failed||counts.ready||counts.sending||incomplete?'partial':counts.sent?'sent':'suppressed';
 await db.query('UPDATE trials_mail_jobs SET status=$2,finished_at=now() WHERE id=$1',[job.id,status]);
 if(job.schedule_id&&status==='sent'){
  await db.query(`UPDATE trials_admin_records SET data=jsonb_set(data,'{last_hash}',to_jsonb($2::text))
   WHERE id=$1 AND kind='schedule' AND data->>'list_id'=$3
   AND data->'map_keys' IS NOT DISTINCT FROM $4::jsonb AND data->>'profile_id' IS NOT DISTINCT FROM $5::text`,
  [job.schedule_id,prepared.contentHash,data.list_id,data.map_keys?JSON.stringify(data.map_keys):null,data.profile_id??null]);
 }
 if (data.maps) await db.query('DELETE FROM trials_mail_job_maps WHERE job_id=$1',[job.id]);
}
async function deliverParts(db,job,delivery,parts,{transport,env,secret}){
 const address=delivery.email,total=parts.length;
 const origin=validPublicOrigin(env.PUBLIC_BASE_URL);
 const link=`${origin}/mail/unsubscribe?email=${encodeURIComponent(address)}&token=${unsubscribeToken(secret,address)}`;
 for(let index=delivery.sent_parts;index<total;index++){
  const blocked=await db.query('SELECT email FROM trials_mail_suppressions WHERE email=$1',[address]);
  if(blocked.rows.length){
   await db.query("UPDATE trials_mail_deliveries SET status='suppressed',updated_at=now() WHERE job_id=$1 AND email=$2",[job.id,address]);
   return;
  }
  const part=index+1;
  const messageId=`<${job.id}.${digest(secret,address).slice(0,20)}.${part}@${new URL(origin).hostname}>`;
  const claimed=await db.query(`UPDATE trials_mail_deliveries SET status='sending',message_id=$3,updated_at=now()
   WHERE job_id=$1 AND email=$2 AND status='ready' AND sent_parts=$4 RETURNING email`,[job.id,address,messageId,index]);
  if(!claimed.rows.length)return;
  const subject=total>1?`${job.data.subject} (${part}/${total})`:job.data.subject;
  const partNotice=total>1?`\n\nParte ${part} di ${total}.`:'';
  try {
   const sent=await transport.sendMail({
    from:env.SMTP_FROM,to:address,subject,
    text:`${job.data.message}${partNotice}\n\nMappe generate dai dati del catalogo TRIALS al momento della preparazione. Verificare i criteri completi nella scheda studio.\n\nPer non ricevere altri invii: ${link}`,
    messageId,headers:{'List-Unsubscribe':`<${link}>`},attachments:parts[index]
   });
   if(!sent.accepted?.length)throw Object.assign(Error('Destinatario non accettato.'),{command:'RCPT TO',responseCode:550});
  } catch(error) {
   const rejected=/^RCPT/i.test(error.command||'')&&[550,551,553].includes(Number(error.responseCode));
   const uncertain=!error.command||/DATA/i.test(error.command);
   const hint=rejected?'Indirizzo rifiutato dal server SMTP.':uncertain?'Esito incerto: verifica sul server di posta prima di ripetere.':'Invio non riuscito prima della consegna.';
   await db.query('UPDATE trials_mail_deliveries SET status=$3,error=$4,updated_at=now() WHERE job_id=$1 AND email=$2',[job.id,address,uncertain?'uncertain':'failed',`Parte ${part}/${total}. ${hint}`]);
   if(rejected)await db.query("INSERT INTO trials_mail_suppressions(email,reason) VALUES ($1,'rifiutato SMTP') ON CONFLICT DO NOTHING",[address]);
   return;
  }
  await db.query('UPDATE trials_mail_deliveries SET status=$3,sent_parts=$4,error=NULL,updated_at=now() WHERE job_id=$1 AND email=$2',[job.id,address,part===total?'sent':'ready',part]);
 }
}
export function startMailWorker(pool,options){let busy=false,recovered=false,presetsReady=false,stopped=false;
 async function tick(){if(busy||stopped)return;busy=true;let client,locked=false;
  try{client=await pool.connect();locked=(await client.query('SELECT pg_try_advisory_lock(824713602) AS locked')).rows[0].locked;if(!locked)return;
   if(!recovered){await client.query("UPDATE trials_mail_deliveries SET status='uncertain',error='Processo interrotto durante invio: verificare sul server di posta.',updated_at=now() WHERE status='sending'");await client.query("UPDATE trials_mail_jobs SET status='queued' WHERE status='processing'");recovered=true;}
   if (!presetsReady) {
    try { await refreshPresetMaps(pool,{onlyMissing:true}); presetsReady=true; }
    catch (error) { console.warn('Generazione delle mappe predefinite non riuscita.',error.code||error.message); }
   }
   const runtime=options.resolveMail?{...options,...await options.resolveMail()}:options;
   if(runtime.transport&&validPublicOrigin(runtime.env.PUBLIC_BASE_URL)){
    await client.query('BEGIN');
    try {const schedules=await client.query("SELECT * FROM trials_admin_records WHERE kind='schedule' AND data->>'enabled'='true' AND (data->>'next_run')::timestamptz<=now() FOR UPDATE");
     if(schedules.rows.length){
      const records=await readRecords(client);
      for(const schedule of schedules.rows){
       const data=schedule.data;
       const list=records.find(record=>record.kind==='list'&&record.id===data.list_id);
       const profileRecord=records.find(record=>record.kind==='profile'&&record.id===data.profile_id);
       let maps,error;
       try {
        if(!list)throw Error('Mailing list non disponibile.');
        if(data.map_keys)maps=resolveMapSelection(data.map_keys,records);
        else if(!profileRecord)throw Error('Profilo mappa non disponibile.');
       } catch(reason) { error=reason.message; }
       const payload={...data,maps,profile:profileRecord?.data,recipients:list?.data.recipients.filter(r=>r.active),previous_hash:data.last_hash};
       await client.query(`INSERT INTO trials_mail_jobs(id,schedule_id,slot,data,status,error,finished_at)
        VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $6::text IS NULL THEN NULL ELSE now() END) ON CONFLICT(schedule_id,slot) DO NOTHING`,[
        randomUUID(),schedule.id,data.next_run,payload,error?'failed':'queued',error??null
       ]);
       data.next_run=nextRun(data.recurrence,new Date(),data.anchor).toISOString();
       await client.query('UPDATE trials_admin_records SET data=$2,version=version+1,updated_at=now() WHERE id=$1',[schedule.id,data]);
      }
     }

     await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK');throw error;}
    const jobs=await client.query("UPDATE trials_mail_jobs SET status='processing' WHERE id IN (SELECT id FROM trials_mail_jobs WHERE status='queued' ORDER BY created_at LIMIT 3) RETURNING *");
    for (const job of jobs.rows) {
     try { await processJob(pool,job,runtime); }
     catch (error) {
      const hint=error.code==='MAP_SNAPSHOT_RETIRED' ? error.message : error.code ? 'Operazione non riuscita. Riprova dopo aver verificato il servizio.' : 'Operazione non riuscita: controlla la selezione delle mappe e il mittente.';
      const {rows:interrupted}=await pool.query("UPDATE trials_mail_deliveries SET status='uncertain',error='Invio interrotto. Verifica l’ultima parte nella posta inviata.',updated_at=now() WHERE job_id=$1 AND status='sending' RETURNING email",[job.id]);
      await pool.query("UPDATE trials_mail_jobs SET status=$2,error=$3,finished_at=now() WHERE id=$1 AND status='processing'",[job.id,interrupted.length?'uncertain':'failed',hint]);
      await pool.query('DELETE FROM trials_mail_job_maps WHERE job_id=$1',[job.id]);
     }
    }
   }
   await client.query("DELETE FROM trials_page_views WHERE at<now()-interval '90 days'; DELETE FROM trials_admin_sessions WHERE expires_at<now(); DELETE FROM trials_mail_jobs WHERE created_at<now()-interval '90 days'; DELETE FROM trials_map_documents WHERE created_at<now()-interval '90 days' AND id NOT IN (SELECT document_id FROM trials_mail_jobs WHERE document_id IS NOT NULL)");
  }catch(error){console.warn('Area riservata: coda temporaneamente non disponibile.',error.code||'WORKER_ERROR');}
  finally{if(locked)await client.query('SELECT pg_advisory_unlock(824713602)').catch(()=>{});client?.release();busy=false;}
 }
 const timer=setInterval(tick,60000);timer.unref();tick();return {tick,stop(){stopped=true;clearInterval(timer);}};
}

import nodemailer from 'nodemailer';
import {createHash,randomUUID} from 'node:crypto';
import {jsPDF} from 'jspdf';
import '../public/js/study-eligibility.js';
import '../public/js/study-map.js';
import {SEARCH_SQL} from './study-reads.js';
import {digest,email,nextRun} from './admin-core.js';

export function mailTransport(env){if(!env.SMTP_HOST||!env.SMTP_FROM) return null;const port=Number(env.SMTP_PORT||587);if(![465,587,2525,25].includes(port))throw Error('Porta SMTP non valida.');email(env.SMTP_FROM);return nodemailer.createTransport({host:env.SMTP_HOST,port,secure:port===465,requireTLS:port!==465,auth:env.SMTP_USER?{user:env.SMTP_USER,pass:env.SMTP_PASSWORD}:undefined,connectionTimeout:15000,greetingTimeout:15000,socketTimeout:45000,disableFileAccess:true,disableUrlAccess:true,tls:{minVersion:'TLSv1.2'}});}
export async function buildMap(db,filters){const {rows}=await db.query(SEARCH_SQL);const model=globalThis.TrialsStudyMap.createModel(rows,filters,globalThis.TrialsEligibility);if(!model.count)throw Error('Nessuno studio nella selezione: PDF non generato.');const contentHash=createHash('sha256').update(JSON.stringify(model)).digest('hex');const doc=globalThis.TrialsStudyMap.createPdf(model,{jsPDF,showSubtitles:true});return {pdf:Buffer.from(doc.output('arraybuffer')),contentHash,info:{...doc.mapPrintInfo,studies:model.count}};}
export async function archiveMap(db,filters,built){const id=randomUUID();await db.query('INSERT INTO trials_map_documents(id,name,filters,content_hash,pdf,print_info) VALUES ($1,$2,$3,$4,$5,$6)',[id,filters.name,filters,built.contentHash,built.pdf,built.info]);return {id,name:filters.name,print_info:built.info};}
export function unsubscribeToken(secret,address){return digest(secret,'unsubscribe:'+address);}
export function validPublicOrigin(value){try{const u=new URL(value);return u.protocol==='https:'&&u.pathname==='/'&&!u.username&&!u.password&&!u.search&&!u.hash?u.origin:null;}catch{return null;}}
export async function processJob(db,job,{transport,env,secret,build=buildMap}){
 const data=job.data;
 if(!transport||!validPublicOrigin(env.PUBLIC_BASE_URL))throw Error('Configurare SMTP e PUBLIC_BASE_URL HTTPS prima degli invii.');
 let documentId=job.document_id,built;
 if(documentId){const r=await db.query('SELECT pdf,content_hash FROM trials_map_documents WHERE id=$1',[documentId]);if(!r.rows.length)throw Error('PDF archiviato non disponibile.');built={pdf:r.rows[0].pdf,contentHash:r.rows[0].content_hash};}
 else {built=await build(db,data.profile);if(data.only_changed&&data.previous_hash===built.contentHash){await db.query("UPDATE trials_mail_jobs SET status='unchanged',finished_at=now() WHERE id=$1",[job.id]);return;}
  documentId=(await archiveMap(db,data.profile,built)).id;await db.query('UPDATE trials_mail_jobs SET document_id=$1 WHERE id=$2',[documentId,job.id]);}
 for(const r of data.recipients)await db.query('INSERT INTO trials_mail_deliveries(job_id,email) VALUES ($1,$2) ON CONFLICT DO NOTHING',[job.id,r.email]);
 const deliveries=await db.query('SELECT d.* FROM trials_mail_deliveries d WHERE job_id=$1 ORDER BY email',[job.id]);
 // Verification happens before marking any recipient as possibly delivered.
 await transport.verify();
 for(const row of deliveries.rows){if(row.status!=='ready')continue;const suppressed=await db.query('SELECT email FROM trials_mail_suppressions WHERE email=$1',[row.email]);if(suppressed.rows.length){await db.query("UPDATE trials_mail_deliveries SET status='suppressed',updated_at=now() WHERE job_id=$1 AND email=$2",[job.id,row.email]);continue;}
  const messageId=`<${job.id}.${digest(secret,row.email).slice(0,20)}@${new URL(env.PUBLIC_BASE_URL).hostname}>`;
  const claimed=await db.query("UPDATE trials_mail_deliveries SET status='sending',message_id=$3,updated_at=now() WHERE job_id=$1 AND email=$2 AND status='ready' RETURNING email",[job.id,row.email,messageId]);if(!claimed.rows.length)continue;
  const link=`${validPublicOrigin(env.PUBLIC_BASE_URL)}/mail/unsubscribe?email=${encodeURIComponent(row.email)}&token=${unsubscribeToken(secret,row.email)}`;
  try {const sent=await transport.sendMail({from:env.SMTP_FROM,to:row.email,subject:data.subject,text:`${data.message}\n\nMappa generata dai dati attuali del catalogo TRIALS. Verificare i criteri completi nella scheda studio.\n\nPer non ricevere altri invii: ${link}`,messageId,headers:{'List-Unsubscribe':`<${link}>`},attachments:[{filename:'mappa_studi_A3.pdf',content:built.pdf,contentType:'application/pdf'}]});
   if(!sent.accepted?.length)throw Object.assign(Error('Destinatario non accettato.'),{responseCode:550});
   await db.query("UPDATE trials_mail_deliveries SET status='sent',error=NULL,updated_at=now() WHERE job_id=$1 AND email=$2",[job.id,row.email]);
  }catch(error){const rejected=[550,551,553].includes(Number(error.responseCode));const uncertain=!rejected&&(!error.command||/DATA/i.test(error.command));await db.query('UPDATE trials_mail_deliveries SET status=$3,error=$4,updated_at=now() WHERE job_id=$1 AND email=$2',[job.id,row.email,uncertain?'uncertain':'failed',rejected?'Indirizzo rifiutato dal server SMTP.':uncertain?'Esito incerto: verificare sul server di posta prima di ripetere.':'Invio non riuscito prima della consegna.']);if(rejected)await db.query("INSERT INTO trials_mail_suppressions(email,reason) VALUES ($1,'rifiutato SMTP') ON CONFLICT DO NOTHING",[row.email]);}
 }
 const result=await db.query('SELECT status,count(*)::int AS n FROM trials_mail_deliveries WHERE job_id=$1 GROUP BY status',[job.id]);const counts=Object.fromEntries(result.rows.map(r=>[r.status,r.n]));const status=counts.uncertain?'uncertain':counts.failed||counts.ready||counts.sending?'partial':counts.sent?'sent':'suppressed';
 await db.query('UPDATE trials_mail_jobs SET status=$2,finished_at=now() WHERE id=$1',[job.id,status]);
 if(job.schedule_id&&status==='sent')await db.query("UPDATE trials_admin_records SET data=jsonb_set(data,'{last_hash}',to_jsonb($2::text)) WHERE id=$1 AND kind='schedule'",[job.schedule_id,built.contentHash]);
}
export function startMailWorker(pool,options){let busy=false,recovered=false,stopped=false;
 async function tick(){if(busy||stopped)return;busy=true;let client,locked=false;
  try{client=await pool.connect();locked=(await client.query('SELECT pg_try_advisory_lock(824713602) AS locked')).rows[0].locked;if(!locked)return;
   if(!recovered){await client.query("UPDATE trials_mail_deliveries SET status='uncertain',error='Processo interrotto durante invio: verificare sul server di posta.',updated_at=now() WHERE status='sending'");await client.query("UPDATE trials_mail_jobs SET status='queued' WHERE status='processing'");recovered=true;}
   const runtime=options.resolveMail?{...options,...await options.resolveMail()}:options;
   if(runtime.transport&&validPublicOrigin(runtime.env.PUBLIC_BASE_URL)){
    await client.query('BEGIN');
    try {const schedules=await client.query("SELECT * FROM trials_admin_records WHERE kind='schedule' AND data->>'enabled'='true' AND (data->>'next_run')::timestamptz<=now() FOR UPDATE");
     for(const schedule of schedules.rows){const d=schedule.data;const records=await client.query('SELECT id,kind,data FROM trials_admin_records WHERE id=ANY($1::uuid[])',[[d.profile_id,d.list_id]]);const p=records.rows.find(r=>r.id===d.profile_id&&r.kind==='profile'),l=records.rows.find(r=>r.id===d.list_id&&r.kind==='list');if(p&&l){const data={...d,profile:p.data,recipients:l.data.recipients.filter(r=>r.active),previous_hash:d.last_hash};await client.query('INSERT INTO trials_mail_jobs(id,schedule_id,slot,data) VALUES ($1,$2,$3,$4) ON CONFLICT(schedule_id,slot) DO NOTHING',[randomUUID(),schedule.id,d.next_run,data]);}d.next_run=nextRun(d.recurrence,new Date(),d.anchor).toISOString();await client.query('UPDATE trials_admin_records SET data=$2,version=version+1,updated_at=now() WHERE id=$1',[schedule.id,d]);}
     await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK');throw error;}
    const jobs=await client.query("UPDATE trials_mail_jobs SET status='processing' WHERE id IN (SELECT id FROM trials_mail_jobs WHERE status='queued' ORDER BY created_at LIMIT 3) RETURNING *");
    for(const job of jobs.rows){try{await processJob(pool,job,runtime);}catch{await pool.query("UPDATE trials_mail_jobs SET status='failed',error='Operazione non riuscita: verificare configurazione SMTP e profilo mappa.',finished_at=now() WHERE id=$1",[job.id]);}}
   }
   await client.query("DELETE FROM trials_page_views WHERE at<now()-interval '90 days'; DELETE FROM trials_admin_sessions WHERE expires_at<now(); DELETE FROM trials_mail_jobs WHERE created_at<now()-interval '90 days'; DELETE FROM trials_map_documents WHERE created_at<now()-interval '90 days' AND id NOT IN (SELECT document_id FROM trials_mail_jobs WHERE document_id IS NOT NULL)");
  }catch(error){console.warn('Area riservata: coda temporaneamente non disponibile.',error.code||'WORKER_ERROR');}
  finally{if(locked)await client.query('SELECT pg_advisory_unlock(824713602)').catch(()=>{});client?.release();busy=false;}
 }
 const timer=setInterval(tick,60000);timer.unref();tick();return {tick,stop(){stopped=true;clearInterval(timer);}};
}

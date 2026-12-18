document.addEventListener('DOMContentLoaded',()=>{
 'use strict';
 const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const date=v=>v?new Date(v).toLocaleString('it-IT',{timeZone:'Europe/Rome'}):'—';
 let csrf='',state={records:[]},listDraft=[],listEdit=null,scheduleEdit=null,profileEdit=null,pendingSend=null;
 const notice=(message,error=false)=>{$('adminNotice').textContent=message;$('adminNotice').className='mb-4 '+(error?'text-red-700':'text-emerald-800');};
 async function api(url,options={}){const response=await fetch('/api/admin'+url,{...options,headers:{'Content-Type':'application/json','x-admin-csrf':csrf,...options.headers}});const data=await response.json();if(!response.ok){if(response.status===401){$('adminPanel').classList.add('hidden');$('adminLogin').classList.remove('hidden');$('adminLogout').classList.add('hidden');}throw Error(data.error||'Operazione non riuscita.');}return data;}
 async function run(fn){try{await fn();}catch(e){notice(e.message,true);}}
 const records=kind=>state.records.filter(r=>r.kind===kind);
 const field=(label,name,value='',type='text')=>`<label class="field" for="a_${name}">${esc(label)}</label><input id="a_${name}" name="${name}" type="${type}" value="${esc(value)}" required>`;
 const choices=(name,values,selected)=>`<div class="choices">${values.map(v=>`<label><input type="checkbox" name="${name}" value="${esc(v)}" ${selected.includes(v)?'checked':''}>${esc(v||'Tutti i sottotipi')}</label>`).join('')}</div>`;
 const select=(label,name,items,value)=>`<label class="field" for="a_${name}">${esc(label)}</label><select id="a_${name}" name="${name}" required><option value="">Seleziona…</option>${items.map(r=>`<option value="${esc(r.id)}" ${r.id===value?'selected':''}>${esc(r.data.name)}</option>`).join('')}</select>`;
 const selected=(form,name)=>[...new FormData(form).getAll(name)];
 const buttons='<button class="primary" type="submit">Salva</button> <button class="secondary" type="button" data-action="new">Nuovo</button>';
 async function save(kind,data,editing){const id=editing?.id||crypto.randomUUID();await api('/records/'+id,{method:'PUT',body:JSON.stringify({kind,data,version:editing?.version||0})});await load();notice('Modifiche salvate.');}
 function profileForm(record=null){profileEdit=record;const p=record?.data||{name:'',area:'Mammella',specifics:[''],settings:['Metastatico','Adiuvante','Neo-adiuvante'],types:state.types};const form=$('adminProfileForm');form.innerHTML=field('Nome del profilo','profile_name',p.name)+`<label class="field" for="a_area">Area clinica</label><select name="area" id="a_area">${state.areas.map(a=>`<option ${a===p.area?'selected':''}>${esc(a)}</option>`).join('')}</select><label class="field">Sottotipi</label><div id="a_subtypes"></div><label class="field">Setting</label><div id="a_settings"></div><label class="field">Tipologie</label>${choices('types',state.types,p.types)}${buttons}<button type="button" data-action="generate" class="secondary">Genera e scarica PDF</button><p class="text-sm text-slate-500 mt-3">La mappa usa il catalogo aggiornato e i filtri scelti. Esclude gli studi con arruolamento terminato; generare il PDF non invia email.</p>`;
  const update=()=>{$('a_subtypes').innerHTML=choices('specifics',['',...(state.subtypes[form.elements.area.value]||[])],form.elements.area.value===p.area?p.specifics:['']);$('a_settings').innerHTML=choices('settings',state.settings.filter(s=>form.elements.area.value!=='Mammella'||s!=='Localmente Avanzato'),p.settings);};form.elements.area.onchange=update;update();
 }
 function readProfile(){const form=$('adminProfileForm');return {name:form.elements.profile_name.value,area:form.elements.area.value,specifics:selected(form,'specifics'),settings:selected(form,'settings'),types:selected(form,'types')};}
 const blankRecipient=()=>({name:'',email:'',active:true});
 function padRecipients(){while(listDraft.length<10)listDraft.push(blankRecipient());}
 function renderRecipients(){
  $('a_recipientRows').innerHTML=listDraft.map((r,i)=>`<tr><th scope="row">${i+1}</th><td><input aria-label="Email destinatario ${i+1}" type="email" data-recipient="${i}" data-key="email" maxlength="254" value="${esc(r.email)}" placeholder="nome@dominio.it"></td><td><input aria-label="Nome destinatario ${i+1} (facoltativo)" data-recipient="${i}" data-key="name" maxlength="100" value="${esc(r.name)}"></td><td><input aria-label="Attivo destinatario ${i+1}" type="checkbox" data-recipient="${i}" data-key="active" ${r.active?'checked':''}></td><td><button type="button" class="danger" data-remove-recipient="${i}" aria-label="Rimuovi destinatario ${i+1}"><i class="fas fa-trash-alt"></i></button></td></tr>`).join('');
  $('adminListForm').querySelector('[data-action="add-recipient"]').disabled=listDraft.length>=500;
 }
 function listForm(record=null){
  listEdit=record;listDraft=structuredClone(record?.data.recipients||[]);padRecipients();
  $('adminListForm').innerHTML=field('Nome lista','list_name',record?.data.name||'')+'<p class="text-sm text-slate-500 mt-3 mb-2">Un indirizzo per campo. I campi vuoti non vengono salvati.</p><div class="overflow-x-auto"><table><thead><tr><th>N.</th><th>Email</th><th>Nome (facoltativo)</th><th>Attivo</th><th></th></tr></thead><tbody id="a_recipientRows"></tbody></table></div><button type="button" data-action="add-recipient" class="secondary"><i class="fas fa-plus mr-1" aria-hidden="true"></i>Aggiungi campo email</button><br>'+buttons;
  renderRecipients();
 }
 const scheduleSelections=data=>data.map_keys|| (data.profile_id?['profile:'+data.profile_id]:[]);
 function renderMapPicker(checked){
  const picker=$('adminMapPicker');
  if(!picker)return;
  const option=(key,label,accessibleLabel=label)=>`<label class="flex items-start gap-2 py-1"><input type="checkbox" name="map_keys" class="mt-1" aria-label="${esc(accessibleLabel)}" value="${esc(key)}" ${checked.includes(key)?'checked':''}><span>${esc(label)}</span></label>`;
  const groups=state.areas.map(area=>{
   const options=state.preset_maps.filter(map=>map.area===area);
   return `<div class="rounded-lg border border-slate-200 p-3"><p class="font-semibold mb-1">${esc(area)}</p>${options.map(map=>option(map.key,map.label,map.name)).join('')}</div>`;
  });
  const custom=records('profile').map(record=>option('profile:'+record.id,record.data.name)).join('');
  picker.innerHTML=`<div class="grid sm:grid-cols-2 gap-2">${groups.join('')}</div>${custom?`<p class="font-semibold mt-3 mb-1">Mappe personalizzate</p>${custom}`:''}`;
 }
 function scheduleForm(record=null){
  scheduleEdit=record;
  const data=record?.data||{name:'',subject:'Mappe aggiornate degli studi clinici',message:'In allegato le mappe aggiornate degli studi clinici.',recurrence:{kind:'monthly',time:'09:00',weekday:1,monthday:1,days:7}};
  const rule=data.recurrence;
  $('adminScheduleForm').innerHTML=select('Mailing list','list_id',records('list'),data.list_id)+`
   <fieldset class="mt-4"><legend class="font-semibold mb-2">Mappe da allegare</legend><div id="adminMapPicker"></div><p class="text-sm text-slate-500 mt-2">Le selezioni più grandi vengono inviate in più email numerate.</p></fieldset>
   ${field('Oggetto email','subject',data.subject)}
   <label class="field" for="a_message">Testo email</label><textarea name="message" id="a_message" rows="4" required maxlength="4000">${esc(data.message)}</textarea>
   <button type="button" data-action="send-list" class="primary">Invia ora alla lista</button>
   <label class="field" for="a_testEmail">Indirizzo per invio di prova</label><input id="a_testEmail" name="test_email" type="email" placeholder="nome@dominio.it">
   <button type="button" data-action="test-send" class="secondary">Invia prova a questo indirizzo</button>
   <hr class="my-5"><h3 class="font-bold">Invio programmato</h3>
   ${field('Nome programmazione','schedule_name',data.name)}
   <label class="field" for="a_kind">Periodicità</label><select id="a_kind" name="kind">${[['weekly','Settimanale'],['fortnightly','Ogni due settimane'],['monthly','Mensile'],['days','Ogni N giorni']].map(([value,label])=>`<option value="${value}" ${value===rule.kind?'selected':''}>${label}</option>`).join('')}</select>
   <div id="a_recurrenceFields"></div>${field('Ora (Europe/Rome)','time',rule.time,'time')}
   <div class="choices mt-4"><label><input name="enabled" type="checkbox" ${data.enabled?'checked':''}>Invio periodico attivo</label><label><input name="only_changed" type="checkbox" ${data.only_changed?'checked':''}>Invia solo se le mappe sono cambiate</label></div>
   <p class="text-sm text-slate-500 mt-3">In un mese più corto, l’invio mensile avviene l’ultimo giorno.</p>${buttons}`;
  const form=$('adminScheduleForm');
  const update=()=>{
   const kind=form.elements.kind.value;
   if(kind==='monthly')$('a_recurrenceFields').innerHTML=field('Giorno del mese (1–31)','monthday',rule.monthday,'number');
   else if(kind==='days')$('a_recurrenceFields').innerHTML=field('Intervallo in giorni (1–365)','days',rule.days,'number');
   else $('a_recurrenceFields').innerHTML=`<label class="field" for="a_weekday">Giorno</label><select id="a_weekday" name="weekday">${['Domenica','Lunedì','Martedì','Mercoledì','Giovedì','Venerdì','Sabato'].map((value,index)=>`<option value="${index}" ${index===rule.weekday?'selected':''}>${value}</option>`).join('')}</select>`;
  };
  form.elements.kind.onchange=update;
  update();
  renderMapPicker(scheduleSelections(data));
 }
 function readSchedule(){
  const data=new FormData($('adminScheduleForm'));
  return {name:data.get('schedule_name'),map_keys:data.getAll('map_keys'),list_id:data.get('list_id'),subject:data.get('subject'),message:data.get('message'),enabled:data.has('enabled'),only_changed:data.has('only_changed'),recurrence:{kind:data.get('kind'),time:data.get('time'),weekday:Number(data.get('weekday')??1),monthday:Number(data.get('monthday')??1),days:Number(data.get('days')??7)}};
 }
 function renderPresetMaps(){
  $('adminPresetMaps').innerHTML=state.areas.map(area=>`<div class="rounded-lg border border-slate-200 p-4"><h3 class="font-bold">${esc(area)}</h3>${state.preset_maps.filter(map=>map.area===area).map(map=>`<div class="mt-3"><p class="font-semibold text-sm">${esc(map.label)}</p>${map.refreshed_at?`<p class="text-xs text-slate-500">${map.print_info.studies} ${map.print_info.studies===1?'studio':'studi'} · ${map.print_info.pages===2?'2 pagine':'1 pagina'} · ${date(map.refreshed_at)}</p><a class="text-sm text-emerald-700 underline" href="/api/admin/maps/presets/${encodeURIComponent(map.key)}.pdf" aria-label="Scarica ${esc(map.name)}">Scarica PDF</a>`:'<p class="text-sm text-slate-500">In attesa di generazione</p>'}</div>`).join('')}</div>`).join('');
 }
 const labels={queued:'In coda',processing:'In preparazione',sent:'Consegnato al server',partial:'Parziale',failed:'Non riuscito',uncertain:'Da verificare',suppressed:'Destinatario escluso',unchanged:'Mappa invariata',ready:'In attesa',sending:'Invio in corso'};
 function render(){
  renderPresetMaps();
  for(const [kind,id] of [['profile','adminProfiles'],['list','adminLists'],['schedule','adminSchedules']])$(id).innerHTML=records(kind).map(r=>`<div class="admin-entry"><strong>${esc(r.data.name)}</strong>${kind==='list'?`<p>${r.data.recipients.filter(x=>x.active).length} destinatari attivi</p>`:kind==='schedule'?`<p>${r.data.enabled?'Attivo':'In pausa'} · Prossimo: ${date(r.data.next_run)} (ora italiana)</p>`:`<p>${esc(r.data.area)} · ${esc(r.data.settings.join(', '))}</p>`}<button class="secondary" data-edit="${r.id}">Modifica</button>${kind==='schedule'?`<button class="secondary" data-toggle="${r.id}">${r.data.enabled?'Metti in pausa':'Attiva'}</button>`:''}<button class="danger" data-delete="${r.id}">Elimina</button></div>`).join('')||'<p>Nessuna voce salvata.</p>';
  $('adminDocuments').innerHTML=state.documents.map(d=>`<div class="admin-entry"><strong>${esc(d.name)}</strong><p>${date(d.created_at)} · ${d.print_info.studies} studi · A3, ${d.print_info.pages===2?'2 pagine':'1 pagina'}</p><a class="text-emerald-700 underline" href="/api/admin/maps/${d.id}.pdf">Scarica PDF</a></div>`).join('')||'Nessun PDF generato.';
  $('adminJobs').innerHTML=state.jobs.map(j=>`<details class="admin-entry"><summary>${esc(j.subject)} · ${esc(labels[j.status]||j.status)} · ${date(j.created_at)}</summary><p>${esc(j.error||'')}</p>${state.deliveries.filter(d=>d.job_id===j.id).map(d=>`<p>${esc(d.email)} — ${esc(labels[d.status]||d.status)} ${d.total_parts>1?`· ${d.sent_parts}/${d.total_parts} email`:''} ${esc(d.error||'')}</p>`).join('')}</details>`).join('')||'Nessun invio.';
  $('adminSuppressions').innerHTML=state.suppressions.map(r=>`<p>${esc(r.email)} — ${esc(r.reason)}</p>`).join('')||'Nessun indirizzo escluso.';
  if(!$('gmailAddress').value)$('gmailAddress').value=state.sender||'';
  $('adminMailStatus').textContent=state.mail_ready?'Mittente configurato: '+state.sender:'Invii disattivati: configura Gmail qui sotto. Il server deve avere PUBLIC_BASE_URL impostato.';
  $('adminProxyNotice').textContent=state.proxy_configured?'':'Se il sito è dietro un proxy, configurare TRUST_PROXY prima di interpretare gli IP distinti.';
 }
 async function load(){
  const form=$('adminScheduleForm');
  const checked=selected(form,'map_keys');
  state=await api('/state');
  render();
  const list=form.elements.list_id;
  if(list){
   const value=list.value;
   list.innerHTML='<option value="">Seleziona…</option>'+records('list').map(record=>`<option value="${esc(record.id)}">${esc(record.data.name)}</option>`).join('');
   list.value=value;
   renderMapPicker(checked);
  }
 }
 async function loadStats(){const data=await api('/stats?days='+$('adminDays').value);$('adminStats').innerHTML=`<div class="grid sm:grid-cols-3 gap-3">${[['Visualizzazioni',data.views],['Visite',data.visits],['IP distinti',data.distinct_ips]].map(([label,n])=>`<div class="p-4 rounded-xl bg-emerald-50"><div class="text-3xl font-bold text-teal-900">${n}</div><div>${label}</div></div>`).join('')}</div><p class="text-sm text-slate-500 mt-3">Raccolta attiva dal ${date(data.started_at)}</p><table class="mt-4"><thead><tr><th>Giorno</th><th>Visualizzazioni</th><th>Visite</th><th>IP distinti</th></tr></thead><tbody>${data.daily.map(r=>`<tr><td>${new Date(r.day).toLocaleDateString('it-IT',{timeZone:'Europe/Rome'})}</td><td>${r.views}</td><td>${r.visits}</td><td>${r.distinct_ips}</td></tr>`).join('')}</tbody></table>`;}
 function tab(name){if(name!=='security')resetCredentialForm();document.querySelectorAll('[data-section]').forEach(s=>s.classList.toggle('hidden',s.dataset.section!==name));document.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-current',b.dataset.tab===name?'page':'false'));}
 async function open(){$('adminForgot').classList.add('hidden');resetCredentialForm();await load();profileForm();listForm();scheduleForm();await loadStats();$('adminLogin').classList.add('hidden');$('adminPanel').classList.remove('hidden');$('adminLogout').classList.remove('hidden');tab('stats');notice('');}
 $('adminGmailForm').onsubmit=e=>{e.preventDefault();run(async()=>{try{await api('/gmail',{method:'PUT',body:JSON.stringify({address:$('gmailAddress').value,app_password:$('gmailPassword').value})});await load();notice('Mittente Gmail verificato e salvato. Nessuna email inviata.');}finally{$('gmailPassword').value='';}});};

 let credentialMode='setup';
 function resetCredentialForm(){const form=$('adminCredentialForm');form.reset();form.classList.add('hidden');$('adminGuestCredentialHost').append(form);}
 function credentialForm(mode){
  credentialMode=mode;const form=$('adminCredentialForm'),signedIn=mode==='change'||mode==='code';resetCredentialForm();
  $(signedIn?'adminSecurityCredentialHost':'adminGuestCredentialHost').append(form);form.classList.remove('hidden');
  $('credentialTitle').textContent={setup:'Prima configurazione',recover:'Recupera accesso',change:'Cambia password',code:'Imposta o cambia codice di recupero'}[mode];
  const fields={setupField:mode==='setup',currentPasswordField:signedIn,currentRecoveryField:mode==='recover',newPasswordFields:mode!=='code',newRecoveryFields:mode!=='change'};
  for(const [id,visible] of Object.entries(fields)){$(id).classList.toggle('hidden',!visible);$(id).querySelectorAll('input').forEach(input=>{input.disabled=!visible;input.required=visible;});}
  $('adminLogin').classList.add('hidden');$('adminForgot').classList.add('hidden');$('cancelCredentials').classList.toggle('hidden',mode==='setup');
 }
 $('adminChangePassword').onclick=()=>credentialForm('change');$('adminChangeRecovery').onclick=()=>credentialForm('code');$('adminForgot').onclick=()=>credentialForm('recover');
 $('cancelCredentials').onclick=()=>{resetCredentialForm();if(!csrf){$('adminLogin').classList.remove('hidden');$('adminForgot').classList.remove('hidden');}};
 $('adminCredentialForm').onsubmit=e=>{e.preventDefault();run(async()=>{
  const fields={setup_token:'setupToken',current_password:'currentPassword',current_recovery:'currentRecovery',password:'newAdminPassword',confirm_password:'confirmAdminPassword',recovery_code:'newRecovery',confirm_recovery:'confirmRecovery'};
  const body=Object.fromEntries(Object.entries(fields).filter(([,id])=>!$(id).disabled).map(([name,id])=>[name,$(id).value]));
  const mode=credentialMode;await api({setup:'/setup',recover:'/recover',change:'/credentials',code:'/recovery-code'}[mode],{method:'POST',body:JSON.stringify(body)});
  resetCredentialForm();$('adminPanel').classList.add('hidden');$('adminLogout').classList.add('hidden');$('adminLogin').classList.remove('hidden');csrf='';
  notice(mode==='code'?'Codice aggiornato. Accedi con la tua password.':'Password salvata. Accedi con la nuova password.');
  const s=await api('/session');$('adminForgot').classList.toggle('hidden',!s.recovery_available);
 });};
 $('adminLogin').onsubmit=e=>{e.preventDefault();run(async()=>{const r=await api('/login',{method:'POST',body:JSON.stringify({password:$('adminPassword').value})});$('adminPassword').value='';csrf=r.csrf;await open();});};
 $('adminLogout').onclick=()=>run(async()=>{await api('/logout',{method:'POST'});csrf='';resetCredentialForm();$('adminPanel').classList.add('hidden');$('adminPanel').querySelectorAll('input,textarea').forEach(e=>e.value='');$('adminLogin').classList.remove('hidden');$('adminLogout').classList.add('hidden');notice('Sessione terminata.');const s=await api('/session');$('adminForgot').classList.toggle('hidden',!s.recovery_available);});
 $('adminTabs').onclick=e=>{const b=e.target.closest('[data-tab]');if(b)tab(b.dataset.tab);};$('adminDays').onchange=()=>run(loadStats);$('adminRefresh').onclick=()=>run(load);$('adminSmtpTest').onclick=()=>run(async()=>{await api('/smtp-test',{method:'POST'});notice('Connessione SMTP verificata. Non è stata inviata alcuna email.');});
 $('adminProfileForm').onsubmit=e=>{e.preventDefault();run(async()=>{await save('profile',readProfile(),profileEdit);profileForm();});};
 $('adminProfileForm').onclick=e=>{const action=e.target.closest('[data-action]')?.dataset.action;if(action==='new')profileForm();if(action==='generate')run(async()=>{const r=await api('/maps',{method:'POST',body:JSON.stringify(readProfile())});await load();const a=document.createElement('a');a.href='/api/admin/maps/'+r.id+'.pdf';a.download='mappa_studi_A3.pdf';a.click();notice('PDF generato e disponibile nell’archivio.');});};
 $('adminListForm').onsubmit=e=>{e.preventDefault();run(async()=>{await save('list',{name:$('adminListForm').elements.list_name.value,recipients:listDraft.filter(r=>r.email.trim())},listEdit);listForm();scheduleForm();});};
 $('adminListForm').oninput=e=>{const i=e.target.dataset.recipient,key=e.target.dataset.key;if(i!==undefined)listDraft[Number(i)][key]=key==='active'?e.target.checked:e.target.value;};
 $('adminListForm').onclick=e=>{const action=e.target.closest('[data-action]')?.dataset.action;if(action==='new')listForm();if(action==='add-recipient'&&listDraft.length<500){listDraft.push(blankRecipient());renderRecipients();$('a_recipientRows').querySelector(`[data-recipient="${listDraft.length-1}"][data-key="email"]`).focus();}const remove=e.target.closest('[data-remove-recipient]');if(remove){listDraft.splice(Number(remove.dataset.removeRecipient),1);padRecipients();renderRecipients();}};
 $('adminScheduleForm').onsubmit=e=>{e.preventDefault();run(async()=>{await save('schedule',readSchedule(),scheduleEdit);scheduleForm();});};
 $('refreshPresetMaps').onclick=()=>run(async()=>{
  const button=$('refreshPresetMaps');button.disabled=true;
  try {const result=await api('/maps/presets/refresh',{method:'POST'});await load();notice(`${result.count} mappe per area aggiornate.`);}
  finally {button.disabled=false;}
 });
 $('adminScheduleForm').onclick=e=>{
  const button=e.target.closest('[data-action]');
  const action=button?.dataset.action;
  if(action==='new')scheduleForm();
  if(!['test-send','send-list'].includes(action))return;
  run(async()=>{
   const data=readSchedule();
   if(!data.map_keys.length)throw Error('Seleziona almeno una mappa da allegare.');
   const input={map_keys:data.map_keys,list_id:data.list_id,subject:data.subject,message:data.message};
   if(action==='test-send'){
    const email=$('adminScheduleForm').elements.test_email;
    if(!email.value)throw Error('Inserisci l’indirizzo per la prova.');
    if(!email.reportValidity())return;
    input.test_email=email.value;
   }else{
    const list=records('list').find(record=>record.id===data.list_id);
    if(!list)throw Error('Seleziona una mailing list.');
    const active=list.data.recipients.filter(recipient=>recipient.active).length;
    if(!window.confirm(`Inviare ${data.map_keys.length} PDF ai ${active} destinatari attivi di «${list.data.name}»?`))return;
   }
   const body=JSON.stringify(input);
   if(!pendingSend||pendingSend.body!==body)pendingSend={body,id:crypto.randomUUID()};
   button.disabled=true;
   try{
    await api('/send',{method:'POST',headers:{'idempotency-key':pendingSend.id},body});
    pendingSend=null;
    await load();
    notice('Invio in coda. Le mappe saranno rigenerate prima di spedire la mail.');
   }finally{button.disabled=false;}
  });
 };
 $('adminPanel').addEventListener('click',e=>{const button=e.target.closest('[data-edit],[data-delete],[data-toggle]');if(!button)return;const id=button.dataset.edit||button.dataset.delete||button.dataset.toggle;const r=state.records.find(r=>r.id===id);if(!r)return;if(button.dataset.edit){if(r.kind==='profile'){profileForm(r);tab('maps');}if(r.kind==='list'){listForm(r);tab('lists');}if(r.kind==='schedule'){scheduleForm(r);tab('send');}}else if(button.dataset.toggle)run(async()=>{await save('schedule',{...r.data,enabled:!r.data.enabled},r);});else if(window.confirm('Eliminare «'+r.data.name+'»?'))run(async()=>{await api('/records/'+id,{method:'DELETE',body:JSON.stringify({version:r.version})});await load();notice('Voce eliminata.');});});
 run(async()=>{const s=await api('/session');if(s.authenticated){csrf=s.csrf;await open();}else if(s.setup_available){credentialForm('setup');notice('Scegli password e codice di recupero per attivare l’area.');}else if(!s.configured)notice('Configurare sul server ADMIN_SECRET e la chiave temporanea ADMIN_SETUP_TOKEN per il primo accesso.',true);$('adminForgot').classList.toggle('hidden',!s.recovery_available||s.authenticated);});
});

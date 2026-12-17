import {hashPassword,checkPassword,equal} from './admin-core.js';

export function adminCredentials(db,env){
 async function current(){
  const {rows}=await db.query("SELECT value FROM trials_admin_meta WHERE key='admin_auth'");
  return rows.length?{...JSON.parse(rows[0].value),raw:rows[0].value}:{password_hash:env.ADMIN_PASSWORD_HASH||'',recovery_hash:'',raw:null};
 }
 function password(input){
  if(typeof input.password!=='string'||input.password===env.EDIT_PASSWORD)throw Error('Scegli una password dedicata diversa da quella di modifica studi.');
  if(input.password!==input.confirm_password)throw Error('Le password non coincidono.');
  return input.password;
 }
 function recovery(input,passwordValue){
  const code=input.recovery_code;
  if(typeof code!=='string'||code.length<16||code.length>128)throw Error('Scegli un codice di recupero tra 16 e 128 caratteri.');
  if(code!==input.confirm_recovery)throw Error('I codici di recupero non coincidono.');
  if(code===passwordValue)throw Error('Il codice di recupero deve essere diverso dalla password.');
  return code;
 }
 async function save(previous,value){
  const raw=JSON.stringify(value);
  const result=previous.raw?await db.query("UPDATE trials_admin_meta SET value=$1 WHERE key='admin_auth' AND value=$2 RETURNING key",[raw,previous.raw]):await db.query("INSERT INTO trials_admin_meta(key,value) VALUES ('admin_auth',$1) ON CONFLICT DO NOTHING RETURNING key",[raw]);
  if(!result.rows.length)throw Error('Credenziali già modificate: aggiorna la pagina e riprova.');
 }
 async function setup(input){
  const previous=await current();
  if(previous.password_hash)throw Error('Area già configurata.');
  if((env.ADMIN_SETUP_TOKEN||'').length<32||!equal(input.setup_token,env.ADMIN_SETUP_TOKEN))throw Error('Chiave di attivazione non valida.');
  const value=password(input),code=recovery(input,value);
  await save(previous,{password_hash:await hashPassword(value),recovery_hash:await hashPassword(code)});
 }
 async function requirePassword(input){
  const previous=await current();
  if(!await checkPassword(input.current_password,previous.password_hash))throw Error('Password attuale non valida.');
  return previous;
 }
 async function change(input){
  const previous=await requirePassword(input),value=password(input);
  if(await checkPassword(value,previous.recovery_hash))throw Error('La nuova password deve essere diversa dal codice di recupero.');
  await save(previous,{password_hash:await hashPassword(value),recovery_hash:previous.recovery_hash});
 }
 async function changeRecovery(input){
  const previous=await requirePassword(input),code=recovery(input,input.current_password);
  // A fresh salt revokes old sessions while keeping the password itself unchanged.
  await save(previous,{password_hash:await hashPassword(input.current_password),recovery_hash:await hashPassword(code)});
 }
 async function recover(input){
  const previous=await current();
  if(!await checkPassword(input.current_recovery,previous.recovery_hash))throw Error('Codice di recupero non valido.');
  const value=password(input),code=recovery(input,value);
  if(code===input.current_recovery||value===input.current_recovery)throw Error('Scegli password e codice nuovi, diversi dal codice appena usato.');
  await save(previous,{password_hash:await hashPassword(value),recovery_hash:await hashPassword(code)});
 }
 return {current,setup,change,changeRecovery,recover};
}

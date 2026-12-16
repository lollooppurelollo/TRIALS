import {hashPassword,token} from '../lib/admin-core.js';
import readline from 'node:readline';
// Do not accept secrets as command-line arguments or echo typed characters.
if(!process.stdin.isTTY)throw Error('Eseguire da un terminale interattivo.');
const rl=readline.createInterface({input:process.stdin,output:process.stdout});
let hidden=false;const original=rl._writeToOutput.bind(rl);rl._writeToOutput=s=>{if(!hidden)original(s);};
const ask=prompt=>new Promise(resolve=>{process.stdout.write(prompt);hidden=true;rl.question('',value=>{hidden=false;process.stdout.write('\n');resolve(value);});});
try{const password=await ask('Nuova password amministrativa (almeno 12 caratteri): ');const confirm=await ask('Ripeti password: ');if(password!==confirm)throw Error('Le password non coincidono.');console.log('ADMIN_PASSWORD_HASH='+await hashPassword(password));console.log('ADMIN_SECRET='+token());}finally{rl.close();}

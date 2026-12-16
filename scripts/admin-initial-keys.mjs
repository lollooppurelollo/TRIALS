import {token} from '../lib/admin-core.js';
console.log('Chiavi per la PRIMA attivazione. Conservare ADMIN_SECRET stabile; non sostituirlo su un sito già configurato.');
console.log('ADMIN_SECRET='+token());
console.log('ADMIN_SETUP_TOKEN='+token());

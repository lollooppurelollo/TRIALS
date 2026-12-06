import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import '../public/js/attachment-preview.js';
const api=globalThis.TrialsAttachmentPreview;
test('riconosce PDF anche conservati come binari firmati e immagini',()=>{
 assert.equal(api.previewType('application/octet-stream','Sinossi.PDF'),'application/pdf');
 assert.equal(api.previewType('application/pdf; charset=utf-8','Protocollo'),'application/pdf');
 assert.equal(api.previewType('image/png','schema.png'),'image/png');
 assert.equal(api.previewType('application/msword','protocollo.doc'),null);
});
test('il documento Word usa la propria copia PDF di lettura senza confondere versioni',()=>{
 const original={index:0,name:'Sinossi studio...docx',mime:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
 const meta={extra_files_meta:[original,{index:1,name:'Sinossi studio.. - lettura.pdf',mime:'application/pdf'},{index:2,name:'Sinossi versione diversa - lettura.pdf',mime:'application/pdf'}]};
 assert.equal(api.resolvePreview(meta,original).field,'extra_1');
 assert.equal(api.resolvePreview({extra_files_meta:[original]},original),null);
 assert.equal(api.resolvePreview({extra_files_meta:[...meta.extra_files_meta,meta.extra_files_meta[1]]},original),null);
});
const source=await fs.readFile(new URL('../public/js/client.js',import.meta.url),'utf8');
function viewer(fetcher){
 const elements={},revoked=[],created=[],listeners={};
 const element=()=>({src:'',textContent:'',style:{},hidden:true,isConnected:true,focus(){this.focused=true;},removeAttribute(key){delete this[key];},classList:{add(){},remove(){},contains(){return true;},toggle(){}},addEventListener(key,fn){this[key]=fn;}});
 for(const id of ['schemaViewerModal','schemaViewerIframe','schemaViewerImg','schemaViewerClose','schemaViewerDownload','schemaViewerMessage','schemaViewerOpenProtocol'])elements[id]=element();
 const trigger=element(),title=element();
 const context=vm.createContext({document:{getElementById:id=>elements[id],querySelector:()=>title,activeElement:trigger,addEventListener:(key,fn)=>listeners[key]=fn},globalThis:{TrialsAttachmentPreview:api},fetch:fetcher,Blob,AbortController,setTimeout,clearTimeout,URL:{createObjectURL:blob=>{created.push(blob);return 'blob:preview-'+created.length;},revokeObjectURL:url=>revoked.push(url)},_currentFilesMeta:{has_protocol_pdf:true}});
 const start=source.indexOf('    const schemaViewerModal ='),end=source.indexOf('    // --- Collegamento listener upload inputs ---',start);
 vm.runInContext(source.slice(start,end),context);
 return {context,elements,revoked,created,listeners,trigger,title};
}
const response={ok:true,blob:async()=>new Blob(['%PDF-1.7\ncontenuto originale'])};
test('apre solo il file richiesto anche se il server lo serve come download',async()=>{
 const calls=[],v=viewer(async(url)=>{calls.push(url);return response;});
 await v.context.openSchemaViewer(31,'application/pdf','protocol_pdf','Protocollo PDF');
 assert.deepEqual(calls,['/api/studies/31/file/protocol_pdf']);assert.equal(v.created[0].type,'application/pdf');assert.equal(v.elements.schemaViewerIframe.src,'blob:preview-1');assert.equal(v.title.textContent,'Protocollo PDF');
 v.context.closeAttachmentViewer();assert.deepEqual(v.revoked,['blob:preview-1']);assert.equal(v.trigger.focused,true);
});
test('chiudere prima della risposta impedisce l’apertura tardiva e libera la richiesta',async()=>{
 let finish;const pending=new Promise(resolve=>finish=resolve),v=viewer(()=>pending);
 const opening=v.context.openSchemaViewer(31,'application/pdf');v.context.closeAttachmentViewer();finish(response);await opening;assert.equal(v.created.length,0);
});
test('cambiare allegato non mostra la risposta del file precedente',async()=>{
 let finish;const pending=new Promise(resolve=>finish=resolve);let calls=0;const v=viewer(()=>++calls===1?pending:Promise.resolve(response));
 const first=v.context.openSchemaViewer(1,'application/pdf','extra_0');await v.context.openSchemaViewer(1,'application/pdf','extra_1');finish(response);await first;assert.equal(v.created.length,1);
});
test('un formato non supportato e un errore lasciano disponibili chiusura e download',async()=>{
 let calls=0;const v=viewer(async()=>{calls++;return {ok:false,status:404};});
 await v.context.openSchemaViewer(1,'application/msword','extra_0','Documento.doc');assert.equal(calls,0);assert.match(v.elements.schemaViewerMessage.textContent,/scaricare/);
 await v.context.openSchemaViewer(1,'application/pdf','extra_1');assert.match(v.elements.schemaViewerMessage.textContent,/Impossibile/);
});
test('le due pagine mettono l’anteprima sopra lo studio e offrono Visualizza sul protocollo',async()=>{
 for(const page of ['trial','patient']){
  const html=await fs.readFile(new URL('../views/'+page+'.ejs',import.meta.url),'utf8');
  assert.match(html,/id="schemaViewerModal"[^>]+z-index:15000/);assert.match(html,/id="studyDetailModal"[\s\S]*?z-index: 10000/);assert.match(html,/id="modalViewProtocol"/);assert.match(html,/role="dialog" aria-modal="true"/);
 }
});

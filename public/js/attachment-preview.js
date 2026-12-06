(function(root){
 'use strict';
 function previewType(mime='',name=''){
  const type=String(mime||'').split(';')[0].toLowerCase();
  if(type==='application/pdf'||/\.pdf$/i.test(name))return 'application/pdf';
  return type.startsWith('image/')?type:null;
 }
 const stem=name=>String(name||'').replace(/\.[^.]+$/,'').replace(/\s*-\s*lettura\s*$/i,'').replace(/[.\s]+$/,'').toLowerCase();
 function resolvePreview(meta,file){
  const type=previewType(file.mime,file.name);
  if(type)return {field:`extra_${file.index}`,mime:type,title:file.name};
  const copies=(meta.extra_files_meta||[]).filter(f=>previewType(f.mime,f.name)==='application/pdf'&&stem(f.name)===stem(file.name));
  return copies.length===1?{field:`extra_${copies[0].index}`,mime:'application/pdf',title:file.name+' — copia PDF di lettura'}:null;
 }
 root.TrialsAttachmentPreview=Object.freeze({previewType,resolvePreview});
})(globalThis);

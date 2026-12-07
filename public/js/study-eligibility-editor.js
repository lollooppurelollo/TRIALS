(function(root){
 'use strict';
 root.createEligibilityEditor=function({container,button,subtypes,readSimple,onChange,summaryFields}){
  if(!container||!button)return null;
  const {AREAS,SETTINGS,settingsForAreas}=root.TrialsEligibility;
  let groups=null;
  const el=(tag,text)=>{const node=document.createElement(tag);if(text)node.textContent=text;return node;};
  function notify(){onChange(groups);}
  function checkboxes(parent,values,selected,onInput){
   const wrap=el('div');wrap.className='flex flex-wrap gap-3';
   values.forEach(value=>{const label=el('label');label.className='flex items-center gap-1 text-sm';const box=el('input');box.type='checkbox';box.checked=selected.includes(value);box.addEventListener('change',()=>onInput(value,box.checked));label.append(box,document.createTextNode(value));wrap.append(label);});parent.append(wrap);
  }
  function render(){
   container.replaceChildren();container.classList.toggle('hidden',!groups);
   summaryFields.forEach(node=>{if(node){node.hidden=!!groups;node.querySelectorAll('select').forEach(select=>select.disabled=!!groups);}});button.hidden=!!groups;
   if(!groups)return;
   container.append(el('p','Ogni gruppo collega un’area ai soli sottotipi e setting ammessi dal protocollo. Nessun sottotipo selezionato indica tutti i sottotipi di quell’area.'));
   groups.forEach((group,index)=>{
    const panel=el('fieldset');panel.className='border border-slate-300 rounded-xl p-3 space-y-3';panel.append(el('legend','Gruppo '+(index+1)));
    const label=el('input');label.type='text';label.value=group.label||'';label.placeholder='Nome coorte (facoltativo)';label.setAttribute('aria-label','Nome coorte '+(index+1));label.className='border rounded-lg p-2 w-full';label.addEventListener('input',()=>{group.label=label.value;notify();});panel.append(label);
    const area=el('select');area.setAttribute('aria-label','Area clinica gruppo '+(index+1));area.className='border rounded-lg p-2 w-full';
    AREAS.forEach(value=>{const option=el('option',value);option.value=value;option.selected=group.clinical_area===value;area.append(option);});
    area.addEventListener('change',()=>{group.clinical_area=area.value;group.specific_clinical_areas=[];group.treatment_settings=group.treatment_settings.filter(s=>settingsForAreas(area.value).includes(s));notify();render();});panel.append(area);
    panel.append(el('p','Sottotipi ammessi'));
    checkboxes(panel,subtypes[group.clinical_area]||[],group.specific_clinical_areas,(v,checked)=>{group.specific_clinical_areas=checked?[...group.specific_clinical_areas,v]:group.specific_clinical_areas.filter(x=>x!==v);notify();});
    panel.append(el('p','Setting ammessi'));
    checkboxes(panel,settingsForAreas(group.clinical_area),group.treatment_settings,(v,checked)=>{group.treatment_settings=settingsForAreas(group.clinical_area).filter(x=>x===v?checked:group.treatment_settings.includes(x));notify();render();});
    if(group.treatment_settings.includes('Metastatico'))for(const [key,title] of [['min_treatment_line','Linea minima'],['max_treatment_line','Linea massima']]){
     const holder=el('label',title+' '),input=el('input');input.type='number';input.min='0';input.value=group[key]??'';input.setAttribute('aria-label',title+' gruppo '+(index+1));input.className='border rounded p-1 w-20';input.addEventListener('input',()=>{group[key]=input.value===''?null:Number(input.value);notify();});holder.append(input);panel.append(holder);
    }
    const remove=el('button','Rimuovi gruppo');remove.type='button';remove.disabled=groups.length===1;remove.className='text-red-700 text-sm';remove.addEventListener('click',()=>{groups.splice(index,1);notify();render();});panel.append(remove);container.append(panel);
   });
   const add=el('button','Aggiungi gruppo');add.type='button';add.className='text-emerald-800 underline font-bold';add.addEventListener('click',()=>{groups.push({clinical_area:'Mammella',specific_clinical_areas:[],treatment_settings:[]});notify();render();});container.append(add);
  }
  button.addEventListener('click',()=>{groups=readSimple();if(!groups.length)groups=[{clinical_area:'Mammella',specific_clinical_areas:[],treatment_settings:[]}];notify();render();});
  return {load(study){groups=Array.isArray(study?.eligibility_profiles)?structuredClone(study.eligibility_profiles):null;render();},value(){return groups?structuredClone(groups):null;},reset(){groups=null;render();}};
 };
})(globalThis);

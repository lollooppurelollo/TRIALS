import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/js/study-eligibility.js';
import '../public/js/study-map.js';
const E=globalThis.TrialsEligibility,M=globalThis.TrialsStudyMap;
const group=(specific,settings,area='Mammella')=>({clinical_area:area,specific_clinical_areas:[specific],treatment_settings:settings});
const studies=[
 {id:1,title:'Con farmaco',study_type:M.TYPES[2],eligibility_profiles:[group('TNBC',['Metastatico','Adiuvante'])]},
 {id:2,title:'Senza farmaco',study_type:M.TYPES[1],eligibility_profiles:[group('TNBC',['Neo-adiuvante'])]},
 {id:3,title:'Osservazionale',study_type:M.TYPES[0],eligibility_profiles:[group('TNBC',['Adiuvante'])]},
 {id:4,title:'Non classificato',study_type:null,eligibility_profiles:[group('TNBC',['Adiuvante'])]},
 {id:5,title:'Chiuso',status:'arruolamento_terminato',study_type:M.TYPES[2],eligibility_profiles:[group('TNBC',['Adiuvante'])]},
 {id:6,title:'Coorti separate',study_type:M.TYPES[2],eligibility_profiles:[group('Luminali',['Metastatico']),group('TNBC',['Neo-adiuvante'])]}
];
const options={area:'Mammella',specifics:['TNBC'],settings:E.SETTINGS,types:M.TYPES};
test('si possono sommare le due tipologie interventistiche e due setting',()=>{
 const model=M.createModel(studies,{...options,types:[M.TYPES[1],M.TYPES[2]],settings:['Metastatico','Neo-adiuvante']},E);
 assert.deepEqual(model.bands[0].segments.map(s=>s.study.id),[1,2,6]);assert.equal(model.count,3);
});
test('setting e sottotipo appartengono alla stessa coorte anche con filtri multipli',()=>{
 const model=M.createModel([studies[5]],{...options,settings:['Metastatico','Adiuvante']},E);assert.equal(model.count,0);
});
test('tutte le tipologie includono quelle non classificate, una selezione esplicita le esclude',()=>{
 assert.equal(M.createModel(studies,options,E).count,5);
 assert.equal(M.createModel(studies,{...options,types:[M.TYPES[0]]},E).count,1);
 for(const key of ['types','settings','specifics'])assert.equal(M.createModel(studies,{...options,[key]:[]},E).count,0);
});
test('il conteggio non duplica uno studio presente in più sottotipi e conserva gli intervalli',()=>{
 const study={id:10,title:'Multiplo',study_type:M.TYPES[0],eligibility_profiles:[group('TNBC',['Metastatico','Neo-adiuvante']),group('Luminali',['Adiuvante','Neo-adiuvante'])]};
 const model=M.createModel([study],{...options,specifics:['TNBC','Luminali']},E);
 assert.equal(model.count,1);assert.equal(model.bands[0].segments.length,2);assert.equal(model.bands[1].segments.length,1);
 for(const band of model.bands)for(const segment of band.segments)for(const setting of model.settings.slice(segment.start,segment.end))assert.equal(E.matchesScope(study,{area:model.area,specific:band.specific,setting}),true);
});
class Pdf {
 constructor({orientation,format}){assert.equal(format,'a3');this.width=orientation==='portrait'?841.89:1190.55;this.height=orientation==='portrait'?1190.55:841.89;this.internal={pageSize:{getWidth:()=>this.width,getHeight:()=>this.height}};this.rects=[];this.texts=[];this.pages=1;}
 setFont(){} setFontSize(n){this.size=n;} setTextColor(){} setDrawColor(){} setFillColor(){} setLineWidth(){} setLineDashPattern(){} setProperties(){}
 getTextWidth(text){return String(text).length*this.size*0.52;}
 splitTextToSize(text,width){const chars=Math.max(1,Math.floor(width/(this.size*0.52)));return String(text).match(new RegExp('.{1,'+chars+'}','g'))||[''];}
 text(text,x,y){assert.ok(y>=0&&y<this.height);this.texts.push(String(text));}
 roundedRect(x,y,w,h,_rx,_ry,style){assert.ok(x>=0&&y>=0&&x+w<=this.width&&y+h<=this.height);this.rects.push({x,y,w,h,style});}
 addPage(){throw Error('La mappa deve restare su una pagina');}
}
test('il PDF A3 mantiene tutti gli studi su una pagina, con testo e riquadri entro i margini',()=>{
 const model=M.createModel(studies,options,E),doc=M.createPdf(model,{jsPDF:Pdf,showSubtitles:true});
 assert.equal(doc.pages,1);assert.equal(doc.mapPrintInfo.format,'a3');assert.equal(doc.mapPrintInfo.cards,model.bands[0].segments.length);
 for(const study of studies.filter(s=>s.id!==5))assert.ok(doc.texts.join(' ').includes(study.title));
});
test('molti studi e testi lunghi riducono il carattere senza sovrapporre né omettere riquadri',()=>{
 const many=Array.from({length:120},(_,i)=>({...studies[i%3],id:100+i,title:'Studio '+i,subtitle:'Descrizione dello studio con requisiti e trattamento. '.repeat(2)}));
 const model=M.createModel(many,options,E),doc=M.createPdf(model,{jsPDF:Pdf,showSubtitles:true,colors:()=>({border:'hsl(160, 75%, 50%)'})});
 assert.equal(doc.mapPrintInfo.cards,model.bands[0].segments.length);assert.equal(doc.pages,1);
 const boxes=doc.rects.filter(rect=>rect.style==='FD');
 for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){const a=boxes[i],b=boxes[j];assert.ok(a.x+a.w<=b.x||b.x+b.w<=a.x||a.y+a.h<=b.y||b.y+b.h<=a.y);}
 for(const study of many)assert.ok(doc.texts.join(' ').includes(study.title));
});


test('la stampa clinica affianca i sottotipi e usa la descrizione completa prima del riepilogo',()=>{
 const study={id:70,title:'Studio esempio',map_summary:'Popolazione e trattamento clinico',subtitle:'Sottotitolo completo conservato',study_type:M.TYPES[0],eligibility_profiles:[{clinical_area:'Mammella',specific_clinical_areas:[],treatment_settings:['Metastatico','Adiuvante','Neo-adiuvante']}]};
 const model=M.createModel([study],{...options,specifics:['HER2 positive','Luminali','TNBC'],settings:['Metastatico','Adiuvante','Neo-adiuvante']},E),doc=M.createPdf(model,{jsPDF:Pdf});
 assert.ok(doc.width>doc.height);assert.equal(doc.mapPrintInfo.panel_columns,3);assert.equal(doc.mapPrintInfo.pages,1);
 assert.equal(doc.texts.filter(t=>t===study.subtitle).length,3);assert.equal(doc.texts.includes(study.map_summary),false);
 assert.equal(M.descriptionFor({...study,subtitle:' '}),study.map_summary);
});

test('una mappa densa usa due pagine senza dividere sottotipi o troncare descrizioni',()=>{
 class PagedPdf extends Pdf {
  constructor(options){super(options);this.pageTexts=[[]];}
  addPage(){this.pages++;this.pageTexts.push([]);}
  text(value,x,y){super.text(value,x,y);this.pageTexts.at(-1).push(String(value));}
 }
 const subtypes=['HER2 positive','Luminali','TNBC'];
 const dense=subtypes.flatMap((subtype,band)=>Array.from({length:24},(_,index)=>({
  id:`${band}-${index}`,title:`Studio${band}x${index}`,
  subtitle:`Descrizione integrale con popolazione, intervento, comparatore ed esito del protocollo Segnale${band}x${index}Fine`,
  study_type:M.TYPES[2], eligibility_profiles:[group(subtype,['Metastatico'])]
 })));
 const model=M.createModel(dense,{...options,specifics:subtypes,settings:E.settingsForAreas('Mammella')},E);
 const doc=M.createPdf(model,{jsPDF:PagedPdf,stackBands:true});
 assert.equal(doc.pages,2);
 for(const [band,subtype] of subtypes.entries()){
  const pages=doc.pageTexts.filter(text=>text.includes(subtype));
  assert.equal(pages.length,1);
  const text=pages[0].join('');
  for(let index=0;index<24;index++)assert.ok(text.includes(`Segnale${band}x${index}Fine`));
 }
});

test('i biomarcatori sono associati alla coorte e ai setting pertinenti',()=>{
 const study={id:80,title:'Studio con coorti',study_type:M.TYPES[2],eligibility_profiles:[
  {...group('TNBC',['Neo-adiuvante']),biomarker_tags:['PALB2']},
  {...group('Luminali',['Metastatico']),biomarker_tags:['ESR1mut']}
 ]};
 const model=M.createAreaModel([study],{area:'Mammella',types:M.TYPES},E);
 assert.deepEqual(model.bands.find(band=>band.specific==='TNBC').segments[0].biomarkers,['PALB2']);
 assert.deepEqual(model.bands.find(band=>band.specific==='Luminali').segments[0].biomarkers,['ESR1mut']);
 const pdf=M.createPdf(model,{jsPDF:Pdf});
 assert.ok(pdf.texts.includes('PALB2')&&pdf.texts.includes('ESR1mut'));
 const legacy={...study,id:81,eligibility_profiles:[group('TNBC',['Adiuvante'])],further_specifics:{ADK:true,EGFR:true,PDL1:{op:'range',min:0,max:10},KRAS:false}};
 const result=M.createModel([legacy],options,E);
 assert.deepEqual(result.bands[0].segments[0].biomarkers,['EGFR','PDL1 ≥ 0 / ≤ 10']);
});

test('etichette compatte nel modello web e nel PDF con linee limitate alle coorti metastatiche',()=>{
 const lineStudy={id:81,title:'Linee distinte',study_type:M.TYPES[2],min_treatment_line:1,max_treatment_line:4,eligibility_profiles:[
  {...group('TNBC',['Metastatico']),min_treatment_line:1,max_treatment_line:1,biomarker_tags:['ESR1mut']},
  {...group('TNBC',['Metastatico']),min_treatment_line:3,max_treatment_line:4},
  {...group('TNBC',['Adiuvante']),min_treatment_line:2,max_treatment_line:2},
  {...group('Luminali',['Metastatico']),min_treatment_line:null,max_treatment_line:null}
 ]};
 const model=M.createModel([...studies,lineStudy],{...options,settings:['Metastatico']},E);
 const metastatic=model.bands[0].segments.find(segment=>segment.study.id===81);
 assert.deepEqual(M.cardLabels(metastatic).map(({kind,text})=>[kind,text]),[
  ['type','Int. +F'],['marker','ESR1mut (coorte)'],['line','1ª L / 3ª–4ª L']
 ]);
 const pdf=M.createPdf(model,{jsPDF:Pdf});
 assert.ok(pdf.texts.includes('Int. +F')&&pdf.texts.includes('ESR1mut (coorte)')&&pdf.texts.includes('1ª L / 3ª-4ª L'));
 const adjuvant=M.createModel([lineStudy],{...options,settings:['Adiuvante']},E);
 assert.equal(adjuvant.bands[0].segments[0].line,null);
 const preset=M.createAreaModel([lineStudy],{area:'Mammella',types:M.TYPES},E);
 assert.equal(preset.bands.find(band=>band.specific==='Luminali').segments[0].line,null);
 assert.equal(preset.bands.find(band=>band.specific==='TNBC').segments[0].line.text,'1ª L met. / 3ª–4ª L met.');
 const documented={...lineStudy, min_treatment_line:null, max_treatment_line:null, eligibility_profiles:[
  {...group('TNBC',['Metastatico']),line_summary:'1–2 linee ET preg.'}
 ]};
 const saved=E.normalizeProfiles(documented);
 const savedModel=M.createAreaModel([{...documented,...saved}],{area:'Mammella',types:M.TYPES},E);
 assert.equal(savedModel.bands[0].segments[0].line.text,'1–2 linee ET preg.');
 assert.equal(E.matchesScope({...documented,...saved},{setting:'Metastatico',line:4}),true);
});

test('mappa web e PDF automatico escludono gli studi chiusi anche con un biomarcatore',()=>{
 const closed={...studies[4],further_specifics:{PALB2:true}};
 assert.equal(M.createModel([closed],options,E).count,0);
 const open={...studies[0],further_specifics:{ESR1mut:true}};
 const preset=M.createAreaModel([closed,open],{area:'Mammella',types:M.TYPES},E);
 assert.equal(preset.count,1);
 const pdf=M.createPdf(preset,{jsPDF:Pdf});
 assert.ok(pdf.texts.includes('ESR1mut'));
 assert.ok(!pdf.texts.includes('PALB2')&&!pdf.texts.includes(closed.title));
});

test('i riquadri brevi avanzano nelle loro colonne senza ereditare l’altezza del vicino',()=>{
 const cards=[{id:'comune',start:0,end:2,h:32},{id:'alto',start:0,end:1,h:140},
  {id:'breve',start:1,end:2,h:26},{id:'successivo',start:1,end:2,h:25}];
 const positions=M.packCards(cards,[1,1],6);
 assert.deepEqual(positions.map(({id,offset})=>[id,offset]),[['comune',0],['alto',38],['breve',38],['successivo',70]]);
});

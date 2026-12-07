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
 splitTextToSize(text,width){const chars=Math.max(1,Math.floor(width/(this.size*0.52)));return String(text).match(new RegExp('.{1,'+chars+'}','g'))||[''];}
 text(text,x,y){assert.ok(y>=0&&y<this.height);this.texts.push(String(text));}
 roundedRect(x,y,w,h){assert.ok(x>=0&&y>=0&&x+w<=this.width&&y+h<=this.height);this.rects.push({x,y,w,h});}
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
 const boxes=doc.rects.filter(r=>r.h!==16);
 for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){const a=boxes[i],b=boxes[j];assert.ok(a.x+a.w<=b.x||b.x+b.w<=a.x||a.y+a.h<=b.y||b.y+b.h<=a.y);}
 for(const study of many)assert.ok(doc.texts.join(' ').includes(study.title));
});


test('la stampa clinica è orizzontale, affianca i sottotipi e include le sintesi per intero',()=>{
 const study={id:70,title:'Studio esempio',map_summary:'Popolazione e trattamento clinico',subtitle:'Sottotitolo completo conservato',study_type:M.TYPES[0],eligibility_profiles:[{clinical_area:'Mammella',specific_clinical_areas:[],treatment_settings:['Metastatico','Adiuvante','Neo-adiuvante']}]};
 const model=M.createModel([study],{...options,specifics:['HER2 positive','Luminali','TNBC'],settings:['Metastatico','Adiuvante','Neo-adiuvante']},E),doc=M.createPdf(model,{jsPDF:Pdf});
 assert.ok(doc.width>doc.height);assert.equal(doc.mapPrintInfo.panel_columns,3);assert.equal(doc.mapPrintInfo.pages,1);
 assert.equal(doc.texts.filter(t=>t===study.map_summary).length,3);assert.equal(doc.texts.includes(study.subtitle),false);
});

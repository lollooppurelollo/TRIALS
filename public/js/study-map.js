(function(root) {
    'use strict';
    const TYPES = Object.freeze(['Osservazionale', 'Interventistico senza farmaco', 'Interventistico con farmaco']);
    function createModel(studies, {area, specifics, settings, types}, eligibility) {
        const allTypes = TYPES.every(type => types.includes(type));
        const filtered = studies.filter(study =>
            String(study.status || '').toLowerCase() !== 'arruolamento_terminato' &&
            types.length > 0 && (allTypes || types.includes(study.study_type)) &&
            specifics.some(specific => settings.some(setting => eligibility.matchesScope(study, {area, specific, setting})))
        );
        return {area, settings, types, count: filtered.length, bands: specifics.map(specific => ({
            specific, ...eligibility.mapSegments(filtered, settings, area, specific)
        }))};
    }

    function descriptionFor(study) {return String(study.map_summary || '').trim() || String(study.subtitle || '').trim();}

    // Un solo A3: scegliamo l'orientamento e la dimensione massima che contiene tutti i testi.
    function createPdf(model, {jsPDF, titleSize = 14, subtitleSize = 11, showSubtitles = true, colors = () => ({border:'#64748b'})}) {
        const clean = value => String(value || '').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\u202f|\u00a0/g, ' ');
        const pdfColor = value => {
            const hsl = /^hsl\((\d+),\s*(\d+)%,\s*(\d+)%\)$/.exec(value);
            if (!hsl) return value;
            const h = Number(hsl[1]), s = Number(hsl[2]) / 100, l = Number(hsl[3]) / 100;
            const a = s * Math.min(l, 1 - l);
            return '#' + [0,8,4].map(n => {const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2,'0');}).join('');
        };
        const margin = 20;
        const typeLabel = TYPES.every(t => model.types.includes(t)) ? 'Tutte le tipologie (anche non specificate)' : model.types.join(' / ');
        function plan(panelColumns, scale) {
            const gap = 3 * scale, padding = 3 * scale, panelGap = 12;
            const doc = new jsPDF({orientation:'landscape', unit:'pt', format:'a3'});
            const width = doc.internal.pageSize.getWidth(), height = doc.internal.pageSize.getHeight();
            const available = width - 2 * margin, panelWidth = (available - panelGap * (panelColumns-1)) / panelColumns;
            const column = (panelWidth-gap*(model.settings.length-1))/Math.max(1,model.settings.length);
            const titleFont = Math.max(9, Math.min(18, Number(titleSize)*0.75))*scale;
            const subFont = Math.max(8, Math.min(15, Number(subtitleSize)*0.75))*scale;
            const lines = (text,size,w,weight) => {doc.setFont('helvetica',weight);doc.setFontSize(size);return doc.splitTextToSize(clean(text),Math.max(10,w));};
            const filterLines = lines(typeLabel+' | '+model.count+' studi | Bordo tratteggiato: in attivazione',8,available,'normal');
            const top=margin+18+filterLines.length*10+7;
            let y=top;const bands=[];
            for(let batch=0;batch<model.bands.length;batch+=panelColumns){
                let batchHeight=0;
                for(let i=0;i<panelColumns&&batch+i<model.bands.length;i++){
                    const band=model.bands[batch+i],x=margin+i*(panelWidth+panelGap),bandY=y;
                    const specificLines=lines(band.specific||'Tutti i sottotipi',10,panelWidth,'bold'),headingY=y+specificLines.length*12+2;
                    const rows=[],occupied=model.settings.map(()=>[]),cardsTop=headingY+20;
                    let bottom=cardsTop+(!band.segments.length?15:0);
                    const cards=band.segments.map(segment=>{
                        const w=column*(segment.end-segment.start)+gap*(segment.end-segment.start-1);
                        const title=lines(segment.study.title,titleFont,w-2*padding,'bold');
                        const description=descriptionFor(segment.study);
                        const subtitle=showSubtitles&&description?lines(description,subFont,w-2*padding,'normal'):[];
                        const h=2*padding+title.length*titleFont*1.12+(subtitle.length?2+subtitle.length*subFont*1.12:0);
                        return {...segment,w,title,subtitle,h};
                    }).sort((a,b)=>(b.end-b.start)-(a.end-a.start)||b.h-a.h);
                    for(const card of cards){
                        const relevant=occupied.slice(card.start,card.end).flat();
                        const candidates=[...new Set([0,...relevant.map(r=>r.end+gap)])].sort((a,b)=>a-b);
                        const offset=candidates.find(start=>relevant.every(r=>start+card.h+gap<=r.start||start>=r.end+gap));
                        for(let col=card.start;col<card.end;col++)occupied[col].push({start:offset,end:offset+card.h});
                        rows.push({y:cardsTop+offset,h:card.h,cards:[card]});bottom=Math.max(bottom,cardsTop+offset+card.h+gap);
                    }
                    bands.push({...band,x,panelWidth,bandY,specificLines,headingY,rows});batchHeight=Math.max(batchHeight,bottom-y);
                }
                y+=batchHeight+8;
            }
            return {doc,orientation:'landscape',panelColumns,width,height,available,column,titleFont,subFont,bands,filterLines,gap,padding,bottom:y};
        }
        function fit(panelColumns) {
            const full = plan(panelColumns, 1);
            if (full.bottom <= full.height - margin) return full;
            let low = 0.05, high = 1;
            for (let i=0; i<14; i++) {const mid=(low+high)/2, p=plan(panelColumns,mid);if(p.bottom<=p.height-margin)low=mid;else high=mid;}
            const result=plan(panelColumns,low);
            if (result.bottom > result.height - margin) return null;
            return result;
        }
        const candidates = Array.from({length:Math.min(3,Math.max(1,model.bands.length))},(_,i)=>fit(i+1)).filter(Boolean).sort((a,b)=>b.titleFont-a.titleFont||b.panelColumns-a.panelColumns);
        if (!candidates.length) throw Error('Troppi riquadri per un A3. Riduci la selezione di studi o sottotipi.');
        const p = candidates[0], {doc, gap, padding} = p;
        doc.setTextColor('#134e4a');doc.setFont('helvetica','bold');doc.setFontSize(14);
        doc.text(clean('Mappa studi - ' + model.area), margin, margin+11);
        doc.setTextColor('#475569');doc.setFont('helvetica','normal');doc.setFontSize(8);
        p.filterLines.forEach((line,i) => doc.text(line, margin, margin+25+i*10));
        for (const band of p.bands) {
            const color=pdfColor(colors(model.area, band.specific).border), left=band.x;
            doc.setTextColor(color);doc.setFont('helvetica','bold');doc.setFontSize(10);
            band.specificLines.forEach((line,i)=>doc.text(line,left,band.bandY+10+i*12));
            model.settings.forEach((setting,index) => {
                const x=left+index*(p.column+gap);
                doc.setFillColor('#f1f5f9');doc.roundedRect(x,band.headingY,p.column,16,2,2,'F');
                doc.setTextColor('#334155');doc.setFontSize(8);
                doc.text(clean(setting),x+p.column/2,band.headingY+11,{align:'center'});
            });
            if (!band.rows.length) {doc.setFont('helvetica','normal');doc.setFontSize(8);doc.text('Nessuno studio per questa selezione',left,band.headingY+30);}
            for (const row of band.rows) for (const card of row.cards) {
                const x=left+card.start*(p.column+gap);
                doc.setDrawColor(color);doc.setFillColor('#ffffff');doc.setLineWidth(0.7);
                doc.setLineDashPattern(String(card.study.status||'').toLowerCase()==='in_attivazione'?[3,2]:[],0);
                doc.roundedRect(x,row.y,card.w,row.h,3,3,'FD');doc.setLineDashPattern([],0);
                let y=row.y+padding+p.titleFont*0.86;
                doc.setTextColor('#0f172a');doc.setFont('helvetica','bold');doc.setFontSize(p.titleFont);
                card.title.forEach(line=>{doc.text(line,x+padding,y);y+=p.titleFont*1.12;});
                if (card.subtitle.length) {
                    y+=2;doc.setTextColor('#475569');doc.setFont('helvetica','normal');doc.setFontSize(p.subFont);
                    card.subtitle.forEach(line=>{doc.text(line,x+padding,y);y+=p.subFont*1.12;});
                }
            }
        }
        doc.setFont('helvetica','normal');doc.setFontSize(7);doc.setTextColor('#64748b');
        doc.text('Sintesi per orientarsi: criteri completi e stato nella scheda studio.',margin,p.height-8);
        doc.setProperties({title:'Mappa studi - '+model.area,subject:'A3 singola pagina',creator:'TRIALS'});
        doc.mapPrintInfo={orientation:p.orientation,title_pt:p.titleFont,subtitle_pt:showSubtitles?p.subFont:null,cards:p.bands.reduce((n,b)=>n+b.segments.length,0),pages:1,format:'a3',panel_columns:p.panelColumns};
        return doc;
    }
    root.TrialsStudyMap = Object.freeze({TYPES, createModel, descriptionFor, createPdf});
})(globalThis);

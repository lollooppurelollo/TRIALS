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

    // Un solo A3: scegliamo l'orientamento e la dimensione massima che contiene tutti i testi.
    function createPdf(model, {jsPDF, titleSize = 14, subtitleSize = 11, showSubtitles = false, colors = () => ({border:'#64748b'})}) {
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
        function plan(orientation, scale) {
            const gap = 3 * scale, padding = 3 * scale;
            const doc = new jsPDF({orientation, unit:'pt', format:'a3'});
            const width = doc.internal.pageSize.getWidth(), height = doc.internal.pageSize.getHeight();
            const available = width - 2 * margin, column = (available - gap * (model.settings.length - 1)) / Math.max(1, model.settings.length);
            const titleFont = Math.max(10, Math.min(18, Number(titleSize) * 0.75)) * scale;
            const subFont = Math.max(8, Math.min(15, Number(subtitleSize) * 0.75)) * scale;
            const lines = (text, size, w, weight) => {doc.setFont('helvetica', weight); doc.setFontSize(size);return doc.splitTextToSize(clean(text), Math.max(10, w));};
            let y = margin + 18;
            const filterLines = lines(typeLabel + ' | ' + model.count + ' studi | Bordo tratteggiato: in attivazione', 8, available, 'normal');
            y += filterLines.length * 10 + 7;
            const bands = model.bands.map(band => {
                const bandY = y; y += 14;
                const headingY = y; y += 20;
                const rows = [], occupied = model.settings.map(() => []), top = y;
                if (!band.segments.length) y += 15;
                const cards = band.segments.map(segment => {
                    const w = column * (segment.end - segment.start) + gap * (segment.end - segment.start - 1);
                    const title = lines(segment.study.title, titleFont, w - 2 * padding, 'bold');
                    const subtitle = showSubtitles && segment.study.subtitle ? lines(segment.study.subtitle, subFont, w - 2 * padding, 'normal') : [];
                    const h = 2 * padding + title.length * titleFont * 1.15 + (subtitle.length ? 3 + subtitle.length * subFont * 1.15 : 0);
                    return {...segment, w, title, subtitle, h};
                }).sort((a,b) => (b.end-b.start)-(a.end-a.start) || b.h-a.h);
                for (const card of cards) {
                    const relevant = occupied.slice(card.start, card.end).flat();
                    const candidates = [...new Set([0, ...relevant.map(r=>r.end+gap)])].sort((a,b)=>a-b);
                    const offset = candidates.find(start => relevant.every(r=>start+card.h+gap<=r.start || start>=r.end+gap));
                    for(let col=card.start;col<card.end;col++)occupied[col].push({start:offset,end:offset+card.h});
                    rows.push({y:top+offset,h:card.h,cards:[card]});
                    y=Math.max(y,top+offset+card.h+gap);
                }
                y += 6;
                return {...band, bandY, headingY, rows};
            });
            return {doc, orientation, width, height, available, column, titleFont, subFont, bands, filterLines, gap, padding, bottom:y};
        }
        function fit(orientation) {
            const full = plan(orientation, 1);
            if (full.bottom <= full.height - margin) return full;
            let low = 0.05, high = 1;
            for (let i=0; i<14; i++) {const mid=(low+high)/2, p=plan(orientation,mid);if(p.bottom<=p.height-margin)low=mid;else high=mid;}
            const result=plan(orientation,low);
            if (result.bottom > result.height - margin) return null;
            return result;
        }
        const candidates = [fit('landscape'), fit('portrait')].filter(Boolean).sort((a,b) => b.titleFont - a.titleFont);
        if (!candidates.length) throw Error('Troppi riquadri per un A3. Riduci la selezione di studi o sottotipi.');
        const p = candidates[0], {doc, gap, padding} = p;
        doc.setTextColor('#134e4a');doc.setFont('helvetica','bold');doc.setFontSize(14);
        doc.text(clean('Mappa studi - ' + model.area), margin, margin+11);
        doc.setTextColor('#475569');doc.setFont('helvetica','normal');doc.setFontSize(8);
        p.filterLines.forEach((line,i) => doc.text(line, margin, margin+25+i*10));
        for (const band of p.bands) {
            const color=pdfColor(colors(model.area, band.specific).border);
            doc.setTextColor(color);doc.setFont('helvetica','bold');doc.setFontSize(10);
            doc.text(clean(band.specific || 'Tutti i sottotipi'), margin, band.bandY+10);
            model.settings.forEach((setting,index) => {
                const x=margin+index*(p.column+gap);
                doc.setFillColor('#f1f5f9');doc.roundedRect(x,band.headingY,p.column,16,2,2,'F');
                doc.setTextColor('#334155');doc.setFontSize(8);
                doc.text(clean(setting),x+p.column/2,band.headingY+11,{align:'center'});
            });
            if (!band.rows.length) {doc.setFont('helvetica','normal');doc.setFontSize(8);doc.text('Nessuno studio per questa selezione',margin,band.headingY+30);}
            for (const row of band.rows) for (const card of row.cards) {
                const x=margin+card.start*(p.column+gap);
                doc.setDrawColor(color);doc.setFillColor('#ffffff');doc.setLineWidth(0.7);
                doc.setLineDashPattern(String(card.study.status||'').toLowerCase()==='in_attivazione'?[3,2]:[],0);
                doc.roundedRect(x,row.y,card.w,row.h,3,3,'FD');doc.setLineDashPattern([],0);
                let y=row.y+padding+p.titleFont*0.86;
                doc.setTextColor('#0f172a');doc.setFont('helvetica','bold');doc.setFontSize(p.titleFont);
                card.title.forEach(line=>{doc.text(line,x+padding,y);y+=p.titleFont*1.15;});
                if (card.subtitle.length) {
                    y+=3;doc.setTextColor('#475569');doc.setFont('helvetica','normal');doc.setFontSize(p.subFont);
                    card.subtitle.forEach(line=>{doc.text(line,x+padding,y);y+=p.subFont*1.15;});
                }
            }
        }
        doc.setProperties({title:'Mappa studi - '+model.area,subject:'A3 singola pagina',creator:'TRIALS'});
        doc.mapPrintInfo={orientation:p.orientation,title_pt:p.titleFont,subtitle_pt:showSubtitles?p.subFont:null,cards:p.bands.reduce((n,b)=>n+b.segments.length,0),pages:1,format:'a3'};
        return doc;
    }
    root.TrialsStudyMap = Object.freeze({TYPES, createModel, createPdf});
})(globalThis);

(function(root) {
    'use strict';
    const TYPES = Object.freeze(['Osservazionale', 'Interventistico senza farmaco', 'Interventistico con farmaco']);
    const TYPE_CODES = Object.freeze(['Oss.', 'Int. -F', 'Int. +F']);
    const TYPE_KEY = TYPES.map((type, i) => `${TYPE_CODES[i]} ${type}`).join(' · ');
    const LABEL_COLORS = Object.freeze({type:['#e0f2fe','#0c4a6e'], marker:['#f3e8ff','#581c87'], line:['#ecfdf5','#065f46']});
    const MARKER_ID = /^(?:ESR1|PIK3CA|AKT1?|PTEN|BRCA[12]?|PALB2|HER2|ERBB2|MSI|dMMR|pMMR|NTRK[123]?|PD-?L1|EGFR|ALK|KRAS|NRAS|RAS|ROS1|BRAF|RET|MET|FGFR[1-4]?[bB]?|CLDN18|EBV|IDH[12]|ATM|HBV|HCV|HPV|AFP|TP53|p53|POLE|HRD|TMB|BAP1|CDKN2A|MTAP|AR|ER|PR)(?=$|[ ._:/-]|mut|low|over|high)/i;
    const isClosed = study => String(study.status || '').trim().toLowerCase() === 'arruolamento_terminato';

    function markerLabels(study, profiles, eligibility) {
        const allProfiles = eligibility.profiles(study);
        const labelsByProfile = allProfiles.map(profile => {
            const tags = Array.isArray(profile.biomarker_tags) ? profile.biomarker_tags.filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean) : [];
            const summary = typeof profile.biomarker_summary === 'string' ? profile.biomarker_summary.trim() : '';
            return {profile, tags: tags.length ? tags : summary ? [summary] : []};
        });
        if (labelsByProfile.some(item => item.tags.length)) {
            const applicable = labelsByProfile.filter(item => profiles.includes(item.profile));
            const labels = [...new Set(applicable.flatMap(item => item.tags))];
            return labels.map(label => applicable.some(item => !item.tags.includes(label)) ? `${label} (coorte)` : label);
        }
        return Object.entries(study.further_specifics || {}).flatMap(([key, value]) => {
            if (!MARKER_ID.test(key)) return [];
            if (value === true) return [key];
            if (Number.isFinite(value)) return [`${key}: ${value}`];
            if (value?.op === 'range') {
                const bounds = [Number.isFinite(value.min) && `≥ ${value.min}`, Number.isFinite(value.max) && `≤ ${value.max}`].filter(Boolean);
                return bounds.length ? [`${key} ${bounds.join(' / ')}`] : [];
            }
            if (['>=', '<='].includes(value?.op) && Number.isFinite(value.val)) return [`${key} ${value.op === '>=' ? '≥' : '≤'} ${value.val}`];
            return [];
        });
    }
    function metastaticLine(study, profiles, visibleSettings, eligibility) {
        if (!visibleSettings.includes('Metastatico')) return null;
        const metastaticProfiles = profiles.filter(profile => profile.treatment_settings?.includes('Metastatico'));
        const byProfile = metastaticProfiles.map(profile => {
            const {min, max} = eligibility.treatmentLineBounds(study, profile);
            let range = '';
            if (min != null && max != null) range = min === max ? `${min}ª` : `${min}ª–${max}ª`;
            else if (min != null) range = `≥${min}ª`;
            else if (max != null) range = `≤${max}ª`;
            const summary = typeof profile.line_summary === 'string' ? profile.line_summary.trim() : '';
            const text = range ? `${range} L${visibleSettings.length > 1 ? ' met.' : ''}` : (summary && visibleSettings.length > 1 ? `Met. ${summary}` : summary);
            return {text, summary: summary || range};
        });
        const labels = [...new Set(byProfile.map(({text}) => text).filter(Boolean))];
        if (!labels.length) return null;
        const partial = byProfile.some(({text}) => !text);
        return {text: labels.join(' / ') + (partial ? ' (coorte)' : ''), title: `Linee nel setting metastatico · ${[...new Set(byProfile.map(({summary}) => summary).filter(Boolean))].join(' / ')}${partial ? ' · Specificato per alcune coorti' : ''}`};
    }

    function annotateSegment(segment, profiles, visibleSettings, eligibility) {
        const {study} = segment;
        return {...segment, biomarkers: markerLabels(study, profiles, eligibility), line: metastaticLine(study, profiles, visibleSettings, eligibility)};
    }

    function cardLabels(segment) {
        const {study, biomarkers = [], line} = segment;
        const code = TYPE_CODES[TYPES.indexOf(study.study_type)];
        const labels = [];
        if (code) labels.push({kind:'type', text:code, title:study.study_type});
        labels.push(...biomarkers.map(text => ({kind:'marker', text, title:text})));
        if (line) labels.push({kind:'line', ...line});
        return labels.map(label => ({...label, fill:LABEL_COLORS[label.kind][0], ink:LABEL_COLORS[label.kind][1]}));
    }

    function createModel(studies, {area, specifics, settings, types}, eligibility) {
        const allTypes = TYPES.every(type => types.includes(type));
        const filtered = studies.filter(study =>
            !isClosed(study) &&
            types.length > 0 && (allTypes || types.includes(study.study_type)) &&
            specifics.some(specific => settings.some(setting => eligibility.matchesScope(study, {area, specific, setting})))
        );
        const bands = specifics.map(specific => {
            const {segments, lanes} = eligibility.mapSegments(filtered, settings, area, specific);
            return {specific, lanes, segments: segments.map(segment => {
                const visibleSettings = settings.slice(segment.start, segment.end);
                const profiles = eligibility.scopedProfiles(segment.study, area, specific)
                    .filter(profile => profile.treatment_settings?.some(setting => visibleSettings.includes(setting)));
                return annotateSegment(segment, profiles, visibleSettings, eligibility);
            })};
        });
        return {area, settings, types, count: filtered.length, bands};
    }

    function descriptionFor(study) {return String(study.subtitle || '').trim() || String(study.map_summary || '').trim();}

    function createAreaModel(studies, {area, types}, eligibility) {
        const allTypes = TYPES.every(type => types.includes(type));
        const settings = eligibility.settingsForAreas(area);
        const bySubtype = new Map();
        let count = 0;
        let hasUnspecifiedSetting = false;
        for (const study of studies) {
            if (isClosed(study) || (!allTypes && !types.includes(study.study_type))) continue;
            const profiles = eligibility.scopedProfiles(study, area);
            if (!profiles.length) continue;
            count++;
            const byStudySubtype = new Map();
            for (const profile of profiles) {
                const allowed = settings.filter(setting => profile.treatment_settings?.includes(setting));
                const subtypes = profile.specific_clinical_areas?.length ? profile.specific_clinical_areas : [''];
                if (!allowed.length) hasUnspecifiedSetting = true;
                for (const subtype of subtypes) {
                    if (!byStudySubtype.has(subtype)) byStudySubtype.set(subtype, {selected: new Set(), profiles: []});
                    const group = byStudySubtype.get(subtype);
                    const groupSettings = allowed.length ? allowed : ['Non specificato'];
                    group.profiles.push({profile, settings: groupSettings});
                    for (const setting of groupSettings) group.selected.add(setting);
                }
            }
            for (const [subtype, group] of byStudySubtype) {
                if (!bySubtype.has(subtype)) bySubtype.set(subtype, []);
                bySubtype.get(subtype).push({study, ...group});
            }
        }
        if (hasUnspecifiedSetting) settings.push('Non specificato');
        const bands = [...bySubtype.entries()]
            .sort(([a],[b]) => Number(!a) - Number(!b) || a.localeCompare(b, 'it'))
            .map(([subtype, entries]) => ({
                specific: subtype || 'Sottotipo non specificato',
                segments: entries.flatMap(({study, selected, profiles}) => {
                    const segments = [];
                    settings.forEach((setting, index) => {
                        if (!selected.has(setting)) return;
                        const last = segments.at(-1);
                        if (last?.end === index && setting !== 'Non specificato') last.end++;
                        else segments.push({study, start: index, end: index + 1});
                    });
                    return segments.map(segment => {
                        const visibleSettings = settings.slice(segment.start, segment.end);
                        const scoped = profiles.filter(group => group.settings.some(setting => visibleSettings.includes(setting))).map(group => group.profile);
                        return annotateSegment(segment, scoped, visibleSettings, eligibility);
                    });
                })
            }));
        if (!bands.length) bands.push({specific: 'Tutti i sottotipi', segments: []});
        return {area, settings, types, count, bands};
    }

    function packCards(cards, lanes, gap) {
        const occupied = lanes.map(count => Array.from({length:count}, () => []));
        const ordered = [...cards].sort((a,b) => (b.end - b.start) - (a.end - a.start) || b.h - a.h);
        return ordered.map(card => {
            const candidates = card.laneCount > 1 ? occupied[card.start].map(lane => [lane]) : [occupied.slice(card.start, card.end).flat()];
            const slots = candidates.map((candidate,lane) => {
                const rows = candidate.flat();
                const starts = [0, ...rows.map(row => row.end + gap)].sort((a,b) => a - b);
                const offset = starts.find(start => rows.every(row => start + card.h + gap <= row.start || start >= row.end + gap));
                return {candidate,lane,offset};
            });
            const {candidate,lane,offset} = slots.reduce((best,slot) => slot.offset < best.offset ? slot : best);
            for (const rows of candidate) rows.push({start:offset, end:offset + card.h});
            return {...card, lane, offset};
        });
    }

    function createPdf(model, {jsPDF, titleSize = 14, subtitleSize = 11, showSubtitles = true, stackBands = false, colors = () => ({border:'#64748b'})}) {
        const clean = value => String(value || '')
            .replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u202f\u00a0]/g, ' ')
            .replace(/≥/g, '>=').replace(/≤/g, '<=').replace(/→/g, '->').replace(/α/g, 'alfa').replace(/β/g, 'beta');
        const pdfColor = value => {
            const hsl = /^hsl\((\d+),\s*(\d+)%,\s*(\d+)%\)$/.exec(value);
            if (!hsl) return value;
            const hue = Number(hsl[1]), saturation = Number(hsl[2]) / 100, lightness = Number(hsl[3]) / 100;
            const a = saturation * Math.min(lightness, 1 - lightness);
            return '#' + [0,8,4].map(n => {const k = (n + hue / 30) % 12; return Math.round(255 * (lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2,'0');}).join('');
        };
        const doc = new jsPDF({orientation:'landscape', unit:'pt', format:'a3'});
        const margin = 20, panelGap = 10;
        const width = doc.internal.pageSize.getWidth(), height = doc.internal.pageSize.getHeight();
        const available = width - 2 * margin;
        const baseTitle = Math.max(9, Math.min(18, Number(titleSize) * 0.75));
        const baseSubtitle = Math.max(8, Math.min(15, Number(subtitleSize) * 0.75));
        const descriptionLeading = 1.12;
        const descriptionWidthScale = 0.92;
        const typeLabel = TYPES.every(type => model.types.includes(type)) ? 'Tutte le tipologie (anche non specificate)' : model.types.join(' / ');
        function wrap(text, size, w, weight) {
            doc.setFont('helvetica', weight);
            doc.setFontSize(size);
            return doc.splitTextToSize(clean(text), Math.max(1, w));
        }
        const filterLines = wrap(typeLabel + ' | ' + model.count + ' studi | Bordo tratteggiato: in attivazione | ' + TYPE_KEY, 8, available, 'normal');
        const top = margin + 18 + filterLines.length * 10 + 7;
        const nonemptyBands = model.bands.filter(band => band.segments.length);
        const modelBands = nonemptyBands.length ? nonemptyBands : [{specific:'Tutti i sottotipi', segments:[]}];
        const hasDescriptions = showSubtitles && nonemptyBands.some(band => band.segments.some(segment => descriptionFor(segment.study)));
        const cardLoad = ({study}) => 48 + String(study.title || '').length + (showSubtitles ? descriptionFor(study).length : 0);

        function distributeWidth(total, minima, demand) {
            const remainder = total - minima.reduce((sum,value) => sum + value, 0);
            const weight = demand.reduce((sum,value) => sum + value, 0);
            return remainder > 0 && weight ? minima.map((min,i) => min + remainder * demand[i] / weight) : minima.map(() => total / minima.length);
        }

        function shapeTitle(segment, w, titleFont) {
            const title = wrap(segment.study.title, titleFont, w, 'bold');
            let rows = title.length;
            const chips = [];
            const chipFont = titleFont * 0.85;
            const labels = cardLabels(segment);
            if (labels.length) {
                let offset = doc.getTextWidth(title.at(-1)) + 3;
                const padding = Math.min(3, titleFont * 0.25);
                for (const label of labels) {
                    const lines = wrap(label.text, chipFont, w - 2 * padding, 'bold');
                    for (const line of lines) {
                        const chipWidth = doc.getTextWidth(line) + 2 * padding;
                        if (offset + chipWidth > w) {
                            rows++;
                            offset = 0;
                        }
                        chips.push({line, row: rows - 1, offset, width: chipWidth, padding, fill:label.fill, ink:label.ink});
                        offset += chipWidth + 3;
                    }
                }
            }
            return {title, rows, chips, chipFont};
        }

        function plan(pageBands, panelColumns, scale, weighted) {
            const gap = 2.2 * scale, padding = 2.3 * scale;
            const panelSpace = available - panelGap * (panelColumns - 1);
            const panelWidths = Array(panelColumns).fill(panelSpace / panelColumns);
            if (weighted && panelColumns > 1) {
                const demand = pageBands.slice(0,panelColumns).map(band => band.segments.reduce((sum,segment) => sum + cardLoad(segment),0));
                panelWidths.splice(0,panelColumns,...distributeWidth(panelSpace,panelWidths.map(width => width * 0.55),demand));
            }
            const panelOffsets = [margin];
            panelWidths.forEach(width => panelOffsets.push(panelOffsets.at(-1) + width + panelGap));
            const titleFont = baseTitle * scale, subFont = baseSubtitle * scale;
            const lineHeight = titleFont * 1.16;
            const descriptionGap = 1.25 * scale;
            const bands = [];
            let batchY = top;
            const columnBottoms = Array(panelColumns).fill(top);
            for (let batch = 0; batch < pageBands.length; batch += panelColumns) {
                let batchHeight = 0;
                for (let i = 0; i < panelColumns && batch + i < pageBands.length; i++) {
                    const panel = stackBands ? columnBottoms.indexOf(Math.min(...columnBottoms)) : i;
                    const y = stackBands ? columnBottoms[panel] : batchY;
                    const band = pageBands[batch + i];
                    const x = panelOffsets[panel], panelWidth = panelWidths[panel];
                    const specificLines = wrap(band.specific || 'Tutti i sottotipi', 10, panelWidth, 'bold');
                    const headingY = y + specificLines.length * 12 + 2;
                    const cardsTop = headingY + 18;
                    const usableWidth = panelWidth - gap * (model.settings.length - 1);
                    let widths = model.settings.map(() => usableWidth / Math.max(1,model.settings.length));
                    if (stackBands && band.segments.length && widths.length > 1) {
                        const demand = widths.map(() => 0);
                        for (const segment of band.segments) {
                            const span = segment.end - segment.start;
                            for (let col = segment.start; col < segment.end; col++) demand[col] += cardLoad(segment) / span;
                        }
                        doc.setFont('helvetica','bold');doc.setFontSize(8);
                        const minima = model.settings.map((label,i)=>Math.max(demand[i] ? usableWidth / widths.length * 0.4 : 0, doc.getTextWidth(clean(label)) + 8));
                        widths = distributeWidth(usableWidth,minima,weighted ? demand : demand.map(Math.sqrt));
                    }
                    const offsets = [0];
                    widths.forEach(value=>offsets.push(offsets.at(-1)+value+gap));
                    const lanes = widths.map((width,i) => weighted && width >= 320 && band.segments.filter(segment => segment.start === i && segment.end === i + 1).length >= 10 ? 2 : 1);
                    const measured = band.segments.map(segment => {
                        const {start,end} = segment;
                        const laneCount = end === start + 1 ? lanes[start] : 1;
                        const w = (offsets[end] - offsets[start]) / laneCount - gap;
                        const heading = shapeTitle(segment, w - 2 * padding, titleFont);
                        const description = descriptionFor(segment.study);
                        const subtitle = showSubtitles && description ? wrap(description, subFont, (w - 2 * padding) / descriptionWidthScale, 'normal') : [];
                        const h = 2 * padding + heading.rows * lineHeight + (subtitle.length ? descriptionGap + subtitle.length * subFont * descriptionLeading : 0);
                        return {...segment, w, h, heading, subtitle, laneCount};
                    });
                    const cards = packCards(measured, lanes, gap);
                    let bottom = cardsTop + (cards.length ? 0 : 15);
                    for (const card of cards) {
                        card.x = offsets[card.start] + card.lane * (card.w + gap);
                        card.y = cardsTop + card.offset;
                        bottom = Math.max(bottom, card.y + card.h + gap);
                    }
                    bands.push({...band, x, y, widths, offsets, specificLines, headingY, cards});
                    batchHeight = Math.max(batchHeight, bottom - y);
                    if (stackBands) columnBottoms[panel] = bottom + 6;
                }
                batchY += batchHeight + 6;
            }
            const bottom = stackBands ? Math.max(...columnBottoms) : batchY;
            return {panelColumns, titleFont, subFont, lineHeight, descriptionGap, bands, padding, bottom, scale};
        }

        function fit(pageBands) {
            const choices = [];
            for (let columns = 1; columns <= Math.min(3, Math.max(1, pageBands.length)); columns++) {
                for (const weighted of stackBands ? [false,true] : [false]) {
                    const full = plan(pageBands, columns, 1, weighted);
                    if (full.bottom <= height - margin) {
                        choices.push(full);
                        break;
                    }
                    let low = 0.05, high = 1;
                    if (plan(pageBands, columns, low, weighted).bottom > height - margin) continue;
                    for (let i = 0; i < 14; i++) {
                        const mid = (low + high) / 2;
                        if (plan(pageBands, columns, mid, weighted).bottom <= height - margin) low = mid;
                        else high = mid;
                    }
                    choices.push(plan(pageBands, columns, low, weighted));
                }
            }
            return choices.sort((a,b) => b.scale - a.scale || b.panelColumns - a.panelColumns)[0];
        }

        const readableScale = hasDescriptions ? Math.min(1, 7.5 / baseSubtitle) : Math.min(1, 10 / baseTitle);
        let single = fit(modelBands);
        if (stackBands && modelBands.length > 2 && (!single || single.scale < readableScale)) {
            const byLoad = modelBands.map(band => ({band, load:band.segments.reduce((sum,segment) => sum + cardLoad(segment),0)}))
                .sort((a,b) => b.load - a.load).map(({band}) => band);
            const balanced = fit([byLoad[0], byLoad.at(-1), ...byLoad.slice(1,-1)]);
            if (balanced && (!single || balanced.scale > single.scale)) single = balanced;
        }
        let pages = single ? [single] : [];
        if ((!single || single.scale < readableScale) && modelBands.length > 1) {
            let bestScale = single?.scale ?? 0;
            const partitions = [];
            for (let split = 1; split < modelBands.length; split++) {
                partitions.push([modelBands.slice(0, split), modelBands.slice(split)]);
            }
            if (modelBands.length > 2) {
                const largest = [...modelBands].sort((a,b)=>b.segments.length-a.segments.length)[0];
                partitions.push([[largest],modelBands.filter(band=>band!==largest)]);
            }
            for (const [leftBands,rightBands] of partitions) {
                const left = fit(leftBands), right = fit(rightBands);
                if (!left || !right) continue;
                const scale = Math.min(left.scale, right.scale);
                if (scale <= bestScale + 0.001) continue;
                pages = [left, right];
                bestScale = scale;
            }
        }
        if (!pages.length) throw Error('La selezione supera lo spazio disponibile in due fogli A3. Riduci il numero di sottotipi o setting.');

        function drawPage(page, index) {
            const {padding, titleFont, subFont, lineHeight, descriptionGap} = page;
            doc.setTextColor('#134e4a');doc.setFont('helvetica','bold');doc.setFontSize(14);
            doc.text(clean('Mappa studi - ' + model.area), margin, margin + 11, {horizontalScale:1});
            doc.setTextColor('#475569');doc.setFont('helvetica','normal');doc.setFontSize(8);
            filterLines.forEach((line,i) => doc.text(line, margin, margin + 25 + i * 10));
            for (const band of page.bands) {
                const color = pdfColor(colors(model.area, band.specific).border);
                doc.setTextColor(color);doc.setFont('helvetica','bold');doc.setFontSize(10);
                band.specificLines.forEach((line,i) => doc.text(line, band.x, band.y + 10 + i * 12));
                model.settings.forEach((setting,i) => {
                    const x = band.x + band.offsets[i];
                    const columnWidth = band.widths[i];
                    doc.setFillColor('#f1f5f9');doc.roundedRect(x,band.headingY,columnWidth,16,2,2,'F');
                    doc.setTextColor('#334155');doc.setFontSize(8);
                    doc.text(clean(setting),x + columnWidth / 2,band.headingY + 11,{align:'center'});
                });
                if (!band.cards.length) {
                    doc.setFont('helvetica','normal');doc.setFontSize(8);
                    doc.text('Nessuno studio per questa selezione',band.x,band.headingY + 30);
                }
                for (const card of band.cards) {
                    const x = band.x + card.x;
                    doc.setDrawColor(color);doc.setFillColor('#ffffff');doc.setLineWidth(0.7);
                    doc.setLineDashPattern(String(card.study.status || '').toLowerCase() === 'in_attivazione' ? [3,2] : [],0);
                    doc.roundedRect(x,card.y,card.w,card.h,3,3,'FD');doc.setLineDashPattern([],0);
                    const textTop = card.y + padding;
                    doc.setTextColor('#0f172a');doc.setFont('helvetica','bold');doc.setFontSize(titleFont);
                    card.heading.title.forEach((line,row) => doc.text(line, x + padding, textTop + row * lineHeight + titleFont * 0.86, {horizontalScale:1}));
                    if (card.heading.chips.length) {
                        doc.setFontSize(card.heading.chipFont);
                        for (const chip of card.heading.chips) {
                            const chipX = x + padding + chip.offset;
                            const chipY = textTop + chip.row * lineHeight;
                            doc.setFillColor(chip.fill);doc.roundedRect(chipX, chipY, chip.width, titleFont * 1.02, 1, 1, 'F');
                            doc.setTextColor(chip.ink);doc.text(chip.line, chipX + chip.padding, chipY + titleFont * 0.79);
                        }
                    }
                    if (card.subtitle.length) {
                        const y = textTop + card.heading.rows * lineHeight + descriptionGap + subFont * 0.86;
                        doc.setTextColor('#334155');doc.setFont('helvetica','normal');doc.setFontSize(subFont);
                        card.subtitle.forEach((line,i) => doc.text(line, x + padding, y + i * subFont * descriptionLeading, {horizontalScale:descriptionWidthScale}));
                    }
                }
            }
            doc.setFont('helvetica','normal');doc.setFontSize(7);doc.setTextColor('#64748b');
            doc.text('Criteri di eleggibilità e stato di arruolamento nella scheda studio.',margin,height - 8,{horizontalScale:1});
            if (pages.length > 1) doc.text(`${index + 1} / ${pages.length}`, width - margin, height - 8, {align:'right'});
        }
        pages.forEach((page,index) => {
            if (index) doc.addPage('a3','landscape');
            drawPage(page,index);
        });
        doc.setProperties({title:'Mappa studi - ' + model.area,subject:'A3 orizzontale',creator:'TRIALS'});
        doc.mapPrintInfo = {orientation:'landscape', title_pt:Math.min(...pages.map(page=>page.titleFont)), subtitle_pt:showSubtitles?Math.min(...pages.map(page=>page.subFont)):null, cards:model.bands.reduce((n,band)=>n+band.segments.length,0), pages:pages.length, format:'a3', panel_columns:pages[0].panelColumns};
        return doc;
    }
    root.TrialsStudyMap = Object.freeze({TYPES, TYPE_KEY, createModel, createAreaModel, descriptionFor, cardLabels, packCards, createPdf});
})(globalThis);

import {createHash, randomUUID} from 'node:crypto';
import {setImmediate} from 'node:timers/promises';
import {jsPDF} from 'jspdf';
import '../public/js/study-eligibility.js';
import '../public/js/study-map.js';
import {AREAS, TYPES} from './admin-core.js';
import {SEARCH_SQL} from './study-reads.js';

const slug = value => String(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const presets = AREAS.flatMap(area => [
	{key: `${slug(area)}-tutti`, area, label: 'Tutte le tipologie', types: TYPES},
	{key: `${slug(area)}-interventistici`, area, label: 'Solo interventistici', types: TYPES.filter(type => type.startsWith('Interventistico'))}
].map(preset => ({...preset, name: `${area} · ${preset.label}`, filename: `mappa-${preset.key}.pdf`})));
const presetsByKey = new Map(presets.map(preset => [preset.key, preset]));
const MAP_SCOPE = 'arruolamento_non_terminato';

export function resolveMapSelection(keys, records) {
	if (!Array.isArray(keys) || !keys.length || keys.some(key => typeof key !== 'string')) {
		throw Error('Seleziona almeno una mappa da allegare.');
	}
	const profiles = new Map(records.filter(record => record.kind === 'profile').map(record => [`profile:${record.id}`, record]));
	return [...new Set(keys)].sort().map(key => {
		const preset = presetsByKey.get(key);
		if (preset) return {...preset, preset: true};
		const record = profiles.get(key);
		if (!record) throw Error('Una delle mappe selezionate non è più disponibile.');
		return {key, profile: record.data, filename: `mappa-${slug(record.data.name) || 'personalizzata'}-${record.id.slice(0, 8)}.pdf`};
	});
}

function renderMap(studies, map) {
	const {TrialsStudyMap: renderer, TrialsEligibility: eligibility} = globalThis;
	const model = map.preset ? renderer.createAreaModel(studies, map, eligibility) : renderer.createModel(studies, map.profile, eligibility);
	if (!model.count && !map.preset) throw Error('Nessuno studio nella selezione: PDF non generato.');
	const contentHash = `${MAP_SCOPE}:${createHash('sha256').update(JSON.stringify(model)).digest('hex')}`;
	const doc = renderer.createPdf(model, {jsPDF, showSubtitles: true, stackBands: true});
	return {pdf: Buffer.from(doc.output('arraybuffer')), contentHash, info: {...doc.mapPrintInfo, studies: model.count, scope: MAP_SCOPE}};
}

export async function buildMap(db, filters) {
	const {rows} = await db.query(SEARCH_SQL);
	return renderMap(rows, {profile: filters});
}

export async function archiveMap(db, filters, built) {
	const id = randomUUID();
	await db.query('INSERT INTO trials_map_documents(id,name,filters,content_hash,pdf,print_info) VALUES ($1,$2,$3,$4,$5,$6)', [id, filters.name, filters, built.contentHash, built.pdf, built.info]);
	return {id, name: filters.name, print_info: built.info};
}

export async function listPresetMaps(db) {
	const {rows} = await db.query("SELECT map_key,refreshed_at,print_info FROM trials_preset_map_documents WHERE print_info->>'scope'=$1",[MAP_SCOPE]);
	const saved = new Map(rows.map(row => [row.map_key, row]));
	return presets.map(({key, area, label, name}) => ({key, area, label, name, ...saved.get(key)}));
}

export async function getPresetMap(db, key) {
	const preset = presetsByKey.get(key);
	if (!preset) return null;
	const [{pdf,filename}] = await buildSelection(db, [{...preset,preset:true}]);
	return {pdf,filename};
}

async function buildSelection(db, maps) {
	const refreshedAt = new Date().toISOString();
	const {rows} = await db.query(SEARCH_SQL);
	const built = [];
	for (const map of maps) {
		await setImmediate();
		built.push({...map, ...renderMap(rows, map)});
	}
	const standard = built.filter(map => map.preset).map(map => ({
		map_key: map.key, print_info: map.info, encoded: map.pdf.toString('base64')
	}));
	if (standard.length) {
		await db.query(`INSERT INTO trials_preset_map_documents(map_key,refreshed_at,pdf,print_info)
			SELECT map_key,$2,decode(encoded,'base64'),print_info
			FROM jsonb_to_recordset($1::jsonb) AS a(map_key text,encoded text,print_info jsonb)
			ON CONFLICT(map_key) DO UPDATE SET refreshed_at=EXCLUDED.refreshed_at,pdf=EXCLUDED.pdf,print_info=EXCLUDED.print_info
			WHERE trials_preset_map_documents.refreshed_at<=EXCLUDED.refreshed_at`, [JSON.stringify(standard), refreshedAt]);
	}
	return built;
}

export async function refreshPresetMaps(db, {onlyMissing = false} = {}) {
	let maps = presets;
	if (onlyMissing) {
		const {rows} = await db.query("SELECT map_key FROM trials_preset_map_documents WHERE print_info->>'scope'=$1",[MAP_SCOPE]);
		const saved = new Set(rows.map(row => row.map_key));
		maps = maps.filter(map => !saved.has(map.key));
	}
	if (maps.length) await buildSelection(db, maps.map(map => ({...map, preset: true})));
	return maps.length;
}

export function splitPdfAttachments(files) {
	// Raw PDF bytes leave space for base64 encoding and MIME headers in a Gmail message.
	const maxBytes = 17 * 1024 * 1024;
	const maxFiles = 10;
	const parts = [];
	let bytes = 0;
	for (const file of files) {
		const size = file.content.length;
		if (size > maxBytes) throw Error(`Il file ${file.filename} supera la dimensione consentita per un allegato.`);
		if (!parts.length || parts.at(-1).length >= maxFiles || bytes + size > maxBytes) {
			parts.push([]);
			bytes = 0;
		}
		parts.at(-1).push(file);
		bytes += size;
	}
	return parts;
}

export async function prepareJobMaps(db, job) {
	const saved = await db.query('SELECT part,filename,content_hash,pdf FROM trials_mail_job_maps WHERE job_id=$1 ORDER BY position', [job.id]);
	const result = maps => {
		const parts = [];
		for (const map of maps) {
			if (!parts[map.part]) parts[map.part] = [];
			parts[map.part].push({filename: map.filename, content: Buffer.from(map.pdf), contentType: 'application/pdf'});
		}
		const contentHash = createHash('sha256').update(JSON.stringify(maps.map(map => [map.filename, map.content_hash]))).digest('hex');
		return {contentHash, parts};
	};
	if (saved.rows.length) {
		if (saved.rows.every(map => map.content_hash.startsWith(`${MAP_SCOPE}:`))) return result(saved.rows);
		const {rows} = await db.query('SELECT 1 FROM trials_mail_deliveries WHERE job_id=$1 LIMIT 1',[job.id]);
		if (rows.length) throw Object.assign(Error('Invio preparato con la vecchia mappa. Controlla le parti già inviate prima di avviare un nuovo invio.'),{code:'MAP_SNAPSHOT_RETIRED'});
		await db.query('DELETE FROM trials_mail_job_maps WHERE job_id=$1',[job.id]);
	}

	const built = await buildSelection(db, job.data.maps);
	const grouped = splitPdfAttachments(built.map((map, position) => ({position, filename: map.filename, content_hash: map.contentHash, content: map.pdf})));
	const files = grouped.flatMap((group, part) => group.map(({content, ...file}) => ({...file, part, pdf: content})));
	const prepared = result(files);
	if (job.data.only_changed && prepared.contentHash === job.data.previous_hash) return null;

	// Freeze the attachment bytes before sending. A restarted job must use the same maps.
	const batch = files.map(({pdf, ...file}) => ({...file, encoded: pdf.toString('base64')}));
	await db.query(`INSERT INTO trials_mail_job_maps(job_id,position,part,filename,content_hash,pdf)
		SELECT $1,position,part,filename,content_hash,decode(encoded,'base64')
		FROM jsonb_to_recordset($2::jsonb) AS a(position integer,part integer,filename text,content_hash text,encoded text)`, [job.id, JSON.stringify(batch)]);
	return prepared;
}

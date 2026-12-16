import {normalizeMapSummary} from './lib/study-summary.js';
// index.js
import express from "express";
import dotenv from "dotenv";
import pkg from "pg";
import rateLimit from "express-rate-limit";
import expressLayouts from "express-ejs-layouts";
import path from "path";
import { fileURLToPath } from "url";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import {installAdmin} from './lib/admin.js';
import { normalizeProfiles } from "./lib/study-eligibility.js";
import { normalizeWeekSettings } from "./lib/study-weeks.js";
import { createStudyReadHandlers, FILES_META_SQL } from "./lib/study-reads.js";

dotenv.config();

const { Pool } = pkg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// Set only the actual trusted proxy addresses/subnets, or a verified fixed hop count.
if (process.env.TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY.split(',').map(s=>s.trim()));
const PORT = process.env.PORT || 3000;

/* -------------------- PostgreSQL -------------------- */
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000,
  min: 1, // Conserva una connessione gia aperta per le letture dopo inattivita.
  idleTimeoutMillis: 30000,       // Rilascia client inattivi per evitare socket chiusi dal firewall
  connectionTimeoutMillis: 5000,  // Timeout rapido in caso di problemi di rete
  max: 10,
});

const studyReads = createStudyReadHandlers(pool);

pool.on("error", (err) => {
  // Gestisce silenziosamente errori su client inattivi riciclati dal pool
  console.warn("Avviso client PostgreSQL inattivo riciclato:", err.message);
});

async function initDbSchema() {
  try {
    await pool.query(`ALTER TABLE studies ADD COLUMN IF NOT EXISTS map_summary TEXT;`);
    await pool.query(`
      ALTER TABLE studies 
      ADD COLUMN IF NOT EXISTS study_code VARCHAR(255) UNIQUE;
    `);
    await pool.query(`
      ALTER TABLE studies 
      ADD COLUMN IF NOT EXISTS internal_notes TEXT;
    `);
    await pool.query(`
      ALTER TABLE studies 
      ADD COLUMN IF NOT EXISTS pi_contacts TEXT;
    `);
    await pool.query(`
      ALTER TABLE studies 
      ADD COLUMN IF NOT EXISTS protocol_pdf TEXT;
    `);
    await pool.query(`
      ALTER TABLE studies 
      ADD COLUMN IF NOT EXISTS study_schema TEXT;
    `);
    await pool.query(`
      ALTER TABLE studies 
      ADD COLUMN IF NOT EXISTS study_schema_mime VARCHAR(100);
    `);
    await pool.query(`
      ALTER TABLE studies 
      ADD COLUMN IF NOT EXISTS extra_files JSONB DEFAULT '[]'::jsonb;
    `);
    await pool.query(`
      ALTER TABLE studies 
      ADD COLUMN IF NOT EXISTS status VARCHAR(50) NULL;
    `);
    await pool.query(`
      ALTER TABLE studies 
      ADD COLUMN IF NOT EXISTS study_type VARCHAR(100) NULL;
    `);
    await pool.query(`
      ALTER TABLE studies 
      ADD COLUMN IF NOT EXISTS further_specifics JSONB DEFAULT '{}'::jsonb;
    `);
    await pool.query(`
      ALTER TABLE studies 
      ALTER COLUMN status DROP DEFAULT;
    `);
    await pool.query(`ALTER TABLE studies ADD COLUMN IF NOT EXISTS eligibility_profiles JSONB NULL;`);
    // Indici per velocizzare ricerche e subquery
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_study_arms_study_id ON study_arms(study_id);
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_studies_created_at ON studies(created_at ASC);
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_studies_status ON studies(status);
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_studies_study_type ON studies(study_type);
    `);
    console.log("✅ Schema database verificato con successo e indici pronti.");
  } catch (error) {
    console.error("❌ Errore durante la verifica dello schema database:", error);
    throw error;
  }
}
const schemaReady = initDbSchema();

// Heartbeat periodico anti-standby (ogni 4 minuti): mantiene la connessione DB e il processo caldi
setInterval(async () => {
  try {
    await pool.query("SELECT 1");
  } catch (e) {
    // Gestito dal pool
  }
}, 4 * 60 * 1000);

/* -------------------- Autenticazione modifiche (server-side) --------------
 * La password non è più verificata solo nel browser (bypassabile da
 * chiunque ispezioni il JS o chiami le API direttamente). Ogni richiesta
 * che CREA/MODIFICA/CANCELLA dati deve includere l'header
 * "x-edit-password" con il valore corretto, verificato qui sul server.
 * La password si imposta come variabile d'ambiente EDIT_PASSWORD
 * (su Coolify: Environment Variables), MAI nel codice.
 */
const EDIT_PASSWORD = process.env.EDIT_PASSWORD || null;

// Limite tentativi: la password è unica e condivisa, quindi senza un
// limite qualcuno potrebbe provarla a forza bruta chiamando le API
// direttamente. Max 20 tentativi ogni 15 minuti per indirizzo IP.
// skipSuccessfulRequests: le richieste con password CORRETTA (risposta 2xx)
// non consumano la quota — solo i tentativi con password ERRATA la
// esauriscono. Così un utente autenticato può fare quante operazioni di
// modifica vuole (es. importare molti eventi/studi) senza essere bloccato,
// mentre chi prova a indovinare la password resta comunque limitato a
// 20 tentativi ogni 15 minuti.
const editAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: "Troppi tentativi. Riprova tra qualche minuto." },
});

function requireEditAuth(req, res, next) {
  if (!EDIT_PASSWORD) {
    console.error(
      "EDIT_PASSWORD non configurata: tutte le operazioni di modifica sono bloccate per sicurezza.",
    );
    return res.status(503).json({
      error:
        "Modifica non disponibile: password di modifica non configurata sul server.",
    });
  }
  const provided = req.get("x-edit-password");
  if (provided !== EDIT_PASSWORD) {
    return res.status(403).json({ error: "Password non valida." });
  }
  next();
}

/* -------------------- Whitelist valori enum (validazione server-side) --------------
 * Il frontend valida già questi campi, ma un client "onesto" non è l'unico
 * modo di raggiungere le API: chiunque può chiamarle direttamente. Questi
 * controlli sono una seconda linea di difesa lato server.
 */
const ALLOWED_CLINICAL_AREAS = [
  "Mammella",
  "Polmone",
  "Gastro-Intestinale",
  "Ginecologico",
  "Prostata e Vie Urinarie",
  "Melanoma e Cute",
  "Testa-Collo",
  "Fase 1",
  "Altro",
];
const ALLOWED_TREATMENT_SETTINGS = ["Metastatico", "Localmente Avanzato", "Adiuvante", "Neo-adiuvante"];
const ALLOWED_STUDY_STATUSES = ["in_attivazione", "attivo", "arruolamento_terminato"];
const ALLOWED_STUDY_TYPES = [
  "Osservazionale",
  "Interventistico senza farmaco",
  "Interventistico con farmaco",
];
const ALLOWED_EVENT_TYPES = [
  "oncological_visit",
  "blood_test",
  "radiology",
  "therapy",
  "custom",
];

/* -------------------- Middleware -------------------- */
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(expressLayouts);
app.use(express.static(path.join(__dirname, "public")));
app.use(express.json({ limit: '50mb' }));
// La cache riguarda soltanto il catalogo degli studi, mai i profili dei pazienti.
app.use("/api/studies", (req, res, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    res.on("finish", () => { if (res.statusCode >= 200 && res.statusCode < 300) studyReads.invalidate(); });
  }
  next();
});

await schemaReady;
await installAdmin(app,pool);

/* -------------------- Helpers -------------------- */
function toIntOrNull(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? null : n;
}
function toBool(v) {
  return v === true || v === "true" || v === 1 || v === "1";
}
function toBillingOrNull(v) {
  const s = String(v ?? "")
    .trim()
    .toUpperCase();
  if (s === "SSN") return "SSN";
  if (s === "SP") return "SP";
  return null;
}
function toStrOrNull(v) {
  const s = String(v ?? "").trim();
  return s.length ? s : null;
}

/** Normalizza il payload che arriva dal form della timeline (solo campi "a giorni"). */
function sanitizeEvent(body, studyId) {
  const one_shot = toBool(body.one_shot);

  // arm_codes: se non arriva nulla → ALL
  let arm_codes = ["ALL"];
  if (Array.isArray(body.arm_codes) && body.arm_codes.length > 0) {
    arm_codes = body.arm_codes;
  }

  return {
    study_id: studyId,
    event_type: body.event_type || "custom",
    title: toStrOrNull(body.title),
    notes: toStrOrNull(body.notes),
    indications: toStrOrNull(body.indications),

    billing: toBillingOrNull(body.billing),

    arm_codes,

    one_shot,

    at_day: one_shot ? toIntOrNull(body.at_day) : null,
    repeat_every_days: !one_shot ? toIntOrNull(body.repeat_every_days) : null,
    start_day: !one_shot ? toIntOrNull(body.start_day) : null,
    stop_day: !one_shot ? toIntOrNull(body.stop_day) : null,

    window_before_days: toIntOrNull(body.window_before_days),
    window_after_days: toIntOrNull(body.window_after_days),
    window_days: toIntOrNull(body.window_days),
  };
}

/* -------------------- Pagine (EJS) -------------------- */
app.get("/", (_req, res) => res.render("patient"));
app.get("/trial", (_req, res) => res.render("trial"));
app.get("/trials", (_req, res) => res.render("trial"));
app.get("/timeline", (req, res) => {
  const studyId = req.query.study_id || "";
  res.render("timeline", { studyId });
});

/* -------------------- API AUTH -------------------- */
app.post("/api/verify-password", editAuthLimiter, requireEditAuth, (_req, res) => {
  res.json({ ok: true });
});

/* -------------------- API STUDIES -------------------- */
app.get("/api/studies", async (_req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT s.id, s.title, s.subtitle, s.map_summary, s.study_code, s.clinical_areas,
             s.specific_clinical_areas, s.further_specifics, s.treatment_setting, s.eligibility_profiles,
             s.min_treatment_line, s.max_treatment_line, s.internal_notes,
             s.pi_contacts, s.status, s.study_type, s.criteria, s.created_at,
             s.study_schema_mime,
             (s.protocol_pdf IS NOT NULL) AS has_protocol_pdf,
             (s.study_schema IS NOT NULL) AS has_study_schema,
             COALESCE(
               (SELECT json_agg(json_build_object('arm_code', a.arm_code, 'arm_label', a.arm_label) ORDER BY a.sort_order)
                FROM study_arms a WHERE a.study_id = s.id),
               '[]'::json
             ) AS arms
      FROM studies s
      ORDER BY s.created_at ASC
    `);
    res.json(rows || []);
  } catch (error) {
    console.error("Errore GET /api/studies:", error);
    res.status(500).send("Errore recupero studi");
  }
});

app.get("/api/studies/search", studyReads.search);
app.get("/api/studies/:id/details", studyReads.details);

app.get("/api/studies/:id", async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT s.*, 
             COALESCE(
               (SELECT json_agg(json_build_object('arm_code', a.arm_code, 'arm_label', a.arm_label) ORDER BY a.sort_order)
                FROM study_arms a WHERE a.study_id = s.id),
               '[]'::json
             ) AS arms
      FROM studies s
      WHERE s.id = $1
    `, [req.params.id]);
    if (rows.length === 0) return res.status(404).send("Not found");
    res.json(rows[0]);
  } catch (error) {
    console.error("Errore GET /api/studies/:id:", error);
    res.status(500).send("Errore recupero studio");
  }
});

app.post("/api/studies", editAuthLimiter, requireEditAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    const { arms, events, study_code, ...studyData } = req.body;

    // Validazione server-side
    if (!toStrOrNull(studyData.title)) {
      return res.status(400).json({ error: "Il titolo dello studio è obbligatorio." });
    }

    // Controllo unicità study_code (se inserito)
    const cleanCode = study_code && study_code.trim() !== '' ? study_code.trim() : null;
    if (cleanCode) {
      const checkCode = await client.query(
        'SELECT id FROM studies WHERE LOWER(study_code) = LOWER($1) AND id != $2',
        [cleanCode, studyData.id || 0]
      );
      if (checkCode.rows.length > 0) {
        return res.status(400).json({ 
          error: `Il codice studio "${cleanCode}" è già in uso su un altro studio.` 
        });
      }
    }

    if (
      studyData.clinical_areas !== undefined &&
      (!Array.isArray(studyData.clinical_areas) ||
        !studyData.clinical_areas.every((a) => ALLOWED_CLINICAL_AREAS.includes(a)))
    ) {
      return res.status(400).json({ error: "clinical_areas contiene valori non validi." });
    }
    if (
      studyData.treatment_setting !== undefined &&
      studyData.treatment_setting !== null &&
      studyData.treatment_setting !== "" &&
      !ALLOWED_TREATMENT_SETTINGS.includes(studyData.treatment_setting)
    ) {
      return res.status(400).json({ error: "treatment_setting non valido." });
    }
    try { Object.assign(studyData, normalizeProfiles(studyData), normalizeMapSummary(studyData)); }
    catch(error) { return res.status(400).json({error:error.message}); }
    const weeks = normalizeWeekSettings(studyData);
    if (weeks.error) return res.status(400).json({ error: weeks.error });
    Object.assign(studyData, weeks.settings);

    if (studyData.study_type !== undefined) {
      const cleanStudyType = toStrOrNull(studyData.study_type);
      if (cleanStudyType && !ALLOWED_STUDY_TYPES.includes(cleanStudyType)) {
        return res.status(400).json({ error: "study_type non valido." });
      }
      studyData.study_type = cleanStudyType;
    }

    await client.query("BEGIN");

    // Processamento e compressione file all'inserimento
    let protocolPdfData = studyData.protocol_pdf;
    if (protocolPdfData) {
      protocolPdfData = await compressPdf(protocolPdfData);
    }

    let extraFilesData = studyData.extra_files || [];
    if (Array.isArray(extraFilesData) && extraFilesData.length > 0) {
      for (let i = 0; i < extraFilesData.length; i++) {
        let f = extraFilesData[i];
        if (f.data && f.mime) {
          if (f.mime.startsWith("image/")) {
            const comp = await compressExtraImage(f.data, f.mime);
            f.data = comp.data;
            f.mime = comp.mime;
          } else if (f.mime === "application/pdf") {
            f.data = await compressPdf(f.data);
          }
        }
      }
    }

    // Prepara i dati inclusi study_code
    const fullData = { 
      ...studyData, 
      study_code: cleanCode, 
      protocol_pdf: protocolPdfData || null,
      extra_files: extraFilesData
    };
    const columns = Object.keys(fullData);
    const values = columns.map((c) =>
      c === "eligibility_profiles" ? (fullData[c] === null ? null : JSON.stringify(fullData[c])) : (c === "criteria" || c === "extra_files" || c === "further_specifics") ? JSON.stringify(fullData[c] ?? (c === "further_specifics" ? {} : [])) : fullData[c],
    );
    const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");

    const insertStudySQL = columns.length
      ? `INSERT INTO studies (${columns.join(", ")}) VALUES (${placeholders}) RETURNING *`
      : `INSERT INTO studies DEFAULT VALUES RETURNING *`;

    const { rows } = await client.query(insertStudySQL, values);
    const study = rows[0];

    // Se sono stati inviati bracci → inseriscili
    if (Array.isArray(arms) && arms.length > 0) {
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i];
        await client.query(
          `INSERT INTO study_arms (study_id, arm_code, arm_label, sort_order) VALUES ($1, $2, $3, $4)`,
          [study.id, a.arm_code, a.arm_label, i + 1],
        );
      }
    }

    // Se sono stati inviati eventi (import JSON) → inseriscili in study_events
    if (Array.isArray(events) && events.length > 0) {
      for (const ev of events) {
        const sanitized = sanitizeEvent(ev, study.id);
        const evCols = Object.keys(sanitized);
        const evVals = evCols.map(c => sanitized[c]);
        const evPlaceholders = evCols.map((_, i) => `$${i + 1}`).join(", ");
        await client.query(
          `INSERT INTO study_events (${evCols.join(", ")}) VALUES (${evPlaceholders})`,
          evVals,
        );
      }
    }

    await client.query("COMMIT");
    res.json(study);
  } catch (e) {
    await client.query("ROLLBACK");
    console.error("POST /api/studies exception:", e);
    res.status(500).send("Errore creazione studio");
  } finally {
    client.release();
  }
});

app.delete("/api/studies/:id", editAuthLimiter, requireEditAuth, async (req, res) => {
  try {
    await pool.query("DELETE FROM studies WHERE id = $1", [req.params.id]);
    res.sendStatus(204);
  } catch (error) {
    console.error("Errore DELETE /api/studies:", error);
    res.status(500).send("Errore eliminazione studio");
  }
});

// Lista bracci di uno studio
app.get("/api/studies/:id/arms", async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM study_arms WHERE study_id = $1 ORDER BY sort_order ASC",
      [req.params.id],
    );
    res.json(rows || []);
  } catch (error) {
    console.error("Errore GET /api/studies/:id/arms:", error);
    res.status(500).send("Errore recupero bracci");
  }
});

// PATCH: aggiorna solo le settimane per ciclo o altri campi dello studio se ESISTE
app.patch("/api/studies/:id", editAuthLimiter, requireEditAuth, async (req, res) => {
  try {
    const id = req.params.id;

    const weeks = normalizeWeekSettings(req.body);
    if (weeks.error) return res.status(400).json({ error: weeks.error });
    const { cycle_weeks, total_weeks } = weeks.settings;
    const cost_center = toStrOrNull(req.body.cost_center);
    const study_code = toStrOrNull(req.body.study_code);
    const internal_notes = toStrOrNull(req.body.internal_notes);
    const pi_contacts = toStrOrNull(req.body.pi_contacts);

    const status = req.body.status !== undefined ? String(req.body.status).trim() : undefined;

    const bodyHasCycle = Object.prototype.hasOwnProperty.call(req.body, "cycle_weeks");
    const bodyHasTotal = Object.prototype.hasOwnProperty.call(req.body, "total_weeks");
    const bodyHasCostCenter = Object.prototype.hasOwnProperty.call(req.body, "cost_center");
    const bodyHasCode = Object.prototype.hasOwnProperty.call(req.body, "study_code");
    const bodyHasNotes = Object.prototype.hasOwnProperty.call(req.body, "internal_notes");
    const bodyHasContacts = Object.prototype.hasOwnProperty.call(req.body, "pi_contacts");
    const bodyHasStatus = Object.prototype.hasOwnProperty.call(req.body, "status");

    const bodyHasSummary = Object.prototype.hasOwnProperty.call(req.body, "map_summary");
    const bodyHasEligibility = Object.prototype.hasOwnProperty.call(req.body, "eligibility_profiles");
    if (!bodyHasSummary && !bodyHasEligibility && !bodyHasCycle && !bodyHasTotal && !bodyHasCostCenter && !bodyHasCode && !bodyHasNotes && !bodyHasContacts && !bodyHasStatus) {
      return res.status(400).json({ error: "Niente da aggiornare" });
    }

    // validazioni

    if (bodyHasStatus && status && !ALLOWED_STUDY_STATUSES.includes(status)) {
      return res.status(400).json({ error: "status non valido (usa: in_attivazione, attivo, arruolamento_terminato)" });
    }

    // 1) verifica che lo studio esista
    const existing = await pool.query("SELECT id, clinical_areas, specific_clinical_areas, treatment_setting, min_treatment_line, max_treatment_line, eligibility_profiles FROM studies WHERE id = $1", [
      id,
    ]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: "Studio non trovato" });
    }

    // 2) verifica duplicato codice
    if (bodyHasCode && study_code) {
      const dupCheck = await pool.query(
        "SELECT id FROM studies WHERE LOWER(study_code) = LOWER($1) AND id <> $2",
        [study_code, id]
      );
      if (dupCheck.rows.length > 0) {
        return res.status(400).json({ error: "Codice studio già esistente." });
      }
    }

    // 3) update solo dei campi presenti nella richiesta originale
    const patch = {};
    try { Object.assign(patch, normalizeProfiles(req.body, existing.rows[0]), normalizeMapSummary(req.body)); }
    catch(error) { return res.status(400).json({error:error.message}); }
    if (bodyHasCycle) patch.cycle_weeks = cycle_weeks;
    if (bodyHasTotal) patch.total_weeks = total_weeks;
    if (bodyHasCostCenter) patch.cost_center = cost_center;
    if (bodyHasCode) patch.study_code = study_code;
    if (bodyHasNotes) patch.internal_notes = internal_notes;
    if (bodyHasContacts) patch.pi_contacts = pi_contacts;
    if (bodyHasStatus) patch.status = status;

    const setCols = Object.keys(patch);
    const setClause = setCols
      .map((col, i) => `${col} = $${i + 1}`)
      .join(", ");
    const values = setCols.map((col) => col === "eligibility_profiles" ? JSON.stringify(patch[col]) : patch[col]);

    const returning = setCols.length === 1 && setCols[0] === "map_summary" ? "id, map_summary" : "*";
    const { rows } = await pool.query(
      `UPDATE studies SET ${setClause} WHERE id = $${setCols.length + 1} RETURNING ${returning}`,
      [...values, id],
    );

    return res.status(200).json(rows[0]);
  } catch (e) {
    console.error("PATCH /api/studies/:id exception:", e);
    if (e.code === "23505") {
      return res.status(400).json({ error: "Codice studio già esistente." });
    }
    return res.status(500).json({ error: "Errore interno" });
  }
});

// PUT: aggiorna interamente lo studio se ESISTE
app.put("/api/studies/:id", editAuthLimiter, requireEditAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    const id = parseInt(req.params.id, 10);
    const { arms, events, ...rawStudyData } = req.body;

    // 1) verifica esistenza
    const existing = await client.query("SELECT id, clinical_areas, specific_clinical_areas, treatment_setting, min_treatment_line, max_treatment_line, eligibility_profiles FROM studies WHERE id = $1", [id]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: "Studio non trovato" });
    }

    // 2) validazioni
    if (rawStudyData.title !== undefined && !toStrOrNull(rawStudyData.title)) {
      return res.status(400).json({ error: "Il titolo dello studio è obbligatorio." });
    }

    const study_code = toStrOrNull(rawStudyData.study_code);
    if (study_code) {
      const dupCheck = await client.query(
        "SELECT id FROM studies WHERE LOWER(study_code) = LOWER($1) AND id <> $2",
        [study_code, id]
      );
      if (dupCheck.rows.length > 0) {
        return res.status(400).json({ error: "Codice studio già esistente." });
      }
    }

    // Gestione file: aggiorna solo se un nuovo file è stato inviato
    const studyData = { ...rawStudyData };

    try { Object.assign(studyData, normalizeProfiles(studyData, existing.rows[0]), normalizeMapSummary(studyData)); }
    catch(error) { return res.status(400).json({error:error.message}); }
    const weeks = normalizeWeekSettings(studyData);
    if (weeks.error) return res.status(400).json({ error: weeks.error });
    Object.assign(studyData, weeks.settings);

    if (studyData.study_type !== undefined) {
      const cleanStudyType = toStrOrNull(studyData.study_type);
      if (cleanStudyType && !ALLOWED_STUDY_TYPES.includes(cleanStudyType)) {
        return res.status(400).json({ error: "study_type non valido." });
      }
      studyData.study_type = cleanStudyType;
    }

    if (studyData.protocol_pdf) {
      studyData.protocol_pdf = await compressPdf(studyData.protocol_pdf);
    } else {
      delete studyData.protocol_pdf;
    }

    if (!studyData.study_schema) {
      delete studyData.study_schema;
      delete studyData.study_schema_mime;
    }

    if (Array.isArray(studyData.extra_files) && studyData.extra_files.length > 0) {
      for (let i = 0; i < studyData.extra_files.length; i++) {
        let f = studyData.extra_files[i];
        if (f.data && f.mime) {
          if (f.mime.startsWith("image/")) {
            const comp = await compressExtraImage(f.data, f.mime);
            f.data = comp.data;
            f.mime = comp.mime;
          } else if (f.mime === "application/pdf") {
            f.data = await compressPdf(f.data);
          }
        }
      }
    } else {
      delete studyData.extra_files;
    }

    await client.query("BEGIN");

    // 3) update
    const jsonCols = ["criteria", "extra_files", "further_specifics", "eligibility_profiles"];
    const columns = Object.keys(studyData);
    if (columns.length > 0) {
      const setClause = columns
        .map((col, i) => `${col} = $${i + 1}`)
        .join(", ");
      const values = columns.map((c) =>
        c === "eligibility_profiles" && studyData[c] === null ? null : jsonCols.includes(c) ? JSON.stringify(studyData[c] ?? []) : studyData[c]
      );
      await client.query(
        `UPDATE studies SET ${setClause} WHERE id = $${columns.length + 1}`,
        [...values, id]
      );
    }

    // 4) bracci
    if (Array.isArray(arms)) {
      await client.query("DELETE FROM study_arms WHERE study_id = $1", [id]);
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i];
        await client.query(
          `INSERT INTO study_arms (study_id, arm_code, arm_label, sort_order) VALUES ($1, $2, $3, $4)`,
          [id, a.arm_code, a.arm_label, i + 1]
        );
      }
    }

    await client.query("COMMIT");

    const { rows } = await client.query("SELECT * FROM studies WHERE id = $1", [id]);
    res.json(rows[0]);
  } catch (e) {
    await client.query("ROLLBACK");
    console.error("PUT /api/studies/:id exception:", e);
    if (e.code === "23505") {
      return res.status(400).json({ error: "Codice studio già esistente." });
    }
    res.status(500).json({ error: "Errore aggiornamento studio: " + e.message });
  } finally {
    client.release();
  }
});

/* -------------------- API TIMELINE -------------------- */
app.get("/api/timeline/:studyId", async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM study_events WHERE study_id = $1 ORDER BY created_at ASC",
      [req.params.studyId],
    );
    res.json(rows || []);
  } catch (error) {
    console.error("Errore GET /api/timeline:", error);
    res.status(500).send("Errore recupero eventi");
  }
});

app.post("/api/timeline/:studyId", editAuthLimiter, requireEditAuth, async (req, res) => {
  try {
    if (!ALLOWED_EVENT_TYPES.includes(req.body.event_type)) {
      return res.status(400).json({ error: "event_type non valido." });
    }
    const event = sanitizeEvent(req.body, req.params.studyId);
    const columns = Object.keys(event);
    const values = columns.map((c) =>
      c === "arm_codes" ? event[c] : event[c],
    );
    const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");

    const { rows } = await pool.query(
      `INSERT INTO study_events (${columns.join(", ")}) VALUES (${placeholders}) RETURNING *`,
      values,
    );

    res.json(rows[0] || null);
  } catch (error) {
    console.error("Errore POST /api/timeline:", error);
    res.status(500).send("Errore creazione evento");
  }
});

app.patch("/api/timeline/:eventId", editAuthLimiter, requireEditAuth, async (req, res) => {
  try {
    const eventId = req.params.eventId;

    if (
      req.body.event_type !== undefined &&
      !ALLOWED_EVENT_TYPES.includes(req.body.event_type)
    ) {
      return res.status(400).json({ error: "event_type non valido." });
    }

    const rawPatch = {
      event_type: req.body.event_type ?? undefined,
      title: req.body.title !== undefined ? toStrOrNull(req.body.title) : undefined,
      notes: req.body.notes !== undefined ? toStrOrNull(req.body.notes) : undefined,
      indications: req.body.indications !== undefined ? toStrOrNull(req.body.indications) : undefined,
      billing: req.body.billing !== undefined ? toBillingOrNull(req.body.billing) : undefined,

      arm_codes:
        Array.isArray(req.body.arm_codes) && req.body.arm_codes.length > 0
          ? req.body.arm_codes
          : undefined,

      one_shot:
        req.body.one_shot != null ? toBool(req.body.one_shot) : undefined,

      at_day:
        req.body.at_day !== undefined ? toIntOrNull(req.body.at_day) : undefined,
      repeat_every_days:
        req.body.repeat_every_days !== undefined
          ? toIntOrNull(req.body.repeat_every_days)
          : undefined,
      start_day:
        req.body.start_day !== undefined
          ? toIntOrNull(req.body.start_day)
          : undefined,
      stop_day:
        req.body.stop_day !== undefined ? toIntOrNull(req.body.stop_day) : undefined,

      window_before_days:
        req.body.window_before_days !== undefined
          ? toIntOrNull(req.body.window_before_days)
          : undefined,
      window_after_days:
        req.body.window_after_days !== undefined
          ? toIntOrNull(req.body.window_after_days)
          : undefined,
      window_days:
        req.body.window_days !== undefined
          ? toIntOrNull(req.body.window_days)
          : undefined,
    };

    const patch = {};
    Object.keys(rawPatch).forEach((k) => {
      if (rawPatch[k] !== undefined) patch[k] = rawPatch[k];
    });

    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: "Niente da aggiornare" });
    }

    const setCols = Object.keys(patch);
    const setClause = setCols
      .map((col, i) => `${col} = $${i + 1}`)
      .join(", ");
    const values = setCols.map((col) => patch[col]);

    const { rows } = await pool.query(
      `UPDATE study_events SET ${setClause} WHERE id = $${setCols.length + 1} RETURNING *`,
      [...values, eventId],
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: "Evento non trovato" });
    }

    return res.status(200).json(rows[0]);
  } catch (e) {
    console.error("PATCH /api/timeline/:eventId exception:", e);
    return res.status(500).json({ error: "Errore interno" });
  }
});

app.delete("/api/timeline/:eventId", editAuthLimiter, requireEditAuth, async (req, res) => {
  try {
    await pool.query("DELETE FROM study_events WHERE id = $1", [
      req.params.eventId,
    ]);
    res.sendStatus(204);
  } catch (error) {
    console.error("Errore DELETE /api/timeline:", error);
    res.status(500).send("Errore eliminazione evento");
  }
});

/* -------------------- API TIMELINE OVERRIDES -------------------- */
app.get("/api/timeline-overrides/:studyId", async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM study_event_overrides WHERE study_id = $1 ORDER BY created_at ASC",
      [req.params.studyId],
    );
    res.json(rows || []);
  } catch (error) {
    console.error("Errore GET /api/timeline-overrides:", error);
    res.status(500).send("Errore recupero overrides");
  }
});

app.post("/api/timeline-overrides/:studyId", editAuthLimiter, requireEditAuth, async (req, res) => {
  try {
    const studyId = req.params.studyId;

    const event_id = req.body.event_id;
    const day_index = toIntOrNull(req.body.day_index);

    if (!event_id) return res.status(400).json({ error: "event_id mancante" });
    if (!Number.isInteger(day_index) || day_index < 0) {
      return res.status(400).json({ error: "day_index non valido" });
    }

    const patch = {
      study_id: studyId,
      event_id,
      day_index,
      billing: toBillingOrNull(req.body.billing),
      title: toStrOrNull(req.body.title),
      notes: toStrOrNull(req.body.notes),
      indications: toStrOrNull(req.body.indications),
    };

    const hasSomething =
      patch.billing !== null ||
      patch.title !== null ||
      patch.notes !== null ||
      patch.indications !== null;

    if (!hasSomething) {
      return res
        .status(400)
        .json({ error: "Override vuoto: niente da salvare" });
    }

    const columns = Object.keys(patch);
    const values = Object.values(patch);
    const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");
    const updateSet = columns
      .filter((c) => c !== "event_id" && c !== "day_index")
      .map((c) => `${c} = EXCLUDED.${c}`)
      .join(", ");

    const { rows } = await pool.query(
      `INSERT INTO study_event_overrides (${columns.join(", ")})
       VALUES (${placeholders})
       ON CONFLICT (event_id, day_index)
       DO UPDATE SET ${updateSet}
       RETURNING *`,
      values,
    );

    res.status(200).json(rows[0]);
  } catch (e) {
    console.error("POST /api/timeline-overrides exception:", e);
    return res.status(500).json({ error: "Errore interno" });
  }
});

app.delete("/api/timeline-overrides/:overrideId", editAuthLimiter, requireEditAuth, async (req, res) => {
  try {
    await pool.query("DELETE FROM study_event_overrides WHERE id = $1", [
      req.params.overrideId,
    ]);
    res.sendStatus(204);
  } catch (error) {
    console.error("Errore DELETE /api/timeline-overrides:", error);
    res.status(500).send("Errore eliminazione override");
  }
});

/* -------------------- API FILES -------------------- */

/**
 * Comprime un PDF usando pdf-lib: carica, ricostruisce con object streams
 * (compressione struttura ~20-40%) e restituisce il buffer ottimizzato.
 */
async function compressPdf(base64data) {
  try {
    const pure = base64data.replace(/^data:[^;]+;base64,/, "");
    const buf = Buffer.from(pure, "base64");
    // Conserva i byte dei documenti firmati.
    if (/\/ByteRange\s*\[/.test(buf.toString("latin1"))) return base64data;
    const pdfDoc = await PDFDocument.load(buf);
    const compressed = await pdfDoc.save({ useObjectStreams: true, addDefaultPage: false });
    if (compressed.length >= buf.length) return base64data;
    return "data:application/pdf;base64," + Buffer.from(compressed).toString("base64");
  } catch (e) {
    console.warn("PDF compress fallback (originale conservato):", e.message);
    return base64data; // fallback: file originale
  }
}

/**
 * Comprime un'immagine extra allegato con sharp:
 * - JPEG/WebP: qualità 82, nessun resize
 * - PNG: compressione lossless livello 9
 * - PDF: lasciato invariato
 */
async function compressExtraImage(base64data, mimeType) {
  if (!mimeType || mimeType === "application/pdf") return { data: base64data, mime: mimeType };
  try {
    const pure = base64data.replace(/^data:[^;]+;base64,/, "");
    const buf = Buffer.from(pure, "base64");
    let outBuf, outMime;
    if (mimeType === "image/png") {
      outBuf = await sharp(buf).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
      outMime = "image/png";
    } else {
      // JPEG, WebP, altri: converti in JPEG qualità 82
      outBuf = await sharp(buf).jpeg({ quality: 82, progressive: true, mozjpeg: true }).toBuffer();
      outMime = "image/jpeg";
    }
    // Usa il risultato solo se è effettivamente più piccolo
    if (outBuf.length < buf.length) {
      return { data: "data:" + outMime + ";base64," + outBuf.toString("base64"), mime: outMime };
    }
    return { data: base64data, mime: mimeType };
  } catch (e) {
    console.warn("Image compress fallback:", e.message);
    return { data: base64data, mime: mimeType };
  }
}

/* PATCH /api/studies/:id/files
 * Body JSON: { field: "protocol_pdf"|"study_schema"|"extra_files", data: "<base64>", mime: "...", name: "...", action: "add"|"remove", index: N }
 * Autenticato con x-edit-password.
 */
app.patch("/api/studies/:id/files", editAuthLimiter, requireEditAuth, async (req, res) => {
  try {
    const id = req.params.id;
    const { field, data, mime, name, action, index } = req.body;

    const existing = await pool.query(
      field === "extra_files" ? "SELECT id, extra_files FROM studies WHERE id = $1" : "SELECT id FROM studies WHERE id = $1", [id]);
    if (existing.rows.length === 0) return res.status(404).json({ error: "Studio non trovato" });

    if (field === "protocol_pdf") {
      // Comprimi PDF server-side
      const compressedData = data ? await compressPdf(data) : null;
      await pool.query("UPDATE studies SET protocol_pdf = $1 WHERE id = $2", [compressedData, id]);
    } else if (field === "study_schema") {
      // Studio schema: invariato (nessuna compressione)
      await pool.query("UPDATE studies SET study_schema = $1, study_schema_mime = $2 WHERE id = $3", [data || null, mime || null, id]);
    } else if (field === "extra_files") {
      let extras = existing.rows[0].extra_files || [];
      if (!Array.isArray(extras)) extras = [];

      if (action === "remove") {
        extras.splice(index, 1);
      } else {
        if (extras.length >= 4) return res.status(400).json({ error: "Massimo 4 file extra consentiti." });
        // Comprimi immagini extra, PDF invariati
        let finalData = data;
        let finalMime = mime || "application/octet-stream";
        if (data && mime && mime.startsWith("image/")) {
          const result = await compressExtraImage(data, mime);
          finalData = result.data;
          finalMime = result.mime;
        } else if (data && mime === "application/pdf") {
          finalData = await compressPdf(data);
        }
        extras.push({ name: name || "file", mime: finalMime, data: finalData });
      }
      await pool.query("UPDATE studies SET extra_files = $1 WHERE id = $2", [JSON.stringify(extras), id]);
    } else {
      return res.status(400).json({ error: "Campo file non valido." });
    }

    const updated = await pool.query(FILES_META_SQL, [id]);
    res.json(updated.rows[0]);
  } catch (e) {
    console.error("PATCH /api/studies/:id/files exception:", e);
    res.status(500).json({ error: "Errore interno" });
  }
});

/* GET /api/studies/:id/file/:field  → scarica un file
 * field: protocol_pdf | study_schema | extra_N (N = indice 0-based)
 */
app.get("/api/studies/:id/file/:field", studyReads.file);

/* Solo metadati: i dati binari degli allegati non vengono trasferiti al processo Node. */
app.get("/api/studies/:id/files-meta", studyReads.filesMeta);

/* -------------------- Health & diagnostica -------------------- */
app.get("/health", (_req, res) => res.json({ ok: true }));

app.get("/__routes", (_req, res) => {
  const routes = [];
  app._router.stack.forEach((m) => {
    if (m.route && m.route.path) {
      const methods = Object.keys(m.route.methods).join(",").toUpperCase();
      routes.push(`${methods}  ${m.route.path}`);
    }
  });
  res.type("text").send(routes.sort().join("\n"));
});

/* -------------------- Start -------------------- */
await schemaReady;
app.listen(PORT, () => {
  console.log(`✅ Server avviato su http://localhost:${PORT}`);
  console.log(
    "Rotte disponibili (GET): /, /trial, /trials, /timeline?study_id=..., /health",
  );
});

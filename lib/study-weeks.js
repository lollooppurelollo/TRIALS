// Nessun limite clinico convenzionale: sono validi interi positivi o valori mancanti.
export function normalizeWeekSettings(body) {
  const settings = {};
  for (const field of ['cycle_weeks', 'total_weeks']) {
    if (!Object.hasOwn(body, field)) continue;
    const raw = body[field];
    if (raw == null || (typeof raw === 'string' && !raw.trim())) {
      settings[field] = null;
      continue;
    }
    const value = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
    if (!Number.isSafeInteger(value) || value < 1) return {error: `${field}: inserisci un numero intero positivo di settimane.`};
    settings[field] = value;
  }
  return {settings};
}

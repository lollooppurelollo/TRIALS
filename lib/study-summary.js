export function normalizeMapSummary(input) {
    if (!Object.prototype.hasOwnProperty.call(input,'map_summary')) return {};
    if (input.map_summary !== null && typeof input.map_summary !== 'string') throw Error('La sintesi per la mappa deve essere un testo.');
    return {map_summary: input.map_summary?.trim() || null};
}

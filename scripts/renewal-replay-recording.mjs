/**
 * Replaces every provider identifier with a stable placeholder of the same kind,
 * everywhere it occurs. Values, shapes, times and statuses stay as recorded.
 */
const ID =
  /\b(acct|cus|sub_sched|sub|si|price|prod|in|il|req|pi|pm|ch|evt|clock|bpc|pmc|txr|di|promo|seti)_(?:test_)?[A-Za-z0-9]{10,}\b/g;

export function sanitizeRecording(recording) {
  const names = new Map();
  const counts = {};
  const placeholder = (id, kind) => {
    if (!names.has(id)) {
      counts[kind] = (counts[kind] ?? 0) + 1;
      names.set(id, `${kind}_recorded${counts[kind]}`);
    }
    return names.get(id);
  };
  return JSON.parse(JSON.stringify(recording).replace(ID, placeholder));
}

// Product-family matching, same rule as the server (server/src/config/constants.js):
// a product belongs to a family when its name CONTAINS the family's match word.
// Case, extra spaces and the kind of dash (– — -) don't matter.

const modelKey = (name) => String(name || '').toLowerCase().replace(/[‐-―−-]/g, '-').replace(/\s*-\s*/g, ' - ').replace(/\s+/g, ' ').trim();

// The family name if `name` belongs to one of the section's families, else null.
// `families` is appConfig.productFamilies: { printer: [{ name, match }], vacuum: [...] }.
export function matchModel(families, type, name) {
  const key = modelKey(name);
  if (!key) return null;
  return (families?.[type] || []).find((f) => key.includes(modelKey(f.match)))?.name || null;
}

// Which section a product name belongs to, or null.
export function sectionOf(families, name) {
  return Object.keys(families || {}).find((type) => matchModel(families, type, name)) || null;
}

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

// Serial numbers start with a family code (MG20 Mustangg, SK20 Stark, DV20 DEV Printer; set on the
// families as `serialPrefix`). Returns a message when the serial belongs to another family than the
// product or section, '' when it fits or the code is unknown. Same rule as the server.
export function serialMismatch(families, type, productName, serial, sectionLabel) {
  const prefix = String(serial || '').trim().toUpperCase().slice(0, 4);
  if (!prefix) return '';
  for (const [section, list] of Object.entries(families || {})) {
    const owner = list.find((f) => f.serialPrefix === prefix);
    if (!owner) continue;
    if (section !== type) return `This is a ${owner.name} serial number (${prefix}). It does not belong in ${sectionLabel || 'this section'}.`;
    const own = matchModel(families, type, productName);
    if (own && own !== owner.name) return `This is a ${owner.name} serial number (${prefix}), but the product is ${own}.`;
  }
  return '';
}

// Which section a product name belongs to, or null.
export function sectionOf(families, name) {
  return Object.keys(families || {}).find((type) => matchModel(families, type, name)) || null;
}

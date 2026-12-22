// Product types shown on the dashboard and product selection screen.
export const PRODUCT_TYPES = {
  printer: { key: 'printer', label: 'Printers' },
  vacuum: { key: 'vacuum', label: 'Vacuum Cleaners' },
};

// Product families each section handles. A CRM product belongs to a family when its name
// CONTAINS the family's `match` word (any case), e.g. "Mustangg Motor", "CVC- Stark Battery
// Only". Reports keep the full CRM product name; dashboards and filters group by family.
export const PRODUCT_FAMILIES = {
  printer: [{ name: 'DEV Printer', match: 'dev printer', serialPrefix: 'DV20' }],
  vacuum: [
    { name: 'CVC – Mustangg', match: 'mustang', serialPrefix: 'MG20' }, // also covers the "Mustangg" spelling
    { name: 'CVC – Stark', match: 'stark', serialPrefix: 'SK20' },
  ],
};

// Family names per section (dashboard model dropdown, Reports filter, manual product choice).
export const PRODUCT_MODELS = Object.fromEntries(
  Object.entries(PRODUCT_FAMILIES).map(([type, families]) => [type, families.map((f) => f.name)]),
);

// Products offered in "Add customer to CRM". These must exist in the CRM Products list exactly.
export const CRM_PRODUCTS = {
  printer: ['DEV Printer'],
  vacuum: ['CVC – Mustangg Full Product', 'CVC – Stark Full Product'],
};

// Compares names loosely: case, extra spaces and the kind of dash (– — -) don't matter.
const modelKey = (name) => String(name || '').toLowerCase().replace(/[‐-―−-]/g, '-').replace(/\s*-\s*/g, ' - ').replace(/\s+/g, ' ').trim();

// The family name if `name` belongs to one of the section's families, else null.
export function matchModel(type, name) {
  const key = modelKey(name);
  if (!key) return null;
  return (PRODUCT_FAMILIES[type] || []).find((f) => key.includes(modelKey(f.match)))?.name || null;
}

// Serial numbers start with a family code (MG20 Mustangg, SK20 Stark, DV20 DEV Printer).
// Returns a message when the serial belongs to another family than the product (or section),
// '' when it fits or the code is not a known one. Same rule as client/src/utils/products.js.
export function serialMismatch(type, productName, serial) {
  const prefix = String(serial || '').trim().toUpperCase().slice(0, 4);
  if (!prefix) return '';
  for (const [section, families] of Object.entries(PRODUCT_FAMILIES)) {
    const owner = families.find((f) => f.serialPrefix === prefix);
    if (!owner) continue;
    if (section !== type) return `This is a ${owner.name} serial number (${prefix}). It does not belong in ${PRODUCT_TYPES[type].label}.`;
    const own = matchModel(type, productName);
    if (own && own !== owner.name) return `This is a ${owner.name} serial number (${prefix}), but the product is ${own}.`;
  }
  return '';
}

// The exact CRM product name for "Add customer to CRM", or null if it isn't offered.
export function crmProduct(name) {
  const key = modelKey(name);
  return Object.values(CRM_PRODUCTS).flat().find((p) => modelKey(p) === key) || null;
}

// Which section a product name belongs to, or null if it's in none.
export function sectionOf(name) {
  return Object.keys(PRODUCT_MODELS).find((type) => matchModel(type, name)) || null;
}

// Handling statuses. "Completed" / "Pending" grouping is still to be confirmed
// by the business (open question 4); keep it in one place so it is easy to change.
export const STATUSES = ['Unattended', 'Attended', 'Sent to Warehouse'];
export const DEFAULT_STATUS = 'Unattended';
export const COMPLETED_STATUSES = ['Attended', 'Sent to Warehouse'];

// Issue categories per product (from the business). Older reports may still carry the
// earlier placeholder categories; they are shown as they are.
export const ISSUE_CATEGORIES = {
  printer: [
    'App & Connection Issues',
    'Query / General Questions',
    'Screen error',
    'Demo / Help / Assistance Required',
    'Damaged / Breakage',
    'Charging / Power Issues',
    'Printing Errors',
    'Missing Items',
    'Roll Paper / Media Issues',
    'Other Issues',
  ],
  vacuum: [
    'Battery Issue',
    'Charging Issue',
    'Power / Not Starting Issue',
    'Motor Issue',
    'Suction / Performance Issue',
    'Airflow / Blowing Issue',
    'Leakage / Breakage Issue',
    'Demo / Assistance Required',
    'General Query',
    'Other Issue',
    'Duplicate Product',
  ],
};

// "New issues" = problems outside the known list, reported under these categories.
// Admins review them (and may turn a recurring one into a proper category).
// ('VC Other Issues' is the earlier vacuum name; older reports still carry it.)
export const NEW_ISSUE_CATEGORIES = ['Other Issues', 'Other Issue', 'VC Other Issues'];

// AWB rule until the real courier formats are known: 6–25 letters/digits.
export const AWB_PATTERN = /^[A-Za-z0-9]{6,25}$/;

// warehouse = staff who check products after agents send them to the warehouse.
export const ROLES = ['admin', 'agent', 'warehouse'];

// Label sizes the app can print (Step 9).
export const LABEL_SIZES = ['50x50', '50x30'];

// The agent a report belongs to: the assigned agent; the creator only while nobody is assigned.
// After an admin reassigns it, the creator no longer sees or works on it.
export const reportAgent = (report) => report.AssignedAgent || report.CreatedBy;
export const isReportAgent = (report, userId) => reportAgent(report) === userId;

// Agent dashboard rule (decided by the business): a report counts as Completed only when it is
// fully documented — handled (Attended / Sent to Warehouse), issue report saved and video uploaded.
export function issueReportComplete(report) {
  if (report.IssueFound === 'No') return true;
  return report.IssueFound === 'Yes'
    && Boolean(String(report.IssueCategory || '').trim())
    && String(report.IssueDescription || '').trim().length >= 5;
}
export function missingSteps(report) {
  const missing = [];
  if (!COMPLETED_STATUSES.includes(report.HandlingStatus)) missing.push('Status');
  if (!issueReportComplete(report)) missing.push('Issue report');
  if (!report.VideoURL) missing.push('Video');
  return missing;
}
export const isFullyDocumented = (report) => missingSteps(report).length === 0;

// A product may only be Sent to Warehouse once its issue report and video are saved,
// because after it leaves there is no way to record its condition.
export const WAREHOUSE_STATUS = 'Sent to Warehouse';
export function warehouseBlockers(report) {
  return missingSteps(report).filter((step) => step !== 'Status');
}

import { config } from '../../config/env.js';
import { zohoRequest } from './zohoClient.js';

const crmBase = () => `${config.zoho.apiDomain}/crm/${config.zoho.crm.apiVersion}`;

function assertCrmConfigured() {
  const { module, fields } = config.zoho.crm;
  if (!module || !fields.awb) {
    throw new Error('Zoho CRM lookup not configured: set ZOHO_CRM_MODULE and ZOHO_CRM_FIELD_* in .env');
  }
}

// Reads a field that may be a plain value or a lookup object ({ name, id }).
function readField(record, apiName) {
  if (!apiName) return '';
  const v = record[apiName];
  if (v == null) return '';
  if (typeof v === 'object') return v.name ?? v.display_value ?? '';
  return String(v);
}

// Returns { customerName, customerPhone, productName, serialNumber, crmRecordId } or null.
export async function findByAwb(awb) {
  assertCrmConfigured();
  const { module, fields } = config.zoho.crm;
  const safe = String(awb).replace(/[(),\\]/g, '');
  const res = await zohoRequest({
    method: 'GET',
    url: `${crmBase()}/${module}/search`,
    params: { criteria: `(${fields.awb}:equals:${safe})` },
  });
  // Zoho returns 204 No Content when nothing matches.
  const record = res.status === 204 ? null : res.data?.data?.[0];
  if (!record) return null;
  return {
    crmRecordId: record.id,
    // The linked Seznik customer first, then the name typed into this app. Records made before
    // that field existed kept the name in Name (the module's main field).
    customerName: readField(record, fields.customerName) || readField(record, fields.customerNameManual) || readField(record, 'Name'),
    customerPhone: readField(record, fields.customerPhone),
    productName: readField(record, fields.productName),
    serialNumber: readField(record, fields.serialNumber),
    // What the customer reported, when it was saved on this record (customers added from the app).
    reportedIssue: readField(record, fields.chatSupportRemarks),
    issueCategory: readField(record, fields.customerIssueCategory),
    issueSubCategory: readField(record, fields.customerIssueSubCategory),
    resolutionMethod: readField(record, fields.resolutionMethod),
  };
}

// The dropdown values chat support uses in Seznik_Automation (issue category, sub category,
// resolution method), so the "add customer" form offers the same choices. Read-only.
// Returns null when the Seznik module is turned off.
export async function seznikPicklists() {
  const { module, fields } = config.zoho.crm.seznik;
  if (!module) return null;
  const res = await zohoRequest({ method: 'GET', url: `${crmBase()}/settings/fields`, params: { module } });
  const byName = new Map((res.data?.fields || []).map((f) => [f.api_name, f]));
  const values = (key) => (byName.get(fields[key])?.pick_list_values || [])
    .map((p) => String(p.display_value ?? p.actual_value ?? '').trim())
    .filter((v) => v && v !== '-None-' && !/^Option \d+$/i.test(v));
  return { issueCategory: values('issueCategory'), issueSubCategory: values('issueSubCategory'), resolutionMethod: values('resolutionMethod') };
}

// Reads an AWB from the Seznik_Automation module (read-only: this app never writes there).
// Returns { customerName, customerPhone, productName, reportedIssue, issueCategory,
// issueSubCategory, resolutionMethod, crmRecordId } or null (also when the module is turned off).
export async function findSeznikByAwb(awb) {
  const { module, fields } = config.zoho.crm.seznik;
  if (!module) return null;
  const safe = String(awb).replace(/[(),\\]/g, '');
  const res = await zohoRequest({
    method: 'GET',
    url: `${crmBase()}/${module}/search`,
    params: { criteria: `(${fields.awb}:equals:${safe})` },
  });
  const record = res.status === 204 ? null : res.data?.data?.[0];
  if (!record) return null;
  const value = (key) => {
    const v = readField(record, fields[key]).trim();
    return v === '-None-' ? '' : v;
  };
  return {
    crmRecordId: record.id,
    customerName: value('customerName'),
    customerPhone: value('customerPhone'),
    productName: value('productName'),
    reportedIssue: value('reportedIssue'),
    issueCategory: value('issueCategory'),
    issueSubCategory: value('issueSubCategory'),
    resolutionMethod: value('resolutionMethod'),
  };
}

// Creates a new record in the CRM module for a customer that isn't there yet.
// Saved: Name (the module's required main field = the product name), the customer name (linked to
// Seznik_Automation when the AWB is there, else Customer_Name_Manually), AWB, DT number, serial
// number and the Product (a lookup to the CRM Products module, matched by name).
// Returns the same details as findByAwb. Throws a 409 if the AWB is already in the CRM.
export async function createCustomer({ awb, customerName, customerPhone, serialNumber, productName, reportedIssue, issueCategory, issueSubCategory, resolutionMethod }) {
  assertCrmConfigured();
  const { module, fields } = config.zoho.crm;
  if (await findByAwb(awb)) {
    const e = new Error(`AWB ${awb} is already in the CRM`);
    e.status = 409;
    throw e;
  }

  const safeName = String(productName).replace(/[(),\\]/g, '');
  const found = await zohoRequest({
    method: 'GET',
    url: `${crmBase()}/Products/search`,
    params: { criteria: `(Product_Name:equals:${safeName})` },
  });
  const product = found.status === 204 ? null : found.data?.data?.[0];
  if (!product) {
    const e = new Error(`Product "${productName}" was not found in the CRM Products list`);
    e.status = 400;
    throw e;
  }

  // Name is the module's required main field (labelled "Testing Product Name"): it gets the product.
  const record = { Name: product.Product_Name || String(productName), [fields.awb]: awb, [fields.productName]: { id: product.id } };
  // The customer's name: linked to the Seznik_Automation record when the AWB is there (a link only,
  // nothing is written to Seznik); otherwise the typed name goes in the text field.
  let seznik = null;
  try { seznik = await findSeznikByAwb(awb); } catch (err) { console.error(`Seznik_Automation lookup failed (AWB ${awb}):`, err.message); }
  if (seznik?.crmRecordId && fields.customerName) record[fields.customerName] = { id: seznik.crmRecordId };
  else record[fields.customerNameManual] = customerName;
  if (customerPhone) record[fields.customerPhone] = customerPhone;
  if (serialNumber) record[fields.serialNumber] = serialNumber;
  // What the customer reported (all optional, saved only when filled in).
  if (reportedIssue) record[fields.chatSupportRemarks] = reportedIssue;
  if (issueCategory) record[fields.customerIssueCategory] = issueCategory;
  if (issueSubCategory) record[fields.customerIssueSubCategory] = issueSubCategory;
  if (resolutionMethod) record[fields.resolutionMethod] = resolutionMethod;

  const res = await zohoRequest({ method: 'POST', url: `${crmBase()}/${module}`, data: { data: [record] } });
  const result = res.data?.data?.[0];
  if (result?.status !== 'success') throw new Error(`CRM did not save the customer: ${JSON.stringify(result || res.data)}`);
  return {
    crmRecordId: result.details?.id, customerName, customerPhone: customerPhone || '', productName, serialNumber: serialNumber || '',
    reportedIssue: reportedIssue || '', issueCategory: issueCategory || '', issueSubCategory: issueSubCategory || '', resolutionMethod: resolutionMethod || '',
  };
}

// Writes a video link onto the CRM record of an AWB. which: 'agent' -> Video_1_Link,
// 'warehouse' -> Video_2_Link. Only touches that one field. Returns true when saved.
export async function saveVideoLink(awb, which, url) {
  assertCrmConfigured();
  const { module, fields } = config.zoho.crm;
  const field = which === 'warehouse' ? fields.video2Link : fields.video1Link;
  const found = await findByAwb(awb);
  if (!found) throw new Error(`No CRM record found for AWB ${awb}`);
  const res = await zohoRequest({
    method: 'PUT',
    url: `${crmBase()}/${module}/${found.crmRecordId}`,
    data: { data: [{ [field]: url }] },
  });
  const result = res.data?.data?.[0];
  if (result?.status !== 'success') throw new Error(`CRM did not accept the link: ${JSON.stringify(result || res.data)}`);
  return true;
}

// The CRM "Agents" module holds first names only (e.g. "Sejal"). Cached for 10 minutes.
let agentCache = { at: 0, rows: [] };
async function crmAgents() {
  if (Date.now() - agentCache.at < 10 * 60 * 1000 && agentCache.rows.length) return agentCache.rows;
  const rows = [];
  for (let page = 1; page <= 5; page++) {
    const res = await zohoRequest({ method: 'GET', url: `${crmBase()}/Agents`, params: { fields: 'Name', per_page: 200, page } });
    rows.push(...(res.data?.data || []));
    if (!res.data?.info?.more_records) break;
  }
  agentCache = { at: Date.now(), rows };
  return rows;
}

// Finds the Agents record for an app user name: full name first, then the first name.
async function findAgentId(appName) {
  const full = String(appName || '').trim().toLowerCase();
  if (!full) return null;
  const first = full.split(/\s+/)[0];
  const rows = await crmAgents();
  const hit = rows.find((r) => String(r.Name).trim().toLowerCase() === full) || rows.find((r) => String(r.Name).trim().toLowerCase() === first);
  if (hit) return hit.id;
  return createAgent(String(appName).trim());
}

// The agent is not in the CRM "Agents" module yet: add them with the name entered when their
// account was created, so "Issue handled by" shows that name. One create per name at a time.
const creating = new Map();
function createAgent(name) {
  const key = name.toLowerCase();
  if (!creating.has(key)) {
    creating.set(key, (async () => {
      const res = await zohoRequest({ method: 'POST', url: `${crmBase()}/Agents`, data: { data: [{ Name: name }] } });
      const result = res.data?.data?.[0];
      if (result?.status !== 'success') throw new Error(`CRM did not accept the new agent: ${JSON.stringify(result || res.data)}`);
      agentCache.rows.push({ id: result.details.id, Name: name });
      return result.details.id;
    })().finally(() => creating.delete(key)));
  }
  return creating.get(key);
}

// Writes the agent's issue report onto the CRM record of an AWB: Issue Found, category,
// description and "Issue handled by" (the agent). Only those fields are touched.
export async function saveIssueDetails(awb, { issueFound, issueCategory, issueDescription, agentName }) {
  assertCrmConfigured();
  const { module, fields } = config.zoho.crm;
  const found = await findByAwb(awb);
  if (!found) throw new Error(`No CRM record found for AWB ${awb}`);
  const record = {
    [fields.issueFound]: issueFound,
    // Yes: the chosen category is stored. No: the category is emptied, even if one was
    // picked before the agent switched to No.
    [fields.issueCategory]: issueFound === 'Yes' ? issueCategory || null : null,
    [fields.issueDescription]: issueDescription || null,
  };
  const agentId = await findAgentId(agentName);
  if (agentId) record[fields.issueHandledBy] = { id: agentId };
  else console.warn(`No agent name to send as "Issue handled by" (AWB ${awb})`);
  const res = await zohoRequest({ method: 'PUT', url: `${crmBase()}/${module}/${found.crmRecordId}`, data: { data: [record] } });
  const result = res.data?.data?.[0];
  if (result?.status !== 'success') throw new Error(`CRM did not accept the issue details: ${JSON.stringify(result || res.data)}`);
  return true;
}

// Empties the fields this app writes on the CRM record of an AWB (serial number, issue details
// and both video links), used when an admin deletes a report. The customer record itself is
// kept. Returns false when the AWB has no CRM record.
export async function clearReportFields(awb) {
  assertCrmConfigured();
  const { module, fields } = config.zoho.crm;
  const found = await findByAwb(awb);
  if (!found) return false;
  const record = {};
  for (const key of ['serialNumber', 'issueFound', 'issueCategory', 'issueDescription', 'issueHandledBy', 'video1Link', 'video2Link']) {
    if (fields[key]) record[fields[key]] = null;
  }
  const res = await zohoRequest({ method: 'PUT', url: `${crmBase()}/${module}/${found.crmRecordId}`, data: { data: [record] } });
  const result = res.data?.data?.[0];
  if (result?.status !== 'success') throw new Error(`CRM did not accept the change: ${JSON.stringify(result || res.data)}`);
  return true;
}

// Sets (overwrites) the serial number on the CRM record of an AWB, used when someone edits
// it on the report page. An empty value empties the CRM field. Returns false when the AWB
// has no CRM record.
export async function setSerialNumber(awb, serialNumber) {
  assertCrmConfigured();
  const { module, fields } = config.zoho.crm;
  const found = await findByAwb(awb);
  if (!found) return false;
  const res = await zohoRequest({
    method: 'PUT',
    url: `${crmBase()}/${module}/${found.crmRecordId}`,
    data: { data: [{ [fields.serialNumber]: serialNumber || null }] },
  });
  const result = res.data?.data?.[0];
  if (result?.status !== 'success') throw new Error(`CRM did not accept the serial number: ${JSON.stringify(result || res.data)}`);
  return true;
}

// Fills in the serial number on the CRM record of an AWB, only when the CRM has none yet
// (an existing serial number is never overwritten). Returns true when written.
export async function saveSerialNumber(awb, serialNumber) {
  assertCrmConfigured();
  const { module, fields } = config.zoho.crm;
  const found = await findByAwb(awb);
  if (!found || found.serialNumber) return false;
  const res = await zohoRequest({
    method: 'PUT',
    url: `${crmBase()}/${module}/${found.crmRecordId}`,
    data: { data: [{ [fields.serialNumber]: serialNumber }] },
  });
  const result = res.data?.data?.[0];
  if (result?.status !== 'success') throw new Error(`CRM did not accept the serial number: ${JSON.stringify(result || res.data)}`);
  return true;
}

// Lists field API names of a module (used by the test script to fill .env).
export async function listFields(module) {
  const res = await zohoRequest({
    method: 'GET',
    url: `${crmBase()}/settings/fields`,
    params: { module },
  });
  return (res.data?.fields || []).map((f) => ({ apiName: f.api_name, label: f.field_label, type: f.data_type }));
}

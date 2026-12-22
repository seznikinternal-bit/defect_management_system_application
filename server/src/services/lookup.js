import { config } from '../config/env.js';
import { ISSUE_CATEGORIES } from '../config/constants.js';
import * as crm from './zoho/crm.js';

// Sample "CRM" records used while DATA_SOURCE=mock. Try these AWBs in the app.
const MOCK_CRM = {
  AWB900000001: { customerName: 'Karan Singh', customerPhone: '9800000001', productName: 'LaserJet Pro' },
  AWB900000002: { customerName: 'Divya Nair', customerPhone: '9800000002', productName: 'InkTank' },
  AWB900000003: { customerName: 'Arjun Patel', customerPhone: '9800000003', productName: 'RoboClean' },
  AWB900000004: { customerName: 'Fatima Khan', customerPhone: '9800000004', productName: 'PowerVac' },
};

// What the customer reported (chat support remarks, issue category, sub category, resolution
// method), shown read-only next to the report.
const notesOf = (s) => ({
  reportedIssue: s.reportedIssue || '',
  issueCategory: s.issueCategory || '',
  issueSubCategory: s.issueSubCategory || '',
  resolutionMethod: s.resolutionMethod || '',
});
// Notes saved on a Mustangg_Issue record (customers added from this app), or null when it has none.
const notesFrom = (record) => (record && Object.values(notesOf(record)).some(Boolean) ? notesOf(record) : null);

// Adds a customer that is not in the CRM yet (the mock list while testing without Zoho).
// With Zoho it is saved to the Mustangg_Issue module (never to Seznik_Automation).
export async function addCustomer(input) {
  if (config.lookupSource === 'zoho') {
    const saved = await crm.createCustomer(input);
    // The report page opens right after this; Zoho's search may not see the new record yet, so
    // hand it the notes we just saved.
    const notes = notesFrom(saved);
    const key = String(input.awb).toUpperCase();
    if (notes) notesCache.set(key, { at: Date.now(), value: { found: true, ...notes }, ttl: 5 * 60_000 });
    else notesCache.delete(key);
    return { ...saved, source: 'crm', inMustangg: true, seznik: notesFrom(saved) };
  }
  const key = String(input.awb).toUpperCase();
  if (MOCK_CRM[key]) {
    const e = new Error(`AWB ${key} is already in the CRM`);
    e.status = 409;
    throw e;
  }
  MOCK_CRM[key] = {
    customerName: input.customerName, customerPhone: input.customerPhone, productName: input.productName, serialNumber: input.serialNumber,
    reportedIssue: input.reportedIssue, issueCategory: input.issueCategory, issueSubCategory: input.issueSubCategory, resolutionMethod: input.resolutionMethod,
  };
  return { ...MOCK_CRM[key], source: 'crm', inMustangg: true, seznik: notesFrom(MOCK_CRM[key]) };
}

// Reads Seznik_Automation without ever failing the caller: a problem there is logged and
// treated as "not found", so the agent can still work from Mustangg_Issue or by hand.
async function seznikSafe(awb) {
  try {
    return await crm.findSeznikByAwb(awb);
  } catch (err) {
    console.error(`Seznik_Automation lookup failed (AWB ${awb}):`, err.message);
    return null;
  }
}

// Returns customer/product details for an AWB, or null if it is in neither CRM module.
// 1. Seznik_Automation: customer name, phone and product, plus the chat-support notes.
// 2. Mustangg_Issue: where this app saves its data; also the serial number, and the notes of
//    customers added from this app.
// inMustangg=false means the AWB is only in Seznik_Automation: the agent must save the customer
// to Mustangg_Issue before the report, or the issue details and video links have nowhere to go.
export async function lookupAwb(awb) {
  if (config.lookupSource === 'zoho') {
    const [seznik, mustangg] = await Promise.all([seznikSafe(awb), crm.findByAwb(awb)]);
    if (!seznik && !mustangg) return null;
    return {
      customerName: seznik?.customerName || mustangg?.customerName || '',
      customerPhone: seznik?.customerPhone || mustangg?.customerPhone || '',
      productName: seznik?.productName || mustangg?.productName || '',
      serialNumber: mustangg?.serialNumber || '',
      crmRecordId: mustangg?.crmRecordId || '',
      source: 'crm',
      inMustangg: !!mustangg,
      seznik: seznik ? notesOf(seznik) : notesFrom(mustangg),
    };
  }
  const hit = MOCK_CRM[String(awb).toUpperCase()];
  return hit ? { ...hit, source: 'crm', inMustangg: true, seznik: notesFrom(hit) } : null;
}

// The notes for a report page. Cached for 5 minutes per AWB so opening reports doesn't call the
// CRM every time. null = not used (sample mode / Seznik turned off).
const notesCache = new Map();
export async function seznikNotes(awb) {
  if (config.lookupSource !== 'zoho' || !config.zoho.crm.seznik.module) return null;
  const key = String(awb).toUpperCase();
  const hit = notesCache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
  let value;
  try {
    const s = await crm.findSeznikByAwb(key);
    // Customers added from this app are not in Seznik_Automation: their notes are on Mustangg_Issue.
    const notes = s ? notesOf(s) : notesFrom(await crm.findByAwb(key));
    value = notes ? { found: true, ...notes } : { found: false };
  } catch (err) {
    console.error(`Seznik_Automation lookup failed (AWB ${key}):`, err.message);
    return { found: false, error: true }; // not cached: try again next time
  }
  // A "not found" is only kept for a moment: Zoho's search can miss a record for a short while after
  // it is created, and the notes must show up as soon as it can find it.
  notesCache.set(key, { at: Date.now(), value, ttl: value.found ? 5 * 60_000 : 15_000 });
  return value;
}

// The dropdown choices for the "add customer" form: the same lists chat support uses in
// Seznik_Automation, read from the CRM and kept for 30 minutes. { available: false } when they
// can't be read (sample mode, no permission, CRM down): the form then shows plain text boxes.
// Issue categories are split by product (printer / vacuum) with the app's own category lists,
// matched ignoring spaces, so "Leakage/Breakage Issues" finds the CRM's "Leakage / Breakage Issues".
const norm = (s) => String(s).toLowerCase().replace(/\s+/g, '');
let optionsCache = { at: 0, value: null };
export async function crmOptions() {
  if (config.lookupSource !== 'zoho') return { available: false };
  if (optionsCache.value && Date.now() - optionsCache.at < 30 * 60_000) return optionsCache.value;
  try {
    const p = await crm.seznikPicklists();
    if (!p || !p.issueCategory.length) return { available: false };
    const issueCategories = Object.fromEntries(Object.keys(ISSUE_CATEGORIES).map((type) => {
      const mine = p.issueCategory.filter((v) => ISSUE_CATEGORIES[type].some((c) => norm(c) === norm(v)));
      return [type, mine.length ? mine : p.issueCategory];
    }));
    const value = { available: true, issueCategories, issueSubCategories: p.issueSubCategory, resolutionMethods: p.resolutionMethod };
    optionsCache = { at: Date.now(), value };
    return value;
  } catch (err) {
    console.error('Reading the CRM dropdown lists failed:', err.message);
    return { available: false };
  }
}

import { TABS, normalizeRow } from './schema.js';
import { createSerialQueue } from '../../utils/serialQueue.js';
import * as sheet from '../zoho/sheet.js';

// Zoho Sheet-backed store. Same interface as mockStore.
// Reads are cached briefly to stay within Zoho API limits; every write clears the cache.

const CACHE_TTL_MS = 30 * 1000;
const cache = new Map(); // tab -> { at, rows }
const enqueue = createSerialQueue();

async function readTab(tab) {
  const hit = cache.get(tab);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.rows;
  const rows = (await sheet.fetchRecords(tab)).map((r) => normalizeRow(tab, r));
  cache.set(tab, { at: Date.now(), rows });
  return rows;
}

const invalidate = (tab) => cache.delete(tab);

// Zoho Sheet turns text that looks like a date or number into a date/number value
// (dates get reformatted, long AWB/phone numbers can lose digits). A leading
// apostrophe keeps the cell as plain text; Zoho strips it when reading back.
function asText(row) {
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k, typeof v === 'string' && /^[+\d]/.test(v) ? `'${v}` : v])
  );
}

async function append(tab, row) {
  return enqueue(async () => {
    const normalized = normalizeRow(tab, row);
    await sheet.addRecords(tab, [asText(normalized)]);
    invalidate(tab);
    return normalized;
  });
}

export const zohoSheetStore = {
  name: 'zoho',

  async listUsers() {
    return readTab(TABS.users);
  },
  async findUserByUsername(username) {
    const users = await readTab(TABS.users);
    return users.find((u) => u.Username.toLowerCase() === String(username).toLowerCase()) || null;
  },
  async getUser(id) {
    return (await readTab(TABS.users)).find((u) => u.UserID === id) || null;
  },
  async createUser(user) {
    return append(TABS.users, user);
  },
  async updateUser(id, patch) {
    return enqueue(async () => {
      invalidate(TABS.users);
      const current = (await readTab(TABS.users)).find((u) => u.UserID === id);
      if (!current) return null;
      const merged = normalizeRow(TABS.users, { ...current, ...patch, UserID: id });
      const changed = Object.fromEntries(Object.entries(merged).filter(([k, v]) => current[k] !== v));
      if (Object.keys(changed).length) {
        await sheet.updateRecords(TABS.users, sheet.criteriaEquals('UserID', id), asText(changed));
      }
      invalidate(TABS.users);
      return merged;
    });
  },

  async listReports() {
    return readTab(TABS.reports);
  },
  async getReport(id) {
    return (await readTab(TABS.reports)).find((r) => r.ReportID === id) || null;
  },
  async findReportsByAwb(awb) {
    const target = String(awb).toUpperCase();
    return (await readTab(TABS.reports)).filter((r) => r.AWB.toUpperCase() === target);
  },
  async createReport(report) {
    return append(TABS.reports, report);
  },
  async updateReport(id, patch) {
    return enqueue(async () => {
      invalidate(TABS.reports);
      const current = (await readTab(TABS.reports)).find((r) => r.ReportID === id);
      if (!current) return null;
      const merged = normalizeRow(TABS.reports, { ...current, ...patch });
      const changed = Object.fromEntries(Object.entries(merged).filter(([k, v]) => current[k] !== v));
      if (Object.keys(changed).length) {
        await sheet.updateRecords(TABS.reports, sheet.criteriaEquals('ReportID', id), asText(changed));
      }
      invalidate(TABS.reports);
      return merged;
    });
  },

  async addStatusHistory(entry) {
    await append(TABS.statusHistory, entry);
  },
  // All status changes, or only one report's when reportId is given.
  async listStatusHistory(reportId) {
    const rows = await readTab(TABS.statusHistory);
    return reportId ? rows.filter((h) => h.ReportID === reportId) : rows;
  },

  async addLabelPrint(entry) {
    await append(TABS.labelPrints, entry);
  },
  // All label prints, or only one report's when reportId is given.
  async listLabelPrints(reportId) {
    const rows = await readTab(TABS.labelPrints);
    return reportId ? rows.filter((l) => l.ReportID === reportId) : rows;
  },

  async addAssignment(entry) {
    await append(TABS.assignments, entry);
  },
  async listAssignments(reportId) {
    return (await readTab(TABS.assignments)).filter((a) => a.ReportID === reportId);
  },

  async listWarehouseChecks() {
    return readTab(TABS.warehouseChecks);
  },
  async getWarehouseCheck(reportId) {
    return (await readTab(TABS.warehouseChecks)).find((c) => c.ReportID === reportId) || null;
  },
  // Corrections of warehouse verdicts (CheckHistoryWarehouse tab).
  async addCheckHistory(entry) {
    await append(TABS.checkHistory, entry);
  },
  async listCheckHistory(reportId) {
    const rows = await readTab(TABS.checkHistory);
    return reportId ? rows.filter((h) => h.ReportID === reportId) : rows;
  },

  // Daily targets (DailyTargets tab), one row per Key.
  async listTargets() {
    return readTab(TABS.dailyTargets);
  },
  async setTarget(key, row) {
    const tab = TABS.dailyTargets;
    return enqueue(async () => {
      invalidate(tab);
      const current = (await readTab(tab)).find((t) => t.Key === key);
      const merged = normalizeRow(tab, { ...row, Key: key });
      if (!current) await sheet.addRecords(tab, [asText(merged)]);
      else await sheet.updateRecords(tab, sheet.criteriaEquals('Key', key), asText(merged));
      invalidate(tab);
      return merged;
    });
  },
  async deleteTarget(key) {
    const tab = TABS.dailyTargets;
    return enqueue(async () => {
      invalidate(tab);
      if ((await readTab(tab)).some((t) => t.Key === key)) await sheet.deleteRecords(tab, sheet.criteriaEquals('Key', key));
      invalidate(tab);
    });
  },
  // Deletes a report and every row linked to it. The Reports row goes last, so if a step
  // fails the report still exists and the delete can simply be tried again.
  // Returns { <tab>: rows deleted }.
  async deleteReportData(reportId) {
    return enqueue(async () => {
      const deleted = {};
      const tabs = [TABS.statusHistory, TABS.assignments, TABS.labelPrints, TABS.checkHistory, TABS.warehouseChecks, TABS.reports];
      for (const tab of tabs) {
        invalidate(tab);
        let rows;
        try {
          rows = await readTab(tab);
        } catch (err) {
          if (tab === TABS.reports) throw err;
          console.warn(`Skipping ${tab} while deleting ${reportId}:`, err.message); // e.g. the tab doesn't exist yet
          continue;
        }
        const count = rows.filter((r) => r.ReportID === reportId).length;
        if (count) await sheet.deleteRecords(tab, sheet.criteriaEquals('ReportID', reportId));
        invalidate(tab);
        deleted[tab] = count;
      }
      return deleted;
    });
  },
  // Creates the report's check row, or updates it if it exists.
  async saveWarehouseCheck(reportId, patch) {
    const tab = TABS.warehouseChecks;
    return enqueue(async () => {
      invalidate(tab);
      const current = (await readTab(tab)).find((c) => c.ReportID === reportId);
      const merged = normalizeRow(tab, { ...(current || {}), ...patch, ReportID: reportId });
      if (!current) {
        await sheet.addRecords(tab, [asText(merged)]);
      } else {
        const changed = Object.fromEntries(Object.entries(merged).filter(([k, v]) => current[k] !== v));
        if (Object.keys(changed).length) await sheet.updateRecords(tab, sheet.criteriaEquals('ReportID', reportId), asText(changed));
      }
      invalidate(tab);
      return merged;
    });
  },
};

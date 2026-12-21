import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { SERVER_ROOT } from '../../config/env.js';
import { HEADERS, TABS, normalizeRow } from './schema.js';
import { createSerialQueue } from '../../utils/serialQueue.js';
import { newId, nowStamp } from '../../utils/ids.js';
import { toStamp } from '../../utils/dates.js';

// Local JSON-file store with sample data, used until Zoho is connected.
// Data persists in server/data/mock-db.json; delete that file to reset.

const DB_PATH = path.join(SERVER_ROOT, 'data', 'mock-db.json');
const enqueue = createSerialQueue();

function seed() {
  const db = Object.fromEntries(Object.keys(HEADERS).map((t) => [t, []]));
  const created = nowStamp();
  // DEV-ONLY sample users. Real users are created with npm run user:create.
  db.Users.push(
    normalizeRow('Users', { UserID: 'U-ADMIN', Name: 'Admin User', Username: 'admin', PasswordHash: bcrypt.hashSync('admin123', 10), Role: 'admin', Active: 'Yes', CreatedAt: created }),
    normalizeRow('Users', { UserID: 'U-AGENT1', Name: 'Ravi Kumar', Username: 'agent1', PasswordHash: bcrypt.hashSync('agent123', 10), Role: 'agent', Active: 'Yes', CreatedAt: created }),
    normalizeRow('Users', { UserID: 'U-AGENT2', Name: 'Priya Shah', Username: 'agent2', PasswordHash: bcrypt.hashSync('agent123', 10), Role: 'agent', Active: 'Yes', CreatedAt: created }),
  );

  const samples = [
    ['printer', 'AWB100200300', 'Anita Verma', '9876500011', 'LaserJet Pro', 'Attended', 'Yes', 'Paper jam', 'Paper jams on every second page', 'U-AGENT1', 0],
    ['printer', 'AWB100200301', 'Rahul Mehta', '9876500012', 'InkTank', 'Unattended', '', '', '', 'U-AGENT2', 0],
    ['vacuum', 'AWB500600700', 'Sneha Iyer', '9876500013', 'RoboClean', 'Sent to Warehouse', 'Yes', 'Battery / charging', 'Does not charge on dock', 'U-AGENT1', 1],
    ['vacuum', 'AWB500600701', 'Vikram Rao', '9876500014', 'PowerVac', 'Attended', 'No', '', '', 'U-AGENT2', 2],
    ['printer', 'AWB100200302', 'Meera Joshi', '9876500015', 'LaserJet Pro', 'Unattended', '', '', '', 'U-AGENT1', 3],
  ];
  for (const [type, awb, name, phone, prod, status, found, cat, desc, agent, daysAgo] of samples) {
    const at = toStamp(new Date(Date.now() - daysAgo * 86400000));
    const id = newId('R');
    db.Reports.push(normalizeRow('Reports', {
      ReportID: id, CreatedAt: at, CreatedBy: agent, ProductType: type, AWB: awb,
      CustomerName: name, CustomerPhone: phone, ProductName: prod, DetailsSource: 'crm',
      HandlingStatus: status, IssueFound: found, IssueCategory: cat, IssueDescription: desc,
      AssignedAgent: agent, AssignedAt: at, AssignedBy: 'U-ADMIN', LabelPrintCount: '0',
      CompletedAt: status === 'Unattended' ? '' : at, UpdatedAt: at,
    }));
    db.StatusHistory.push(normalizeRow('StatusHistory', { ReportID: id, AWB: awb, FromStatus: '', ToStatus: status, ChangedBy: agent, ChangedAt: at, Notes: 'Sample data' }));
  }
  return db;
}

function load() {
  if (!fs.existsSync(DB_PATH)) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    fs.writeFileSync(DB_PATH, JSON.stringify(seed(), null, 2));
  }
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
}

function save(db) {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

export const mockStore = {
  name: 'mock',

  async listUsers() {
    return load().Users;
  },
  async findUserByUsername(username) {
    return load().Users.find((u) => u.Username.toLowerCase() === String(username).toLowerCase()) || null;
  },
  async getUser(id) {
    return load().Users.find((u) => u.UserID === id) || null;
  },
  async createUser(user) {
    return enqueue(() => {
      const db = load();
      const row = normalizeRow('Users', user);
      db.Users.push(row);
      save(db);
      return row;
    });
  },

  async updateUser(id, patch) {
    return enqueue(() => {
      const db = load();
      const idx = db.Users.findIndex((u) => u.UserID === id);
      if (idx === -1) return null;
      db.Users[idx] = normalizeRow('Users', { ...db.Users[idx], ...patch, UserID: id });
      save(db);
      return db.Users[idx];
    });
  },

  async listReports() {
    return load().Reports;
  },
  async getReport(id) {
    return load().Reports.find((r) => r.ReportID === id) || null;
  },
  async findReportsByAwb(awb) {
    return load().Reports.filter((r) => r.AWB.toUpperCase() === String(awb).toUpperCase());
  },
  async createReport(report) {
    return enqueue(() => {
      const db = load();
      const row = normalizeRow('Reports', report);
      db.Reports.push(row);
      save(db);
      return row;
    });
  },
  async updateReport(id, patch) {
    return enqueue(() => {
      const db = load();
      const idx = db.Reports.findIndex((r) => r.ReportID === id);
      if (idx === -1) return null;
      db.Reports[idx] = normalizeRow('Reports', { ...db.Reports[idx], ...patch });
      save(db);
      return db.Reports[idx];
    });
  },

  async addStatusHistory(entry) {
    return enqueue(() => {
      const db = load();
      db.StatusHistory.push(normalizeRow('StatusHistory', entry));
      save(db);
    });
  },
  async listStatusHistory(reportId) {
    const rows = load().StatusHistory;
    return reportId ? rows.filter((h) => h.ReportID === reportId) : rows;
  },

  async addLabelPrint(entry) {
    return enqueue(() => {
      const db = load();
      db.LabelPrints.push(normalizeRow('LabelPrints', entry));
      save(db);
    });
  },
  async listLabelPrints(reportId) {
    const rows = load().LabelPrints;
    return reportId ? rows.filter((l) => l.ReportID === reportId) : rows;
  },

  async addAssignment(entry) {
    return enqueue(() => {
      const db = load();
      db.Assignments.push(normalizeRow('Assignments', entry));
      save(db);
    });
  },
  async listAssignments(reportId) {
    return load().Assignments.filter((a) => a.ReportID === reportId);
  },

  async listWarehouseChecks() {
    return load().WarehouseChecks || [];
  },
  async getWarehouseCheck(reportId) {
    return (load().WarehouseChecks || []).find((c) => c.ReportID === reportId) || null;
  },
  async addCheckHistory(entry) {
    return enqueue(() => {
      const db = load();
      (db.CheckHistoryWarehouse ||= []).push(normalizeRow('CheckHistoryWarehouse', entry));
      save(db);
    });
  },
  async listCheckHistory(reportId) {
    const rows = load().CheckHistoryWarehouse || [];
    return reportId ? rows.filter((h) => h.ReportID === reportId) : rows;
  },

  async listTargets() {
    return load().DailyTargets || [];
  },
  async setTarget(key, row) {
    return enqueue(() => {
      const db = load();
      const rows = (db.DailyTargets ||= []);
      const merged = normalizeRow('DailyTargets', { ...row, Key: key });
      const idx = rows.findIndex((t) => t.Key === key);
      if (idx === -1) rows.push(merged); else rows[idx] = merged;
      save(db);
      return merged;
    });
  },
  async deleteTarget(key) {
    return enqueue(() => {
      const db = load();
      db.DailyTargets = (db.DailyTargets || []).filter((t) => t.Key !== key);
      save(db);
    });
  },
  // Deletes a report and every row linked to it. Returns { <tab>: rows deleted }.
  async deleteReportData(reportId) {
    return enqueue(() => {
      const db = load();
      const deleted = {};
      for (const tab of [TABS.statusHistory, TABS.assignments, TABS.labelPrints, TABS.checkHistory, TABS.warehouseChecks, TABS.reports]) {
        const rows = db[tab] || [];
        const kept = rows.filter((r) => r.ReportID !== reportId);
        deleted[tab] = rows.length - kept.length;
        db[tab] = kept;
      }
      save(db);
      return deleted;
    });
  },
  // Creates the report's check row, or updates it if it exists.
  async saveWarehouseCheck(reportId, patch) {
    return enqueue(() => {
      const db = load();
      const rows = (db.WarehouseChecks ||= []);
      const idx = rows.findIndex((c) => c.ReportID === reportId);
      const row = normalizeRow('WarehouseChecks', { ...(idx === -1 ? {} : rows[idx]), ...patch, ReportID: reportId });
      if (idx === -1) rows.push(row);
      else rows[idx] = row;
      save(db);
      return row;
    });
  },
};

export { TABS };

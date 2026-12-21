import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import ReportTable from '../components/ReportTable.jsx';
import DeleteReportDialog from '../components/DeleteReportDialog.jsx';
import { PRODUCT_LABELS } from '../utils/format.js';

// All reports, filtered by the address (?today=1&status=Attended&productType=printer...).
// Every number on the dashboard links here with the matching filters.

const FILTER_KEYS = ['today', 'status', 'productType', 'model', 'issue', 'category'];

// What happened in each place after a report was deleted. Anything that failed is shown so
// the admin can finish it by hand.
function DeletedNotice({ result, onClose }) {
  const crm = result.crm || {};
  const failed = crm.status === 'failed' || (result.videos || []).some((v) => v.status === 'failed');
  return (
    <div className={`alert ${failed ? 'warn' : 'success'}`}>
      <strong>Report {result.reportId} (AWB {result.awb}) was deleted from the Sheet.</strong>
      <ul className="small">
        <li>
          CRM: {crm.status === 'cleared' ? 'serial number, issue details and video links emptied.'
            : crm.status === 'failed' ? `could not be cleaned: ${crm.reason}. Please empty the serial number, issue fields and video links by hand.`
            : `not changed. ${crm.reason || ''}`}
        </li>
        {(result.videos || []).map((v) => (
          <li key={v.label}>
            {v.label}: {v.status === 'deleted' ? 'moved to the WorkDrive trash.'
              : v.status === 'failed' ? `could not be deleted: ${v.reason}. Please delete it in WorkDrive by hand.`
              : `kept in WorkDrive.${v.reason ? ` ${v.reason}` : ''}`}
          </li>
        ))}
      </ul>
      <div className="alert-actions"><button type="button" className="btn ghost small" onClick={onClose}>OK</button></div>
    </div>
  );
}

export default function Reports() {
  const { appConfig, user, agentName } = useAuth();
  const [toDelete, setToDelete] = useState(null); // report waiting for delete confirmation
  const [params, setParams] = useSearchParams();
  const [reports, setReports] = useState(null);
  const [error, setError] = useState('');
  // Result of a report the admin just deleted (passed from the report page).
  const location = useLocation();
  const [deleted, setDeleted] = useState(location.state?.deleted || null);
  // Show it once: a page refresh shouldn't bring the message back.
  const navigate = useNavigate();
  useEffect(() => {
    if (location.state?.deleted) navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) || '']));
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();

  useEffect(() => {
    setReports(null);
    setError('');
    api.listReports(Object.fromEntries(new URLSearchParams(query))).then(setReports).catch((e) => setError(e.message));
  }, [query]);

  const setFilter = (key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    // A model or category belongs to one product type; drop it when the type changes.
    if (key === 'productType') { next.delete('model'); next.delete('category'); }
    setParams(next);
  };

  // Title from the active filters, e.g. "Today's reports · Printers · Attended".
  const parts = [
    filters.today ? "Today's reports" : 'All reports',
    filters.productType && PRODUCT_LABELS[filters.productType],
    filters.model,
    filters.status,
    filters.issue === 'yes' && 'With issues',
    filters.category,
  ].filter(Boolean);
  const active = FILTER_KEYS.some((k) => filters[k]);
  const models = filters.productType ? appConfig?.productModels?.[filters.productType] || [] : [];

  return (
    <>
      <div className="page-head">
        <h1>{parts.join(' · ')}{reports && ` (${reports.length})`}</h1>
        <Link className="btn ghost" to="/">← Dashboard</Link>
      </div>

      <div className="filters">
        <select value={filters.today ? '1' : ''} onChange={(e) => setFilter('today', e.target.value)}>
          <option value="">Any date</option>
          <option value="1">Today</option>
        </select>
        <select value={filters.productType} onChange={(e) => setFilter('productType', e.target.value)}>
          <option value="">All products</option>
          {Object.entries(PRODUCT_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
        {models.length > 1 && (
          <select value={filters.model} onChange={(e) => setFilter('model', e.target.value)}>
            <option value="">All models</option>
            {models.map((m) => <option key={m}>{m}</option>)}
          </select>
        )}
        <select value={filters.status} onChange={(e) => setFilter('status', e.target.value)}>
          <option value="">All statuses</option>
          {appConfig?.statuses.map((s) => <option key={s}>{s}</option>)}
        </select>
        <select value={filters.issue} onChange={(e) => setFilter('issue', e.target.value)}>
          <option value="">Issue or not</option>
          <option value="yes">With issues</option>
        </select>
        {filters.category && (
          <button className="btn ghost small" onClick={() => setFilter('category', '')}>Category: {filters.category} ✕</button>
        )}
        {active && <button className="btn ghost small" onClick={() => setParams({})}>Clear filters</button>}
      </div>

      {deleted && <DeletedNotice result={deleted} onClose={() => setDeleted(null)} />}
      {toDelete && (
        <DeleteReportDialog
          report={toDelete}
          agent={toDelete.AssignedAgent ? agentName(toDelete.AssignedAgent) : ''}
          onClose={() => setToDelete(null)}
          onDeleted={(result) => {
            setReports((rows) => (rows || []).filter((r) => r.ReportID !== result.reportId));
            setToDelete(null);
            setDeleted(result);
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        />
      )}
      {error && <div className="alert error">{error}</div>}
      {!reports && !error && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '1.5rem 0', color: 'var(--muted)' }}>
          <span style={{ fontSize: '1.1rem' }}>⏳</span> Loading reports…
        </div>
      )}
      {reports && (
        <>
          <ReportTable reports={reports} showProduct onDelete={user?.role === 'admin' ? setToDelete : undefined} />
        </>
      )}
    </>
  );
}

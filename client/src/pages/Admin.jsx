import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import DateFilter, { presetRange } from '../components/DateFilter.jsx';
import { formatDateTime, PRODUCT_LABELS } from '../utils/format.js';

// Admin section: which products are tested and by whom, which issues come up most,
// and new issues (reported as "Other Issues" / "Other Issue").
// "Tested" = a report was created in the period; the tester is the assigned agent.

const TABS = [
  ['overview', 'Overview'],
  ['issues', 'Issues'],
  ['products', 'Products'],
];
const TYPE_SHORT = { printer: 'Printer', vacuum: 'Vacuum' };

function Stat({ label, value, tone, onClick }) {
  return (
    <div className={`stat ${tone || ''} ${onClick ? 'clickable' : ''}`} onClick={onClick}>
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

function Trend({ now, before }) {
  if (before == null) return null;
  const diff = now - before;
  if (diff === 0) return <span className="muted small">same</span>;
  return <span className={`trend ${diff > 0 ? 'up' : 'down'}`}>{diff > 0 ? `▲ +${diff}` : `▼ ${diff}`}</span>;
}

// Compact list of reports, used when a row is expanded.
function ReportList({ reports, showIssue = true }) {
  if (!reports.length) return <p className="muted small">No reports.</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Created</th><th>AWB</th><th>Customer</th><th>Product</th><th>Tested by</th><th>Status</th>
            {showIssue && <th>Issue</th>}
          </tr>
        </thead>
        <tbody>
          {reports.map((r) => (
            <tr key={r.id}>
              <td>{formatDateTime(r.createdAt)}</td>
              <td><Link to={`/reports/${r.id}`}>{r.awb}</Link></td>
              <td>{r.customer}</td>
              <td>{r.productName}</td>
              <td>{r.tester || <span className="muted">Not assigned</span>}</td>
              <td><StatusBadge status={r.status} /></td>
              {showIssue && (
                <td>
                  {r.issueFound === 'Yes' ? r.category || 'Yes' : r.issueFound === 'No' ? <span className="muted">No issue</span> : <span className="badge warn">Not recorded</span>}
                  {r.description && <div className="muted small clamp">{r.description}</div>}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Overview({ data, goTo }) {
  const o = data.overview;
  const [open, setOpen] = useState('');
  const max = o.topIssues[0]?.count || 1;
  return (
    <>
      <section className="stats">
        <Stat label="Products tested" value={o.total} />
        <Stat label="Today" value={o.today} />
        <Stat label="Attended" value={o.byStatus.Attended} tone="ok" />
        <Stat label="Unattended" value={o.byStatus.Unattended} tone="warn" />
        <Stat label="Sent to Warehouse" value={o.byStatus['Sent to Warehouse']} tone="info" />
        <Stat label="Issues found" value={o.issuesFound} onClick={() => goTo('issues')} />
        <Stat label="New issues" value={o.newIssues} tone={o.newIssues ? 'warn' : ''} onClick={() => goTo('issues')} />
        <Stat label="Pending documentation" value={o.pendingDocs} tone={o.pendingDocs ? 'warn' : ''} />
        <Stat label="Not assigned" value={o.unassigned} />
      </section>

      <div className="detail-grid">
        <section className="card">
          <h2>Tested by product</h2>
          <ul className="bars wide">
            {Object.entries(o.byProduct).map(([type, n]) => (
              <li key={type}>
                <span className="bar-label">{PRODUCT_LABELS[type]}</span>
                <span className="bar-track"><span className="bar-fill" style={{ width: `${o.total ? (n / o.total) * 100 : 0}%` }} /></span>
                <span className="bar-value">{n}</span>
              </li>
            ))}
          </ul>
          <p className="muted small">
            Issue report: {o.issuesFound} with issue Â· {o.noIssue} no issue Â· {o.issueNotRecorded} not recorded yet
          </p>
        </section>

        <section className="card">
          <h2>Most frequent issues</h2>
          {o.topIssues.length === 0 ? (
            <p className="muted small">No issues recorded in this period.</p>
          ) : (
            <ul className="bars wide">
              {o.topIssues.map((c) => (
                <li key={`${c.productType}|${c.category}`} className="clickable" onClick={() => goTo('issues')}>
                  <span className="bar-label">{c.category} <span className="muted small">({TYPE_SHORT[c.productType]})</span></span>
                  <span className="bar-track"><span className="bar-fill" style={{ width: `${(c.count / max) * 100}%` }} /></span>
                  <span className="bar-value">{c.count}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="card">
        <h2>Testing right now</h2>
        <p className="muted small">Reports still Unattended, per agent (all dates). Click a row to see them.</p>
        {o.testingNow.length === 0 ? (
          <p className="muted small">Nothing open.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Agent</th><th>Open reports</th><th>Waiting since</th></tr></thead>
              <tbody>
                {o.testingNow.map((t) => (
                  <Fragment key={t.tester}>
                    <tr className={`clickable ${open === t.tester ? 'selected' : ''}`} onClick={() => setOpen((v) => (v === t.tester ? '' : t.tester))}>
                      <td><strong>{t.tester}</strong></td>
                      <td>{t.open}</td>
                      <td>{formatDateTime(t.oldest)}</td>
                    </tr>
                    {open === t.tester && (
                      <tr className="expanded"><td colSpan={3}><ReportList reports={t.reports} showIssue={false} /></td></tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Latest reports</h2>
        <ReportList reports={o.recent} />
      </section>
    </>
  );
}

function Issues({ data, type }) {
  const [open, setOpen] = useState('');
  const hasPrev = !!data.previous;
  const rows = data.issues.categories.filter((c) => !type || c.productType === type);
  const newIssues = data.issues.newIssues.filter((r) => !type || r.productType === type);
  return (
    <>
      <section className="card">
        <h2>New issues ({newIssues.length})</h2>
        <p className="muted small">Reported as “Other Issues” / “Other Issue”: problems outside the known list. Review them; if one keeps coming, it may need its own category.</p>
        {newIssues.length === 0 ? <p className="muted small">No new issues in this period.</p> : <ReportList reports={newIssues} />}
      </section>

      <section className="card">
        <h2>Issues by category</h2>
        <p className="muted small">
          Click a row to see its reports.
          {hasPrev ? ` Trend compares with ${data.previous.from} – ${data.previous.to}.` : ' Pick a date range to see trends.'}
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Category</th><th>Product</th><th>Reports</th>{hasPrev && <><th>Previous period</th><th>Trend</th></>}</tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const key = `${c.productType}|${c.category}`;
                return (
                  <Fragment key={key}>
                    <tr className={`${c.count ? 'clickable' : 'dim'} ${open === key ? 'selected' : ''}`} onClick={() => c.count && setOpen((v) => (v === key ? '' : key))}>
                      <td>
                        <strong>{c.category}</strong>
                        {c.isNew && <span className="badge warn missing">new issue</span>}
                        {!c.known && <span className="badge missing">old category</span>}
                      </td>
                      <td>{TYPE_SHORT[c.productType] || c.productType}</td>
                      <td>{c.count}</td>
                      {hasPrev && <><td>{c.prevCount}</td><td><Trend now={c.count} before={c.prevCount} /></td></>}
                    </tr>
                    {open === key && (
                      <tr className="expanded"><td colSpan={hasPrev ? 5 : 3}><ReportList reports={c.reports} /></td></tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function Products({ data, type }) {
  const [open, setOpen] = useState('');
  const [search, setSearch] = useState('');
  const q = search.trim().toLowerCase();
  const rows = data.products.filter((p) => (!type || p.productType === type) && (!q || p.productName.toLowerCase().includes(q)));
  return (
    <section className="card">
      <div className="page-head">
        <h2>Products tested ({rows.length} models)</h2>
        <input className="search" placeholder="Search product…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <p className="muted small">Grouped by product name from the CRM. Click a row to see its reports.</p>
      {rows.length === 0 ? (
        <p className="muted small">No products tested in this period.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Product</th><th>Type</th><th>Tested</th><th>Issues</th><th>Issue rate</th><th>Top issue</th>
                <th>Attended</th><th>Unattended</th><th>Warehouse</th><th>Tested by</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const key = `${p.productType}|${p.productName}`;
                return (
                  <Fragment key={key}>
                    <tr className={`clickable ${open === key ? 'selected' : ''}`} onClick={() => setOpen((v) => (v === key ? '' : key))}>
                      <td><strong>{p.productName}</strong></td>
                      <td>{TYPE_SHORT[p.productType] || p.productType}</td>
                      <td>{p.tested}</td>
                      <td>{p.issues}</td>
                      <td>
                        <span className="rate">
                          <span className="bar-track"><span className="bar-fill" style={{ width: `${p.issueRate}%` }} /></span>
                          {p.issueRate}%
                        </span>
                      </td>
                      <td>{p.topIssue ? `${p.topIssue.category} (${p.topIssue.count})` : <span className="muted">—</span>}</td>
                      <td>{p.attended}</td>
                      <td>{p.unattended}</td>
                      <td>{p.warehouse}</td>
                      <td className="small">{p.testers.join(', ') || <span className="muted">—</span>}</td>
                    </tr>
                    {open === key && (
                      <tr className="expanded"><td colSpan={10}><ReportList reports={p.reports} /></td></tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function Admin() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'overview';
  const goTo = (t) => setParams({ tab: t });

  const [preset, setPreset] = useState('month');
  const [custom, setCustom] = useState(() => presetRange('month'));
  const [type, setType] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const range = useMemo(() => (preset === 'custom' ? custom : presetRange(preset)), [preset, custom]);

  useEffect(() => {
    if (user.role !== 'admin') return;
    setData(null);
    setError('');
    const q = {};
    if (range.from) q.from = range.from;
    if (range.to) q.to = range.to;
    api.adminAnalytics(q).then(setData).catch((e) => setError(e.message));
  }, [range.from, range.to, user.role]);

  if (user.role !== 'admin') return <Navigate to="/" replace />;

  return (
    <>
      <div className="page-head">
        <h1>Admin</h1>
        <Link className="btn ghost" to="/agents">Agent performance</Link>
      </div>

      <div className="tabs">
        {TABS.map(([key, label]) => (
          <button key={key} className={`tab ${tab === key ? 'active' : ''}`} onClick={() => goTo(key)}>{label}</button>
        ))}
      </div>

      <div className="filters">
        <DateFilter preset={preset} onPreset={setPreset} custom={custom} onCustom={setCustom} />
        {tab !== 'overview' && (
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All products</option>
            {Object.entries(PRODUCT_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        )}
      </div>

      {error && <div className="alert error">{error}</div>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && tab === 'overview' && <Overview data={data} goTo={goTo} />}
      {data && tab === 'issues' && <Issues data={data} type={type} />}
      {data && tab === 'products' && <Products data={data} type={type} />}
    </>
  );
}

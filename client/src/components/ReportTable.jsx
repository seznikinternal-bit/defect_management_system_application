import { useNavigate } from 'react-router-dom';
import StatusBadge from './StatusBadge.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { formatDateTime } from '../utils/format.js';

/* ── Shared sub-components ── */
function IssueCellContent({ r }) {
  if (r.IssueFound === 'Yes')  return <span style={{ color: 'var(--error)', fontWeight: 500 }}>{r.IssueCategory || 'Yes'}</span>;
  if (r.IssueFound === 'No')   return <span style={{ color: 'var(--ok)', fontWeight: 500 }}>No issue</span>;
  return <span className="muted" style={{ fontStyle: 'italic', fontSize: '0.8rem' }}>Not recorded</span>;
}

function AgentCell({ name, wrap = false }) {
  if (!name || name === '—') return <span className="muted">—</span>;
  const ini = name.split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
      <div style={{
        width: 24, height: 24, borderRadius: '50%',
        background: 'var(--periwinkle-bg)', color: 'var(--navy)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontSize: '0.65rem', fontWeight: 700, flexShrink: 0,
        border: '1px solid var(--periwinkle)',
      }}>{ini}</div>
      <span style={wrap ? { fontSize: '0.8rem', lineHeight: 1.25 } : { fontSize: '0.82rem', maxWidth: '8rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
    </div>
  );
}

function TypePill({ type }) {
  const isPrinter = type === 'printer';
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: '0.25rem',
      fontSize: '0.72rem', fontWeight: 600, padding: '0.18rem 0.55rem',
      borderRadius: '999px',
      background: isPrinter ? 'var(--periwinkle-bg)' : 'var(--coral-bg)',
      color: isPrinter ? 'var(--info)' : 'var(--coral)',
      whiteSpace: 'nowrap',
    }}>
      {isPrinter ? '🖨️' : '🧹'} {isPrinter ? 'Printer' : 'Vacuum'}
    </span>
  );
}

// Admin-only delete button. stopPropagation: the row/card itself opens the report.
function DeleteButton({ r, onDelete }) {
  return (
    <button
      type="button"
      className="row-delete"
      title={`Delete report ${r.ReportID}`}
      aria-label={`Delete report for AWB ${r.AWB}`}
      onClick={(e) => { e.stopPropagation(); onDelete(r); }}
    >
      🗑
    </button>
  );
}

const EmptyState = () => (
  <div style={{ textAlign: 'center', padding: '3rem 1rem', color: 'var(--muted)' }}>
    <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>📋</div>
    <div style={{ fontWeight: 600 }}>No reports found</div>
    <div style={{ fontSize: '0.85rem', marginTop: '0.3rem' }}>Try changing the filters above</div>
  </div>
);

/* ── Desktop table ── */
function DesktopTable({ reports, showProduct, agentName, navigate, onDelete }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th style={{ minWidth: 130 }}>AWB</th>
            {showProduct && <th style={{ minWidth: 90 }}>Type</th>}
            <th style={{ minWidth: 120 }}>Customer</th>
            <th style={{ minWidth: 140 }}>Product</th>
            <th style={{ minWidth: 130 }}>Issue</th>
            <th style={{ minWidth: 130 }}>Status</th>
            <th style={{ minWidth: 130 }}>Agent</th>
            {onDelete && <th style={{ width: 48 }}><span className="sr-only">Delete</span></th>}
          </tr>
        </thead>
        <tbody>
          {reports.map((r) => (
            <tr key={r.ReportID} style={{ cursor: 'pointer' }} onClick={() => navigate(`/reports/${r.ReportID}`)}>
              <td>
                <span style={{ fontFamily: 'ui-monospace,monospace', fontSize: '0.8rem', fontWeight: 600, color: 'var(--navy)', letterSpacing: '0.02em' }}>
                  {r.AWB}
                </span>
              </td>
              {showProduct && <td><TypePill type={r.ProductType} /></td>}
              <td style={{ fontWeight: 500 }}>{r.CustomerName}</td>
              <td style={{ color: 'var(--muted)', fontSize: '0.83rem', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.ProductName}</td>
              <td><IssueCellContent r={r} /></td>
              <td><StatusBadge status={r.HandlingStatus} /></td>
              <td><AgentCell name={agentName(r.AssignedAgent)} /></td>
              {onDelete && <td><DeleteButton r={r} onDelete={onDelete} /></td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── Tablet: touch-friendly cards ── */
function TabletCards({ reports, showProduct, agentName, navigate, onDelete }) {
  return (
    <div className="tablet-cards">
      {reports.map((r) => (
        <article key={r.ReportID} className="tablet-card">
          <div className="tc-top">
            <span className="tc-awb">{r.AWB}</span>
            <StatusBadge status={r.HandlingStatus} />
          </div>
          <div className="tc-meta">
            {showProduct && <TypePill type={r.ProductType} />}
            {showProduct && <span className="tc-sep">·</span>}
            <span className="tc-customer">{r.CustomerName}</span>
            <span className="tc-sep">·</span>
            <span className="tc-date">📅 {formatDateTime(r.CreatedAt)}</span>
          </div>
          <div className="tc-issue">
            {r.IssueFound === 'Yes' && <span className="tc-issue-yes">▲ Issue: {r.IssueCategory || 'Yes'}</span>}
            {r.IssueFound === 'No' && <span className="tc-issue-no">No issue</span>}
            {r.IssueFound !== 'Yes' && r.IssueFound !== 'No' && <span className="muted">Issue not recorded</span>}
          </div>
          <div className="tc-actions">
            <button className="btn ghost small" onClick={() => navigate(`/reports/${r.ReportID}`)}>View details</button>
            <button className="btn ghost small" onClick={() => navigate(`/reports/${r.ReportID}#issue`)}>Edit report</button>
            {onDelete && <DeleteButton r={r} onDelete={onDelete} />}
            <span className="tc-agent"><AgentCell name={agentName(r.AssignedAgent)} wrap /></span>
          </div>
        </article>
      ))}
    </div>
  );
}
/* ── Mobile card list ── */
function MobileCards({ reports, showProduct, agentName, navigate, onDelete }) {
  return (
    <div className="report-cards">
      {reports.map((r) => (
        <div
          key={r.ReportID}
          className="report-card"
          onClick={() => navigate(`/reports/${r.ReportID}`)}
        >
          {/* Top row: AWB + Status */}
          <div className="report-card-top">
            <span className="report-card-awb">{r.AWB}</span>
            <StatusBadge status={r.HandlingStatus} />
          </div>

          {/* Middle row: Customer + Type + Issue */}
          <div className="report-card-mid">
            <span className="report-card-customer">{r.CustomerName}</span>
            {showProduct && <TypePill type={r.ProductType} />}
          </div>
          <div className="report-card-issue">
            <IssueCellContent r={r} />
          </div>

          {/* Bottom row: Product + Date + Agent */}
          <div className="report-card-meta">
            {r.ProductName && (
              <span style={{ color: 'var(--muted)', fontSize: '0.78rem' }}>{r.ProductName}</span>
            )}
            <span style={{ color: 'var(--muted)', fontSize: '0.78rem', marginLeft: 'auto' }}>
              {formatDateTime(r.CreatedAt)}
            </span>
            {onDelete && <DeleteButton r={r} onDelete={onDelete} />}
          </div>
          {agentName(r.AssignedAgent) && agentName(r.AssignedAgent) !== '—' && (
            <div style={{ marginTop: '0.4rem' }}>
              <AgentCell name={agentName(r.AssignedAgent)} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/* ── Responsive wrapper — picks the right layout via CSS classes ── */
// onDelete(report): when given (admins only), each row/card gets a delete button.
export default function ReportTable({ reports, showProduct = false, onDelete }) {
  const { agentName } = useAuth();
  const navigate = useNavigate();

  if (!reports.length) return <EmptyState />;

  const props = { reports, showProduct, agentName, navigate, onDelete };
  return (
    <>
      <div className="report-table-desktop"><DesktopTable {...props} /></div>
      <div className="report-table-tablet"><TabletCards {...props} /></div>
      <div className="report-table-mobile"><MobileCards {...props} /></div>
    </>
  );
}

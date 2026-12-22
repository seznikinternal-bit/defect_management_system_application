// "Customer reported issue & diagnosis": what the customer told chat support, read from the CRM
// "Seznik_Automation" module. Read-only: the app never changes these. notes: { found, error?,
// reportedIssue, issueCategory, issueSubCategory, resolutionMethod } or null (not used, e.g.
// sample data) -> nothing shown.
export default function SeznikNotes({ notes, card = true }) {
  if (!notes) return null;

  const cells = [
    ['Customer reported issue', notes.reportedIssue, 'pre-wrap'],
    ['Issue category', notes.issueCategory],
    ['Issue sub category', notes.issueSubCategory],
    ['Resolution method', notes.resolutionMethod, 'pill'],
  ];
  const body = notes.error ? (
    <p className="muted small diagnosis-note">Couldn't read Seznik Automation just now. Refresh the page to try again.</p>
  ) : !notes.found ? (
    <p className="muted small diagnosis-note">Not in Seznik Automation (customer added manually).</p>
  ) : (
    <div className="diagnosis-grid">
      {cells.map(([label, value, kind]) => (
        <div key={label} className="diagnosis-cell">
          <span className="diagnosis-label">{label}</span>
          {!value ? <span className="diagnosis-value">—</span>
            : kind === 'pill' ? <span className="badge info">{value}</span>
            : <span className={`diagnosis-value ${kind || ''}`}>{value}</span>}
        </div>
      ))}
    </div>
  );

  const content = (
    <>
      <div className="diagnosis-head">
        <h2>Customer reported issue &amp; diagnosis</h2>
        <p className="muted small">Read-only details reported by customer</p>
      </div>
      {body}
    </>
  );
  return card ? <section className="card diagnosis">{content}</section> : <div className="diagnosis">{content}</div>;
}

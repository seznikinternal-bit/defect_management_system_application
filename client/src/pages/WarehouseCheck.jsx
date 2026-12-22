import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import VideoCard from '../components/VideoCard.jsx';
import SeznikNotes from '../components/SeznikNotes.jsx';
import { VerdictBadge } from './Warehouse.jsx';
import { formatDateTime, PRODUCT_LABELS } from '../utils/format.js';
import { missingSteps } from '../utils/progress.js';

// One product at the warehouse: everything the agent recorded, then the warehouse's
// verdict (is the agent's issue valid?), the actual / custom issue, remarks and a video.

const VERDICT = { Yes: 'Correct', No: 'Not correct' };

// Every correction of the saved verdict: from what to what, who, when and why.
function CorrectionHistory({ rows }) {
  if (!rows.length) return null;
  return (
    <div className="check-history">
      <h3>Changes to this check</h3>
      <ul className="timeline">
        {rows.map((h, i) => (
          <li key={`${h.ChangedAt}-${i}`}>
            <span className="small">
              {h.FromValid !== h.ToValid
                ? <>Verdict changed from <strong>{VERDICT[h.FromValid] || h.FromValid}</strong> to <strong>{VERDICT[h.ToValid] || h.ToValid}</strong></>
                : <>Actual issue changed from <strong>{h.FromCategory || 'none'}</strong> to <strong>{h.ToCategory || 'none'}</strong></>}
              {h.FromValid !== h.ToValid && h.FromCategory !== h.ToCategory && <> · actual issue {h.FromCategory || 'none'} → {h.ToCategory || 'none'}</>}
            </span>
            <div className="muted small">
              {h.ChangedByName} · {formatDateTime(h.ChangedAt)}{h.Reason && <> · Reason: {h.Reason}</>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CheckForm({ report, check, categories, onSaved, video, history, atWarehouse }) {
  const [issueValid, setIssueValid] = useState(check?.IssueValid || '');
  const [actualCategory, setActualCategory] = useState(check?.ActualCategory || '');
  const [customIssue, setCustomIssue] = useState(check?.CustomIssue || '');
  const [remarks, setRemarks] = useState(check?.Remarks || '');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Open while the check still has to be done; closed once it has been saved.
  const [open, setOpen] = useState(!check?.IssueValid);
  // Changing a saved verdict (Yes <-> No) needs a short reason.
  const flipping = !!check?.IssueValid && !!issueValid && issueValid !== check.IssueValid;

  const save = async (e) => {
    e.preventDefault();
    const local = {};
    if (!issueValid) local.issueValid = 'Choose Yes or No';
    if (issueValid === 'No' && !actualCategory && !customIssue.trim() && remarks.trim().length < 5) {
      local.remarks = 'Say what you found: pick the actual issue, describe a custom issue, or add remarks';
    }
    if (flipping && reason.trim().length < 3) local.reason = 'Say why you are changing the verdict';
    setErrors(local);
    setMessage('');
    setFailed(false);
    if (Object.keys(local).length) return;

    setBusy(true);
    try {
      const saved = await api.saveWarehouseCheck(report.ReportID, { issueValid, actualCategory, customIssue, remarks, reason: flipping ? reason : '' });
      setMessage(check?.IssueValid ? 'Warehouse check updated.' : 'Warehouse check saved.');
      setReason('');
      onSaved(saved);
    } catch (err) {
      setErrors(err.body?.fields || {});
      setMessage(err.message);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      {/* The header is the dropdown: click it to open or close the check and the video. */}
      <button type="button" className="pune-head" aria-expanded={open} aria-controls="wh-check-body" onClick={() => setOpen((v) => !v)}>
        <h2>Warehouse check</h2>
        <svg className={`pune-chevron${open ? ' open' : ''}`} viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <div id="wh-check-body" className="collapse-body wh-check-body" hidden={!open}>
      <form onSubmit={save}>
      <fieldset className="radio-row">
        <legend>Is the agent's issue valid? *</legend>
        {[['Yes', 'Yes, issue is correct'], ['No', 'No, issue is not correct']].map(([v, label]) => (
          <label key={v} className="check">
            <input type="radio" name="issueValid" value={v} checked={issueValid === v} onChange={() => setIssueValid(v)} /> {label}
          </label>
        ))}
        {errors.issueValid && <span className="field-error">{errors.issueValid}</span>}
      </fieldset>

      <label>
        Actual issue {issueValid === 'No' ? '(what you found)' : '(if different or additional)'}
        <select value={actualCategory} onChange={(e) => setActualCategory(e.target.value)}>
          <option value="">— None —</option>
          {categories.map((c) => <option key={c}>{c}</option>)}
        </select>
      </label>

      <label>
        Custom issue (not in the list)
        <textarea rows={2} value={customIssue} onChange={(e) => setCustomIssue(e.target.value)} placeholder="Optional: describe any other problem you found" />
      </label>

      <label>
        Remarks
        <textarea rows={3} value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional" />
        {errors.remarks && <span className="field-error">{errors.remarks}</span>}
      </label>

      {flipping && (
        <label>
          Why are you changing the verdict? *
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. Selected the wrong option by mistake" />
          {errors.reason && <span className="field-error">{errors.reason}</span>}
        </label>
      )}
      {!atWarehouse && check?.IssueValid && (
        <p className="muted small">This product has left the warehouse. You can still correct the check; the change is recorded.</p>
      )}

      {message && <div className={`alert ${failed || Object.keys(errors).length ? 'error' : 'success'}`}>{message}</div>}
      <div className="actions">
        <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : check?.IssueValid ? 'Update check' : 'Save check'}</button>
      </div>
      </form>
      <CorrectionHistory rows={history} />
      {video}
      </div>
    </section>
  );
}

export default function WarehouseCheck() {
  const { id } = useParams();
  const { user, appConfig, agentName } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [showPune, setShowPune] = useState(false);
  const [corrections, setCorrections] = useState([]);

  const loadCorrections = () => api.checkHistory(id).then(setCorrections).catch(() => setCorrections([]));
  useEffect(() => {
    api.getReport(id).then(setData).catch((e) => setError(e.message));
    loadCorrections();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!['warehouse', 'admin'].includes(user.role)) return <Navigate to="/" replace />;
  if (error && !data) return <div className="alert error">{error}</div>;
  if (!data) return <p className="muted">Loading…</p>;

  const { report, history } = data;
  const check = data.warehouseCheck;
  const setCheck = (c) => setData((d) => ({ ...d, warehouseCheck: c }));
  const onCheckSaved = (c) => { setCheck(c); loadCorrections(); };
  const atWarehouse = report.HandlingStatus === 'Sent to Warehouse';
  // The Pune office (agent) part is complete: status, issue report and video are all in.
  const puneDone = missingSteps(report).length === 0;
  const sent = history.filter((h) => h.ToStatus === 'Sent to Warehouse').at(-1);

  return (
    <>
      <p><Link to="/warehouse">← Back to warehouse</Link></p>
      <div className="page-head">
        <h1>AWB {report.AWB}</h1>
        <VerdictBadge issueValid={check?.IssueValid} />
      </div>

      {!atWarehouse && (
        <div className="alert warn">
          This product is no longer marked “Sent to Warehouse” (status: {report.HandlingStatus}).
          {check?.IssueValid ? ' You can still correct the saved check below.' : " It can't be checked here."}
        </div>
      )}

      <SeznikNotes notes={data.seznik} />

      <div className="pune-wrap">
        <section className="card">
          {/* The whole header is the dropdown: click it to open or close the details. */}
          <button type="button" className="pune-head" aria-expanded={showPune} aria-controls="pune-info" onClick={() => setShowPune((v) => !v)}>
            <h2>Pune Office remark</h2>
            {puneDone && (
              <span className="tag-completed">
                Completed
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" /><path d="m8 12.5 2.7 2.7L16 9.5" />
                </svg>
              </span>
            )}
            <svg className={`pune-chevron${showPune ? ' open' : ''}`} viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          <div id="pune-info" hidden={!showPune}>
            <dl className="details">
              <dt>Product</dt><dd>{report.ProductName} <span className="muted small">({PRODUCT_LABELS[report.ProductType]})</span></dd>
              <dt>Customer</dt><dd>{report.CustomerName}</dd>
              <dt>Customer number</dt><dd>{report.CustomerPhone || '—'}</dd>
              <dt>Serial number</dt><dd>{report.SerialNumber || '—'}</dd>
              <dt>AWB</dt><dd>{report.AWB}</dd>
              <dt>Agent</dt><dd>{agentName(report.AssignedAgent || report.CreatedBy)}</dd>
              <dt>Sent to warehouse</dt><dd>{sent ? `${formatDateTime(sent.ChangedAt)} by ${agentName(sent.ChangedBy)}` : '—'}</dd>
            </dl>
            <h3 className="pune-sub">What the agent reported</h3>
            <dl className="details">
              <dt>Issue found</dt><dd>{report.IssueFound || '—'}</dd>
              {report.IssueFound === 'Yes' && (<><dt>Category</dt><dd><strong>{report.IssueCategory}</strong></dd></>)}
              <dt>Description</dt><dd className="pre-wrap">{report.IssueDescription || '—'}</dd>
              <dt>Agent's video</dt>
              <dd>
                {report.VideoURL
                  ? <><a href={report.VideoURL} target="_blank" rel="noreferrer">Watch in WorkDrive</a> <span className="muted small">· {formatDateTime(report.VideoUploadedAt)}</span></>
                  : '—'}
              </dd>
            </dl>
          </div>
        </section>
      </div>

      {check?.CheckedAt && (
        <p className="muted small">Last checked {formatDateTime(check.CheckedAt)} by {agentName(check.CheckedBy)}.</p>
      )}

      {/* A first check needs the product at the warehouse; a saved check can always be corrected. */}
      {(atWarehouse || check?.IssueValid) && (
        <CheckForm
          key={report.ReportID}
          report={report}
          check={check}
          categories={appConfig?.issueCategories[report.ProductType] || []}
          onSaved={onCheckSaved}
          history={corrections}
          atWarehouse={atWarehouse}
          video={atWarehouse ? (
            <VideoCard
              embedded
              report={report}
              apiBase={`/api/warehouse/${encodeURIComponent(report.ReportID)}`}
              blobFolder="warehouse-videos"
              // '' (not undefined), otherwise VideoCard falls back to the agent's video.
              videoURL={check?.VideoURL || ''}
              videoUploadedAt={check?.VideoUploadedAt || ''}
              title="Warehouse video (up to 90 seconds)"
              onUploaded={setCheck}
            />
          ) : check?.VideoURL ? (
            <div className="video-embedded">
              <h3>Warehouse video</h3>
              <p className="small"><a href={check.VideoURL} target="_blank" rel="noreferrer">Open in WorkDrive</a> <span className="muted">· {formatDateTime(check.VideoUploadedAt)}</span></p>
            </div>
          ) : null}
        />
      )}
    </>
  );
}

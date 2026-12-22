import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { api } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import ProductImage from '../components/ProductImage.jsx';
import AssignmentCard from '../components/AssignmentCard.jsx';
import VideoCard from '../components/VideoCard.jsx';
import LabelCard from '../components/LabelCard.jsx';
import SeznikNotes from '../components/SeznikNotes.jsx';
import { VerdictBadge } from './Warehouse.jsx';
import { formatDateTime, PRODUCT_LABELS } from '../utils/format.js';
import { matchModel, serialMismatch } from '../utils/products.js';
import Icon from '../components/Icon.jsx';

import { missingSteps } from '../utils/progress.js';

const WAREHOUSE = 'Sent to Warehouse';

// The text reader is large, so it loads only when "📷 Scan" is pressed.
const SerialScanner = lazy(() => import('../components/SerialScanner.jsx'));

// The issue report as saved on the report, in the form's shape.
const issueFromReport = (r) => ({
  reportId: r.ReportID,
  issueFound: r.IssueFound || '',
  category: r.IssueCategory || '',
  description: r.IssueDescription || '',
});

// What's still missing in the issue form (empty object = complete).
function issueErrors({ issueFound, category, description }) {
  const errors = {};
  if (!issueFound) errors.issueFound = 'Choose Yes or No';
  if (issueFound === 'Yes' && !category) errors.issueCategory = 'Select an issue category';
  if (issueFound === 'Yes' && description.trim().length < 5) errors.issueDescription = 'Describe the issue (at least 5 characters)';
  return errors;
}

// The issue report fields. Nothing is saved here: the page's Submit button saves them.
function IssueFields({ value, onChange, categories, errors, disabled }) {
  const set = (key) => (v) => onChange({ ...value, [key]: v });
  return (
    <section id="issue" className="card">
      <h2>Issue report</h2>
      <fieldset className="radio-row" disabled={disabled}>
        <legend>Issue found? *</legend>
        {['Yes', 'No'].map((v) => (
          <label key={v} className="check">
            <input type="radio" name="issueFound" value={v} checked={value.issueFound === v} onChange={() => set('issueFound')(v)} /> {v}
          </label>
        ))}
        {errors.issueFound && <span className="field-error">{errors.issueFound}</span>}
      </fieldset>

      {value.issueFound === 'Yes' && (
        <label>
          Issue category *
          <select value={value.category} onChange={(e) => set('category')(e.target.value)} disabled={disabled}>
            <option value="">Select…</option>
            {categories.map((c) => <option key={c}>{c}</option>)}
          </select>
          {errors.issueCategory && <span className="field-error">{errors.issueCategory}</span>}
        </label>
      )}

      <label>
        Description {value.issueFound === 'Yes' ? '*' : '(optional)'}
        <textarea rows={4} value={value.description} onChange={(e) => set('description')(e.target.value)} disabled={disabled} />
        {errors.issueDescription && <span className="field-error">{errors.issueDescription}</span>}
      </label>
    </section>
  );
}

// Submit needs Attended. A report already at the warehouse can still be corrected and
// re-submitted (its status then stays Sent to Warehouse).
const SUBMIT_STATUSES = ['Attended', WAREHOUSE];

// One "Report actions" bar with both steps:
// - Submit report saves issue report, then video, then status. Enabled only when all three are
//   done; only what changed is saved, so Retry continues where it stopped.
// - Send to Warehouse is the hand-over after that: issue report, video and Attended must all be
//   SAVED (the server checks the same). Optional note, then a confirm click.
function ReportActions({ report, history, checks, changes, step, error, done, unsaved, onSubmit, onSent }) {
  const [note, setNote] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');

  const atWarehouse = report.HandlingStatus === WAREHOUSE;
  const sent = atWarehouse && [...history].reverse().find((h) => h.ToStatus === WAREHOUSE);
  const canSubmit = checks.every((c) => c.ok) && changes && !step;
  const missingSaved = [
    Object.keys(issueErrors(issueFromReport(report))).length && 'issue report',
    !report.VideoURL && 'video',
    report.HandlingStatus !== 'Attended' && 'status Attended',
  ].filter(Boolean);
  const canSend = !atWarehouse && !missingSaved.length && !unsaved;

  const send = async () => {
    setSending(true);
    setSendError('');
    try {
      await api.setStatus(report.ReportID, WAREHOUSE, note.trim());
      setNote('');
      setConfirming(false);
      await onSent();
    } catch (err) {
      setSendError(err.message);
    } finally {
      setSending(false);
    }
  };

  // One line under the title saying what's needed next.
  const pending = checks.filter((c) => !c.ok).map((c) => c.label.toLowerCase());
  let hint = 'Complete the inspection details and submit report, or dispatch to warehouse.';
  if (atWarehouse) hint = `🚚 Sent to the warehouse${sent ? ` on ${formatDateTime(sent.ChangedAt)}` : ''}.`;
  else if (pending.length) hint = `To submit, still needed: ${pending.join(', ')}.`;
  else if (changes) hint = 'Ready to submit. Send to Warehouse unlocks after that.';
  else if (canSend) hint = 'Report is saved. Send it to the warehouse when it leaves your desk.';

  return (
    <section className="card report-actions">
      <div className="report-actions-row">
        <div className="report-actions-text">
          <h2>Report actions</h2>
          <p className="muted small">{hint}</p>
        </div>
        <div className="report-actions-buttons">
          <button type="button" className="btn primary" disabled={!canSubmit} onClick={onSubmit}>
            {step ? 'Submitting…' : error ? '↻ Retry' : done && !changes ? '✔ Saved' : '✔ Submit report'}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!canSend || confirming}
            title={canSend ? undefined : atWarehouse ? 'Already at the warehouse' : 'Submit the report first'}
            onClick={() => setConfirming(true)}
          >
            🚚 Send to Warehouse
          </button>
        </div>
      </div>
      {confirming && canSend && (
        <div className="report-actions-confirm">
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Note for the warehouse (optional)" disabled={sending} />
          <button type="button" className="btn ghost" disabled={sending} onClick={() => setConfirming(false)}>Cancel</button>
          <button type="button" className="btn primary" disabled={sending} onClick={send}>{sending ? 'Sending…' : 'Yes, send to warehouse'}</button>
        </div>
      )}
      {step && <div className="alert info">{step}</div>}
      {error && <div className="alert error">Not finished: {error}. What was already saved stays saved; press Retry to finish the rest.</div>}
      {sendError && <div className="alert error">{sendError}</div>}
      {done && !changes && !step && !atWarehouse && <div className="alert success">Report submitted ✅</div>}
    </section>
  );
}

// Shows the serial number with an Edit button. Saving updates the report and overwrites the
// serial number in the CRM.
function SerialNumberField({ report, canEdit, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(report.SerialNumber || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState(null); // { tone, text }
  const [scanning, setScanning] = useState(false);
  const { appConfig } = useAuth();
  // A serial number of another product family (MG20 / SK20 / DV20) is refused.
  const serialWarning = serialMismatch(appConfig?.productFamilies, report.ProductType, report.ProductName, value, PRODUCT_LABELS[report.ProductType]);

  const start = () => {
    setValue(report.SerialNumber || '');
    setError('');
    setNote(null);
    setEditing(true);
  };
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api.setSerialNumber(report.ReportID, value);
      onSaved(res.report);
      setEditing(false);
      const crm = res.crm || {};
      if (crm.status === 'failed') setNote({ tone: 'warn', text: `Saved on the report, but the CRM could not be updated: ${crm.reason}` });
      else if (crm.status === 'skipped') setNote({ tone: 'muted', text: `Saved on the report. ${crm.reason || ''}` });
      else if (crm.status === 'saved') setNote({ tone: 'ok', text: 'Saved on the report and in the CRM.' });
    } catch (err) {
      setError(err.body?.fields?.serialNumber || err.message);
    } finally {
      setBusy(false);
    }
  };

  // Editing: its own block under the details (label, field with a tick, two buttons, camera panel).
  if (editing) {
    return (
      <div className="serial-edit">
        <form onSubmit={save}>
          <label>Serial number <span className="req">*</span>
            <span className={`input-icon ${value.trim() && !serialWarning ? 'ok' : ''}`}>
              <input value={value} onChange={(e) => setValue(e.target.value)} autoFocus maxLength={100} placeholder="Serial number" />
              {value.trim() && !serialWarning && <span className="input-check"><Icon name="check-circle" size={18} /></span>}
            </span>
          </label>
          {(serialWarning || error) && <div className="field-error">{serialWarning || error}</div>}
          <div className="serial-edit-actions">
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setScanning((s) => !s)} aria-expanded={scanning}>
              <Icon name="scan" /> Scan barcode / label
            </button>
            <button className="btn primary" disabled={busy || !!serialWarning || !value.trim()}>{busy ? 'Saving…' : 'Save Serial Number'}</button>
          </div>
          <button type="button" className="btn-link" disabled={busy} onClick={() => { setScanning(false); setEditing(false); }}>Cancel</button>
        </form>
        {scanning && (
          <Suspense fallback={<p className="muted small">Starting camera…</p>}>
            <SerialScanner onDetected={(s) => { setValue(s); setScanning(false); }} onClose={() => setScanning(false)} />
          </Suspense>
        )}
      </div>
    );
  }
  return (
    <dl className="details">
      <dt>Serial number</dt>
      <dd>
        {report.SerialNumber || '—'}{' '}
        {canEdit && <button type="button" className="link-btn small" onClick={start}>{report.SerialNumber ? 'Edit' : 'Add'}</button>}
        {note && <div className={`small ${note.tone === 'warn' ? 'field-error' : 'muted'}`}>{note.text}</div>}
      </dd>
    </dl>
  );
}


export default function ReportDetail() {
  const { id } = useParams();
  const { user, appConfig, agentName } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState('');
  const { hash } = useLocation();
  const [copied, setCopied] = useState(false);
  // Copy the AWB to the clipboard (shows a tick for a moment).
  const copyAwb = async (awb) => {
    try {
      await navigator.clipboard.writeText(awb);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard not allowed: nothing to do */ }
  };
  // Unsaved work, saved together by Submit report.
  const [issue, setIssue] = useState(null); // issue form values (see issueFromReport)
  const [selectedStatus, setSelectedStatus] = useState(''); // '' = keep the saved status
  const [videoPending, setVideoPending] = useState(false); // a recorded video waits for upload
  const uploadRef = useRef(null);
  const [submitStep, setSubmitStep] = useState(''); // what Submit is doing right now
  const [submitError, setSubmitError] = useState('');
  const [submitDone, setSubmitDone] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  // Fill the issue form from the report when it opens (not on later reloads, which would wipe
  // what the agent is typing).
  useEffect(() => {
    if (data?.report && issue?.reportId !== data.report.ReportID) setIssue(issueFromReport(data.report));
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const load =() => api.getReport(id).then(setData).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Links such as /reports/R-1#issue scroll to that section once the report has loaded.
  useEffect(() => {
    if (data && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth' });
  }, [data, hash]);

  // Warehouse staff work on their own page for a report.
  if (user.role === 'warehouse') return <Navigate to={`/warehouse/${encodeURIComponent(id)}`} replace />;
  if (error && !data) return <div className="alert error">{error}</div>;
  if (!data) return <p className="muted">Loading…</p>;
  const { report, history } = data;
  const check = data.warehouseCheck;

  // ---- Submit report: issue report + video + status, saved in that order (the server needs the
  // issue report and video before Sent to Warehouse). Only what changed is saved.
  const form = issue && issue.reportId === report.ReportID ? issue : issueFromReport(report);
  const formErrors = issueErrors(form);
  const issueDirty = form.issueFound !== (report.IssueFound || '')
    || (form.issueFound === 'Yes' && form.category !== (report.IssueCategory || ''))
    || form.description.trim() !== (report.IssueDescription || '').trim();
  const targetStatus = selectedStatus || report.HandlingStatus;
  const statusChanged = targetStatus !== report.HandlingStatus;
  const changes = issueDirty || videoPending || statusChanged;
  const submitting = Boolean(submitStep);
  const checks = [
    { label: 'Issue report', ok: !Object.keys(formErrors).length, hint: 'choose Yes/No (and category + description for Yes)' },
    { label: 'Video', ok: Boolean(report.VideoURL) || videoPending, hint: 'record or choose a video' },
    { label: 'Status: Attended', ok: SUBMIT_STATUSES.includes(targetStatus), hint: 'pick Attended above' },
  ];

  const submit = async () => {
    setShowErrors(true);
    if (!checks.every((c) => c.ok) || !changes) return;
    setSubmitError('');
    setSubmitDone(false);
    try {
      if (issueDirty) {
        setSubmitStep('Saving the issue report…');
        const updated = await api.saveIssue(report.ReportID, {
          issueFound: form.issueFound, issueCategory: form.category, issueDescription: form.description,
        });
        setData((d) => ({ ...d, report: updated }));
      }
      if (videoPending && uploadRef.current) {
        setSubmitStep('Uploading the video to WorkDrive… this can take up to a minute.');
        await uploadRef.current(); // the video card shows the progress and updates the report
      }
      if (statusChanged) {
        setSubmitStep(`Setting the status to ${targetStatus}…`);
        await api.setStatus(report.ReportID, targetStatus, notes);
        setNotes('');
        setSelectedStatus('');
      }
      await load();
      setShowErrors(false);
      setSubmitDone(true);
    } catch (err) {
      setSubmitError(err.message);
    } finally {
      setSubmitStep('');
    }
  };

  return (
    <>
      <div className="page-head">
        <h1>Report {report.ReportID}</h1>
        <StatusBadge status={report.HandlingStatus} />
      </div>
      {error && <div className="alert error">{error}</div>}
      {missingSteps(report).length > 0 && (
        <div className="alert warn">
          <strong>Not completed yet.</strong> Still to do: {missingSteps(report).join(', ')}.
        </div>
      )}

      <div className="detail-grid">
        <section className="card">
          <div className="product-head">
            <ProductImage type={report.ProductType} model={report.ProductName} size={56} />
            <div className="product-head-text">
              <h2>{matchModel(appConfig?.productFamilies, report.ProductType, report.ProductName) || PRODUCT_LABELS[report.ProductType]}</h2>
              <p className="muted small">Product details · Report {report.ReportID}</p>
            </div>
          </div>
          <dl className="details">
            <dt>AWB</dt>
            <dd>
              {report.AWB}{' '}
              <button type="button" className="icon-btn inline" onClick={() => copyAwb(report.AWB)} aria-label="Copy AWB number" title={copied ? 'Copied' : 'Copy AWB number'}>
                <Icon name={copied ? 'check' : 'copy'} />
              </button>
            </dd>
            <dt>Customer</dt><dd>{report.CustomerName}</dd>
            <dt>Customer number</dt><dd>{report.CustomerPhone || '—'}</dd>
            <dt>Product</dt><dd>{report.ProductName}</dd>
            <dt>Details from</dt><dd>{report.DetailsSource === 'crm' ? 'Zoho CRM' : 'Manual entry'}</dd>
            <dt>Created</dt><dd>{formatDateTime(report.CreatedAt)} by {agentName(report.CreatedBy)}</dd>
          </dl>
          <SerialNumberField
            report={report}
            canEdit={user.role === 'admin' || (report.AssignedAgent || report.CreatedBy) === user.id}
            onSaved={(updated) => setData((d) => ({ ...d, report: updated }))}
          />
        </section>

        <section className="card">
          <h2>Product inspection</h2>
          <p className="muted small">Pick the handling status. It's saved when you press Submit report. Every change is recorded below.</p>
          <div className="status-buttons">
            {/* Sent to Warehouse has its own step below (after Submit report). */}
            {appConfig?.statuses.filter((s) => s !== WAREHOUSE).map((s) => (
              <button
                key={s}
                type="button"
                className={`btn ${targetStatus === s ? 'primary' : 'ghost'}`}
                disabled={submitting}
                aria-pressed={targetStatus === s}
                onClick={() => setSelectedStatus(s === report.HandlingStatus ? '' : s)}
              >
                {s}
              </button>
            ))}
          </div>
          {report.HandlingStatus === WAREHOUSE && !statusChanged && (
            <p className="small">🚚 This product is at the warehouse. Picking a status here takes it back from the warehouse when you submit.</p>
          )}
          {statusChanged && (
            <p className="small">Selected <strong>{targetStatus}</strong>, not saved yet. Press <strong>Submit report</strong> to save it.</p>
          )}
          <h3>Status history</h3>
          <ol className="timeline">
            {history.map((h, i) => (
              <li key={i}>
                <strong>{h.FromStatus ? `${h.FromStatus} → ${h.ToStatus}` : h.ToStatus}</strong>
                <span className="muted small"> · {formatDateTime(h.ChangedAt)} · {agentName(h.ChangedBy)}</span>
                {h.Notes && <div className="small">{h.Notes}</div>}
              </li>
            ))}
          </ol>
        </section>
      </div>

      <SeznikNotes notes={data.seznik} />

      {(report.HandlingStatus === WAREHOUSE || check) && (
        <section className="card">
          <div className="page-head">
            <h2>Warehouse Check Remark</h2>
            <VerdictBadge issueValid={check?.IssueValid} />
          </div>
          {!check?.IssueValid ? (
            <p className="muted small">The warehouse has not checked this product yet.</p>
          ) : (
            <dl className="details">
              <dt>Agent's issue valid?</dt><dd><strong>{check.IssueValid}</strong></dd>
              {check.ActualCategory && (<><dt>Actual issue</dt><dd>{check.ActualCategory}</dd></>)}
              {check.CustomIssue && (<><dt>Custom issue</dt><dd className="pre-wrap">{check.CustomIssue}</dd></>)}
              {check.Remarks && (<><dt>Remarks</dt><dd className="pre-wrap">{check.Remarks}</dd></>)}
              <dt>Checked</dt><dd>{formatDateTime(check.CheckedAt)} by {agentName(check.CheckedBy)}</dd>
            </dl>
          )}
          {check?.VideoURL && (
            <p className="small"><a href={check.VideoURL} target="_blank" rel="noreferrer">Watch warehouse video</a> · {formatDateTime(check.VideoUploadedAt)}</p>
          )}
          {user.role === 'admin' && report.HandlingStatus === WAREHOUSE && (
            <Link className="btn ghost small" to={`/warehouse/${encodeURIComponent(report.ReportID)}`}>Open warehouse check</Link>
          )}
        </section>
      )}

      <IssueFields
        value={form}
        onChange={(v) => { setIssue(v); setSubmitDone(false); }}
        categories={appConfig?.issueCategories[report.ProductType] || []}
        errors={showErrors ? formErrors : {}}
        disabled={submitting}
      />

      <div className="detail-grid">
        <AssignmentCard report={report} assignments={data.assignments || []} onChanged={load}>
          <label className="assignment-notes">
            Inspection notes (saved with the status when you submit)
            <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
          </label>
        </AssignmentCard>
        <VideoCard
          report={report}
          uploadRef={uploadRef}
          onPendingChange={(p) => { setVideoPending(p); if (p) setSubmitDone(false); }}
          onUploaded={(updated) => setData((d) => ({ ...d, report: updated }))}
        />
      </div>

      <LabelCard report={report} labelPrints={data.labelPrints || []} onPrinted={load} />

      <ReportActions
        report={report}
        history={history}
        checks={checks}
        changes={changes}
        step={submitStep}
        error={submitError}
        done={submitDone}
        unsaved={changes || submitting}
        onSubmit={submit}
        onSent={load}
      />
    </>
  );
}

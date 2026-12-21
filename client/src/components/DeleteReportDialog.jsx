import { useEffect, useState } from 'react';
import { api } from '../api/client.js';

// Admin only: confirmation pop-up for deleting a report. The server deletes it from the Sheet,
// empties the CRM fields the app wrote and, if ticked, moves its videos to the WorkDrive trash.
// onDeleted(result) gets the server's answer (what happened in the CRM and WorkDrive).
export default function DeleteReportDialog({ report, agent, onClose, onDeleted }) {
  const [deleteVideos, setDeleteVideos] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const atWarehouse = report.HandlingStatus === 'Sent to Warehouse';

  // Esc closes it (not while deleting).
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      onDeleted(await api.deleteReport(report.ReportID, deleteVideos));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={() => !busy && onClose()}>
      <div className="modal danger-modal" role="dialog" aria-modal="true" aria-labelledby="delete-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="delete-title">Delete report?</h2>
        <p>
          Report <strong>{report.ReportID}</strong>: AWB <strong>{report.AWB}</strong>,
          {' '}{report.CustomerName || 'no customer name'}, {report.ProductName}{agent ? `, agent ${agent}` : ''}.
        </p>
        <ul className="small">
          <li>The report and its history, assignments, label prints, warehouse check and corrections are removed from the Sheet.</li>
          <li>The serial number, issue details and video links in the CRM are emptied (the customer record stays).</li>
        </ul>
        {atWarehouse && <div className="alert warn">This product has been sent to the warehouse. Its warehouse check will be deleted too.</div>}
        <label className="check-line">
          <input type="checkbox" checked={deleteVideos} onChange={(e) => setDeleteVideos(e.target.checked)} disabled={busy} />
          Also delete the videos from WorkDrive (they go to the WorkDrive trash)
        </label>
        <p className="muted small">This can't be undone.</p>
        {error && <div className="alert error">{error}</div>}
        <div className="actions">
          <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="btn danger" disabled={busy} onClick={remove}>{busy ? 'Deleting…' : 'Delete permanently'}</button>
        </div>
      </div>
    </div>
  );
}

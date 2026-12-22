import { lazy, Suspense, useCallback, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../api/client.js';
import { awbFromScan } from '../utils/scan.js';
import { useAuth } from '../context/AuthContext.jsx';

// The barcode library is large, so it loads only when the camera is opened.
const CameraScanner = lazy(() => import('../components/CameraScanner.jsx'));
const SerialScanner = lazy(() => import('../components/SerialScanner.jsx'));
import StatusBadge from '../components/StatusBadge.jsx';
import SeznikNotes from '../components/SeznikNotes.jsx';
import Icon from '../components/Icon.jsx';
import { PRODUCT_LABELS, formatDateTime } from '../utils/format.js';
import { matchModel, sectionOf, serialMismatch } from '../utils/products.js';

const EMPTY = { customerName: '', customerPhone: '', productName: '', serialNumber: '' };
// The "Customer not in the CRM?" form. The last four are what the customer reported (optional).
const EMPTY_CRM = {
  awb: '', customerName: '', customerPhone: '', serialNumber: '', productName: '',
  reportedIssue: '', issueCategory: '', issueSubCategory: '', resolutionMethod: '',
};

// A dropdown of the CRM's choices; plain text box when the list couldn't be loaded.
function OptionField({ label, value, onChange, options }) {
  return (
    <label>{label}
      {options?.length ? (
        <select value={value} onChange={onChange}>
          <option value="">Select…</option>
          {value && !options.includes(value) && <option>{value}</option>}
          {options.map((o) => <option key={o}>{o}</option>)}
        </select>
      ) : <input value={value} onChange={onChange} maxLength={255} />}
    </label>
  );
}

export default function NewReport() {
  const { type } = useParams();
  const navigate = useNavigate();
  const { appConfig } = useAuth();

  const [awb, setAwb] = useState('');
  const [camera, setCamera] = useState(false);
  const [lookup, setLookup] = useState(null); // { awb, details, existingReports }
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [duplicateId, setDuplicateId] = useState('');
  const [serialScan, setSerialScan] = useState(false);
  const [copied, setCopied] = useState(false);
  const awbInputRef = useRef(null);

  const runLookup = useCallback(async (raw) => {
    const value = awbFromScan(raw).toUpperCase();
    setAwb(value);
    setError('');
    setFieldErrors({});
    setDuplicateId('');
    if (appConfig && !new RegExp(appConfig.awbPattern).test(value)) {
      setError('Invalid AWB number: use 6–25 letters or digits.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.lookupAwb(value);
      setLookup(res);
      const models = appConfig?.productModels?.[type] || [];
      // Product: the full CRM product name if it belongs to this section; without CRM data,
      // preselect the family when the section has only one.
      const productName = res.details
        ? (matchModel(appConfig?.productFamilies, type, res.details.productName) ? res.details.productName.trim() : '')
        : models.length === 1 ? models[0] : '';
      setForm(res.details ? {
        customerName: res.details.customerName || '',
        customerPhone: res.details.customerPhone || '',
        productName,
        serialNumber: res.details.serialNumber || '',
      } : { ...EMPTY, productName });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }, [appConfig, type]);

  // "Add customer to CRM": for a customer that isn't in the CRM yet.
  const [addOpen, setAddOpen] = useState(false);
  const [crmForm, setCrmForm] = useState(EMPTY_CRM);
  const [crmBusy, setCrmBusy] = useState(false);
  const [crmError, setCrmError] = useState('');
  const [crmFields, setCrmFields] = useState({});
  const [crmOptions, setCrmOptions] = useState(null); // dropdown choices from the CRM, loaded when the form opens
  const setCrm = (k) => (e) => setCrmForm((f) => ({ ...f, [k]: e.target.value }));

  const toggleAdd = () => {
    setAddOpen((o) => !o);
    setCrmError('');
    setCrmForm((f) => ({ ...f, awb: f.awb || awb }));
    if (!crmOptions) api.crmOptions().then(setCrmOptions).catch(() => setCrmOptions({ available: false }));
  };

  // "Add customer" form: a customer in neither CRM module.
  const addToCrm = (e) => {
    e.preventDefault();
    saveCustomerAndCreate(crmForm, (msg, fields) => { setCrmFields(fields); setCrmError(msg); });
  };

  // AWB found in Seznik_Automation but not in Mustangg_Issue: save the customer to Mustangg_Issue
  // (where the app keeps its issue details and video links), then create the report.
  const saveFromSeznik = () => {
    const crmName = crmProductFor(form.productName);
    if (!crmName) {
      setError(`"${form.productName}" has no matching product to save in Mustangg_Issue. Use "Add customer" above and pick the product.`);
      return;
    }
    // What the customer reported (read from Seznik_Automation) is saved on the new record too.
    const notes = lookup.details?.seznik || {};
    saveCustomerAndCreate(
      {
        awb: lookup.awb, customerName: form.customerName, customerPhone: form.customerPhone, serialNumber: form.serialNumber, productName: crmName,
        reportedIssue: notes.reportedIssue || '', issueCategory: notes.issueCategory || '',
        issueSubCategory: notes.issueSubCategory || '', resolutionMethod: notes.resolutionMethod || '',
      },
      (msg, fields) => { setFieldErrors(fields); setError(msg); },
    );
  };

  // The Mustangg_Issue product (CRM Products list) of the same family as a product name.
  const crmProductFor = (name) => {
    const family = matchModel(appConfig?.productFamilies, type, name);
    return family ? (appConfig?.crmProducts?.[type] || []).find((p) => matchModel(appConfig?.productFamilies, type, p) === family) || '' : '';
  };

  const saveCustomerAndCreate = async (input, showError) => {
    setCrmBusy(true);
    setCrmError('');
    setCrmFields({});
    setError('');
    setFieldErrors({});
    let res;
    try {
      res = await api.addCrmCustomer(input);
    } catch (err) {
      showError(err instanceof ApiError && err.status === 409 ? `${err.message}. Search for it above instead.` : err.message, err.body?.fields || {});
      setCrmBusy(false);
      return;
    }

    // Fill the report form with the saved details first (the CRM search can take a moment to
    // show a new record). If creating the report below fails, the agent just clicks Create report.
    const details = {
      customerName: res.details.customerName || '',
      customerPhone: res.details.customerPhone || '',
      productName: matchModel(appConfig?.productFamilies, type, res.details.productName) ? res.details.productName.trim() : '',
      serialNumber: res.details.serialNumber || '',
    };
    setAwb(res.awb);
    setLookup({ awb: res.awb, details: res.details, existingReports: [] });
    setForm(details);
    setError('');
    setDuplicateId('');
    setAddOpen(false);
    setCrmForm(EMPTY_CRM);

    // Then create the report for this customer straight away.
    try {
      const report = await api.createReport({ productType: type, awb: res.awb, ...details, detailsSource: 'crm', allowDuplicate: false });
      navigate(`/reports/${report.ReportID}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setDuplicateId(err.body.existingReportId);
        setError(err.message);
      } else {
        setFieldErrors(err.body?.fields || {});
        setError(`Customer saved in the CRM, but the report wasn't created: ${err.message}. Check the details below and click Create report.`);
      }
    } finally {
      setCrmBusy(false);
    }
  };

  const onDetected = useCallback((text) => {
    setCamera(false);
    runLookup(text);
  }, [runLookup]);

  if (!PRODUCT_LABELS[type]) return <Navigate to="/products" replace />;

  const submit = async (e, allowDuplicate = false) => {
    e?.preventDefault();
    setBusy(true);
    setError('');
    setFieldErrors({});
    try {
      const report = await api.createReport({
        productType: type,
        awb: lookup.awb,
        ...form,
        detailsSource: lookup.details ? 'crm' : 'manual',
        allowDuplicate,
      });
      navigate(`/reports/${report.ReportID}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setDuplicateId(err.body.existingReportId);
      setFieldErrors(err.body?.fields || {});
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // Copy the AWB to the clipboard (shows a tick for a moment).
  const copyAwb = async () => {
    try {
      await navigator.clipboard.writeText(lookup.awb);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard not allowed: nothing to do */ }
  };

  // "Back to previous": step 1 again, with the AWB still typed in.
  const backToScan = () => {
    setLookup(null);
    setForm(EMPTY);
    setError('');
    setFieldErrors({});
    setDuplicateId('');
    setSerialScan(false);
    awbInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    awbInputRef.current?.focus();
  };
  const openReports = lookup?.existingReports || [];
  // In Seznik_Automation only: the customer must be saved to Mustangg_Issue before the report.
  const onlyInSeznik = lookup?.details?.inMustangg === false;

  // Each section only takes its own product families (Printers: DEV Printer, Vacuum: Mustangg / Stark).
  const models = appConfig?.productModels?.[type] || [];
  const crmProduct = lookup?.details?.productName || '';
  const wrongProduct = !!lookup?.details && !matchModel(appConfig?.productFamilies, type, crmProduct);
  const otherSection = wrongProduct ? sectionOf(appConfig?.productFamilies, crmProduct) : null;
  // The product dropdown: the families, plus the exact CRM product when it's a variant (e.g. "CVC – Mustangg Motor").
  // A serial number of another product family (e.g. an SK20 Stark serial on a Mustangg product).
  const serialWarning = serialMismatch(appConfig?.productFamilies, type, form.productName, form.serialNumber, PRODUCT_LABELS[type]);
  const productOptions = form.productName && !models.includes(form.productName) ? [form.productName, ...models] : models;

  return (
    <>
      <h1>New report: {PRODUCT_LABELS[type]}</h1>

      <section className="card">
        <h2>1. Scan AWB</h2>
        <form className="awb-row" onSubmit={(e) => { e.preventDefault(); runLookup(awb); }}>
          <input
            className="awb-input"
            ref={awbInputRef}
            placeholder="Scan with USB scanner or type AWB, then press Enter"
            value={awb}
            onChange={(e) => { setAwb(e.target.value); setLookup(null); }}
            autoFocus
          />
          <button className="btn primary" disabled={busy || !awb.trim()}>Find</button>
          <button type="button" className="btn ghost" onClick={() => setCamera((c) => !c)}>
            {camera ? 'Close camera' : 'Use camera'}
          </button>
        </form>
        {camera && (
          <Suspense fallback={<p className="muted small">Starting camera…</p>}>
            <CameraScanner onDetected={onDetected} onClose={() => setCamera(false)} />
          </Suspense>
        )}
      </section>

      <section className="card">
        <div className="unfinished-head">
          <div>
            <h2>Customer not in the CRM?</h2>
            <p className="muted small">Add the customer to the CRM; the report is created for them straight away.</p>
          </div>
          <button type="button" className="btn ghost small" aria-expanded={addOpen} onClick={toggleAdd}>
            {addOpen ? 'Hide' : 'Add customer'}
          </button>
        </div>
        {addOpen && (
          <form onSubmit={addToCrm}>
            <div className="grid-2">
              <label>AWB number *<input value={crmForm.awb} onChange={(e) => setCrmForm((f) => ({ ...f, awb: e.target.value.toUpperCase() }))} />
                {crmFields.awb && <span className="field-error">{crmFields.awb}</span>}</label>
              <label>Customer name *<input value={crmForm.customerName} onChange={setCrm('customerName')} />
                {crmFields.customerName && <span className="field-error">{crmFields.customerName}</span>}</label>
              <label>Customer number (DT Number)<input value={crmForm.customerPhone} onChange={setCrm('customerPhone')} inputMode="tel" />
                {crmFields.customerPhone && <span className="field-error">{crmFields.customerPhone}</span>}</label>
              <label>Serial number<input value={crmForm.serialNumber} onChange={setCrm('serialNumber')} /></label>
              <label>Product *
                <select value={crmForm.productName} onChange={setCrm('productName')}>
                  <option value="">Select…</option>
                  {(appConfig?.crmProducts?.[type] || []).map((m) => <option key={m}>{m}</option>)}
                </select>
                {crmFields.productName && <span className="field-error">{crmFields.productName}</span>}</label>
            </div>
            <h3 className="form-sub">Customer reported issue &amp; diagnosis <span className="muted small">(optional)</span></h3>
            <label>Customer reported issue
              <textarea rows={3} maxLength={2000} value={crmForm.reportedIssue} onChange={setCrm('reportedIssue')} />
              {crmFields.reportedIssue && <span className="field-error">{crmFields.reportedIssue}</span>}</label>
            <div className="grid-2">
              <OptionField label="Issue category" value={crmForm.issueCategory} onChange={setCrm('issueCategory')} options={crmOptions?.issueCategories?.[type]} />
              <OptionField label="Issue sub category" value={crmForm.issueSubCategory} onChange={setCrm('issueSubCategory')} options={crmOptions?.issueSubCategories} />
              <OptionField label="Resolution method" value={crmForm.resolutionMethod} onChange={setCrm('resolutionMethod')} options={crmOptions?.resolutionMethods} />
            </div>
            {crmError && <div className="alert error">{crmError}</div>}
            <div className="actions">
              <button className="btn primary" disabled={crmBusy || !crmForm.awb.trim() || !crmForm.customerName.trim() || !crmForm.productName}>
                {crmBusy ? 'Saving and creating report…' : 'Save to CRM & create report'}
              </button>
            </div>
          </form>
        )}
      </section>

      {error && (
        <div className={`alert ${duplicateId ? 'warn' : 'error'}`}>
          {duplicateId
            ? `Not saved yet: AWB ${lookup?.awb} already has an open report (${duplicateId}). Open that report, or save a second report for the same AWB.`
            : error}
          {duplicateId && (
            <div className="alert-actions">
              <Link className="btn ghost small" to={`/reports/${duplicateId}`}>Open existing report</Link>
              <button className="btn ghost small" onClick={() => submit(null, true)}>Save a second report</button>
            </div>
          )}
        </div>
      )}

      {lookup && wrongProduct && (
        <div className="alert error">
          {otherSection ? (
            <>
              AWB {lookup.awb} is for <strong>{crmProduct}</strong>, which is a <strong>{PRODUCT_LABELS[otherSection]}</strong> product.
              You can't create it under {PRODUCT_LABELS[type]}.
              <div className="alert-actions">
                <Link className="btn ghost small" to={`/products/${otherSection}/new`}>Go to {PRODUCT_LABELS[otherSection]}</Link>
              </div>
            </>
          ) : (
            <>
              AWB {lookup.awb} is for <strong>{crmProduct || 'an unknown product'}</strong>, which is not a {PRODUCT_LABELS[type]} product.
              You can't create it here. Under {PRODUCT_LABELS[type]} you can only report: {models.join(', ')}.
            </>
          )}
        </div>
      )}

      {lookup && !wrongProduct && (
        <form className="card details-card" onSubmit={(e) => { if (onlyInSeznik) { e.preventDefault(); saveFromSeznik(); } else submit(e); }}>
          <div className="details-head">
            <h2>2. Customer &amp; product details</h2>
          </div>
          {onlyInSeznik ? (
            <div className="alert info alert-icon">
              <Icon name="info" />
              <span>
                Found in Seznik Automation, but this customer isn't in Mustangg_Issue yet. Check the details, then press
                <strong> Save to Mustangg_Issue &amp; create report</strong>: the customer is added to Mustangg_Issue and the report is created.
              </span>
            </div>
          ) : lookup.details ? (
            <div className="alert success alert-icon">
              <Icon name="info" />
              <span>Details found in CRM for AWB <strong>{lookup.awb}</strong>. Please verify before saving.</span>
            </div>
          ) : (
            <div className="alert warn alert-icon">
              <Icon name="info" />
              <span>No CRM record found for AWB <strong>{lookup.awb}</strong>. Enter the details manually.</span>
            </div>
          )}
          {openReports.length > 0 && (
            <div className="alert warn">
              This AWB already has {openReports.length} report(s):
              <ul>
                {openReports.map((r) => (
                  <li key={r.id}>
                    <Link to={`/reports/${r.id}`}>{r.id}</Link> · {formatDateTime(r.createdAt)} · <StatusBadge status={r.status} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="details-grid">
            <label>AWB number
              <span className="input-icon">
                <input value={lookup.awb} readOnly />
                <button type="button" className="icon-btn" onClick={copyAwb} aria-label="Copy AWB number" title={copied ? 'Copied' : 'Copy AWB number'}>
                  <Icon name={copied ? 'check' : 'copy'} />
                </button>
              </span>
            </label>
            <label>Customer name *<input value={form.customerName} onChange={set('customerName')} />
              {fieldErrors.customerName && <span className="field-error">{fieldErrors.customerName}</span>}</label>
            <label>Customer number (DT Number)<input value={form.customerPhone} onChange={set('customerPhone')} inputMode="tel" />
              {fieldErrors.customerPhone && <span className="field-error">{fieldErrors.customerPhone}</span>}</label>
            <label>Serial number
              <span className="input-icon has-chip">
                <input value={form.serialNumber} onChange={set('serialNumber')} placeholder="Enter serial number" />
                <button type="button" className="scan-chip" onClick={() => setSerialScan((s) => !s)} aria-expanded={serialScan}>
                  <Icon name="camera" size={14} /> Scan
                </button>
              </span>
              {(serialWarning || fieldErrors.serialNumber) && <span className="field-error">{serialWarning || fieldErrors.serialNumber}</span>}
            </label>
            <label>Product *
              <select value={form.productName} onChange={set('productName')}>
                <option value="">Select…</option>
                {productOptions.map((m) => <option key={m}>{m}</option>)}
              </select>
              {fieldErrors.productName && <span className="field-error">{fieldErrors.productName}</span>}</label>
          </div>
          {serialScan && (
            <Suspense fallback={<p className="muted small">Starting camera…</p>}>
              <SerialScanner
                onDetected={(s) => { setForm((f) => ({ ...f, serialNumber: s })); setSerialScan(false); }}
                onClose={() => setSerialScan(false)}
              />
            </Suspense>
          )}
          {lookup.details?.seznik && <SeznikNotes notes={{ found: true, ...lookup.details.seznik }} card={false} />}
          <div className="form-footer">
            <button type="button" className="btn-link" onClick={backToScan}><Icon name="chevron-left" /> Back to previous</button>
            {onlyInSeznik ? (
              <button className="btn primary" disabled={crmBusy || !form.productName || !form.customerName.trim() || !!serialWarning}>
                <Icon name="check" /> {crmBusy ? 'Saving and creating report…' : 'Save to Mustangg_Issue & create report'}
              </button>
            ) : (
              <button className="btn primary" disabled={busy || !form.productName || !!serialWarning}>
                <Icon name="check" /> {busy ? 'Saving…' : 'Create report'}
              </button>
            )}
          </div>
        </form>
      )}
    </>
  );
}

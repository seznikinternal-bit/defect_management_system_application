import { useEffect, useRef, useState } from 'react';
import { cameraErrorMessage, defaultFacing, openCameraStream } from '../utils/camera.js';
import { readSerial } from '../utils/serialOcr.js';
import { successFeedback } from '../utils/feedback.js';
import Icon from './Icon.jsx';

// The box the S/N line goes in (share of the picture's width / height). Only this part is read.
const BOX = { width: 0.86, height: 0.28 };
const MAX_TRIES = 6; // automatic reads before it stops and waits for "Scan again"

// The agent drags a finger (or the mouse) around the S/N line on the photo; onBox gets that
// box in the photo's own pixels.
function BoxPicker({ src, naturalWidth, onBox }) {
  const wrapRef = useRef(null);
  const startRef = useRef(null);
  const [box, setBox] = useState(null); // in screen pixels, relative to the photo

  const point = (e) => {
    const r = wrapRef.current.getBoundingClientRect();
    return { x: Math.min(Math.max(e.clientX - r.left, 0), r.width), y: Math.min(Math.max(e.clientY - r.top, 0), r.height) };
  };
  const down = (e) => {
    e.preventDefault();
    wrapRef.current.setPointerCapture?.(e.pointerId);
    startRef.current = point(e);
    setBox({ ...startRef.current, w: 0, h: 0 });
  };
  const move = (e) => {
    if (!startRef.current) return;
    const p = point(e), s = startRef.current;
    setBox({ x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) });
  };
  const up = () => {
    if (!startRef.current) return;
    startRef.current = null;
    if (!box || box.w < 20 || box.h < 8) { setBox(null); return; } // a tap, not a box
    const k = naturalWidth / wrapRef.current.getBoundingClientRect().width;
    onBox({ x: Math.round(box.x * k), y: Math.round(box.y * k), w: Math.round(box.w * k), h: Math.round(box.h * k) });
  };

  return (
    <div ref={wrapRef} className="box-picker" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <img src={src} alt="Product label" draggable={false} />
      {box && <div className="box-picker-rect" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
    </div>
  );
}

// Reads the serial number from a photo of the product label ("S/N: MG20-2609-03518").
// Live camera with a box, or a photo from the gallery. When the automatic read misses, the
// agent draws a box around the S/N line on the picture. The agent always confirms (and can
// correct) the result before onDetected(serial) is called.
export default function SerialScanner({ onDetected, onClose }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const fileRef = useRef(null);
  const [cameraError, setCameraError] = useState(null); // { title, text } when the camera can't be used
  const [reading, setReading] = useState(false);
  const [result, setResult] = useState(null); // { serial, text }
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [torch, setTorch] = useState({ available: false, on: false });
  const [zoom, setZoom] = useState(null); // { min, max, step, value } when the camera can zoom
  // The last picture read (photo or frozen camera frame), for "draw a box".
  const [picture, setPicture] = useState(null); // { source, url, width }
  const [drawing, setDrawing] = useState(false);
  const [ready, setReady] = useState(false); // the camera is showing a picture
  const [attempt, setAttempt] = useState(0); // automatic reads tried so far
  const [gaveUp, setGaveUp] = useState(false); // automatic reading stopped without a serial

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  const startCamera = async () => {
    if (!window.isSecureContext) {
      setCameraError({ title: 'Camera not available', text: 'The camera needs a secure (https) connection. Choose a photo instead, or type the serial number.' });
      return;
    }
    try {
      const stream = await openCameraStream({ facing: defaultFacing(), hd: true });
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      const caps = track.getCapabilities?.() || {};
      if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
        await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      }
      setTorch({ available: Boolean(caps.torch), on: false });
      // Camera zoom (most Android phones; not iPhone Safari): lets the S/N line fill the box.
      if (caps.zoom && caps.zoom.max > caps.zoom.min) {
        setZoom({ min: caps.zoom.min, max: Math.min(caps.zoom.max, caps.zoom.min * 8), step: caps.zoom.step || 0.1, value: track.getSettings?.().zoom || caps.zoom.min });
      }
      videoRef.current.srcObject = stream;
      await videoRef.current.play().catch(() => {});
      setReady(true);
    } catch (err) {
      const none = err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError';
      setCameraError({
        title: none ? 'No camera detected' : 'Camera not available',
        text: none
          ? 'Please connect a camera or make sure browser camera permissions are enabled on your device.'
          : `${cameraErrorMessage(err).replace(', or choose a video file instead', '')} You can choose a photo instead.`,
      });
    }
  };

  useEffect(() => {
    startCamera();
    return stopCamera;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Photo object URLs are freed when replaced or when the scanner closes.
  useEffect(() => () => { if (picture?.url?.startsWith('blob:')) URL.revokeObjectURL(picture.url); }, [picture]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch.on }] });
      setTorch({ available: true, on: !torch.on });
    } catch {
      setTorch({ available: false, on: false });
    }
  };

  const changeZoom = (e) => {
    const value = Number(e.target.value);
    setZoom((z) => ({ ...z, value }));
    streamRef.current?.getVideoTracks()[0]?.applyConstraints({ advanced: [{ zoom: value }] }).catch(() => setZoom(null));
  };

  const read = async (source, rect, mode) => {
    setReading(true);
    setError('');
    try {
      const res = await readSerial(source, rect, mode);
      setResult(res);
      setValue(res.serial);
      if (res.serial) successFeedback(); // also for a chosen photo or a drawn box
      setDrawing(!res.serial && mode !== 'box'); // missed: let the agent point at the serial
    } catch (err) {
      setError(`Couldn't read the photo: ${err.message || err}`);
    } finally {
      setReading(false);
    }
  };

  // Automatic scan: shortly after the camera opens (and then every few seconds) the box in the
  // middle of the live picture is read. It stops once a serial is found, after MAX_TRIES misses,
  // or on an error, so the OCR service isn't hit endlessly.
  useEffect(() => {
    if (!ready || result || drawing || gaveUp || cameraError) return undefined;
    const timer = setTimeout(async () => {
      const video = videoRef.current;
      if (!video?.videoWidth) { setAttempt((a) => a + 1); return; }
      const frame = document.createElement('canvas');
      frame.width = video.videoWidth;
      frame.height = video.videoHeight;
      frame.getContext('2d').drawImage(video, 0, 0);
      const sw = Math.round(frame.width * BOX.width);
      const sh = Math.round(frame.height * BOX.height);
      setReading(true);
      try {
        const res = await readSerial(frame, { x: Math.round((frame.width - sw) / 2), y: Math.round((frame.height - sh) / 2), w: sw, h: sh }, 'scan');
        if (res.serial) {
          setPicture({ source: frame, url: frame.toDataURL('image/jpeg', 0.9), width: frame.width });
          setResult(res);
          setValue(res.serial);
          successFeedback();
        } else if (attempt + 1 >= MAX_TRIES) {
          setGaveUp(true);
        } else {
          setAttempt((a) => a + 1);
        }
      } catch (err) {
        setError(`Couldn't read the label: ${err.message || err}`);
        setGaveUp(true);
      } finally {
        setReading(false);
      }
    }, attempt === 0 ? 2500 : 3000);
    return () => clearTimeout(timer);
  }, [ready, result, drawing, gaveUp, cameraError, attempt]);

  const scanAgain = () => { setError(''); setAttempt(0); setGaveUp(false); };

  // Photo from the gallery (or the phone's own camera app): the whole picture.
  const onFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      setPicture({ source: img, url, width: img.naturalWidth });
      read(img, null, 'photo');
    };
    img.onerror = () => { URL.revokeObjectURL(url); setError('That file is not a photo the browser can open.'); };
    img.src = url;
  };

  const showingResult = Boolean(result) && !drawing && !reading;
  const onBox = (rect) => read(picture.source, rect, 'box');
  const retry = () => { setResult(null); setValue(''); setError(''); setDrawing(false); setAttempt(0); setGaveUp(false); };
  const use = () => {
    const serial = value.trim().toUpperCase();
    if (!serial) return;
    stopCamera();
    onDetected(serial);
  };

  return (
    <div className="scanner serial-scanner">
      {/* Kept mounted (only hidden) while a result shows, so "Try again" keeps the live camera. */}
      <div hidden={!!result || drawing}>
        {cameraError ? (
          <div className="camera-off">
            <Icon name="camera-off" size={26} />
            <div>
              <strong>{cameraError.title}</strong>
              <p>{cameraError.text}</p>
            </div>
          </div>
        ) : (
          <div className="live-wrap">
            <video ref={videoRef} muted playsInline />
            <div className="scan-box" style={{ width: `${BOX.width * 100}%`, height: `${BOX.height * 100}%` }} aria-hidden="true" />
            {torch.available && (
              <div className="cam-buttons">
                <button type="button" className={`btn ghost small ${torch.on ? 'torch-on' : ''}`} onClick={toggleTorch} aria-pressed={torch.on}>
                  🔦 {torch.on ? 'Flash on' : 'Flash'}
                </button>
              </div>
            )}
          </div>
        )}
        {!cameraError && zoom && (
          <label className="zoom-row">🔍 Zoom
            <input type="range" min={zoom.min} max={zoom.max} step={zoom.step} value={zoom.value} onChange={changeZoom} />
            <span className="small">{Number(zoom.value).toFixed(1)}×</span>
          </label>
        )}
        {!cameraError && (
          <p className="muted small">
            {reading ? 'Reading the label…'
              : gaveUp ? "Couldn't read it automatically. Move closer or add light, then scan again, or choose a photo."
                : ready ? <>Fit the <strong>S/N</strong> line inside the box{zoom ? ' (use Zoom to make it bigger)' : ''} and hold steady. It reads automatically.</>
                  : 'Starting the camera…'}
          </p>
        )}
        <div className={cameraError ? 'camera-off-actions' : 'actions'}>
          {!cameraError && gaveUp && <button type="button" className="btn primary" onClick={scanAgain}><Icon name="refresh" /> Scan again</button>}
          <button type="button" className="btn ghost" onClick={() => fileRef.current?.click()} disabled={reading}>
            {cameraError ? <><Icon name="image" /> Choose photo from gallery</> : 'Choose photo'}
          </button>
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={onFile} />
        </div>
      </div>

      {drawing && picture && (
        <div>
          <div className="alert info">
            {result && !result.serial ? "Couldn't find the serial automatically. " : ''}
            <strong>Drag your finger around the S/N line</strong> on the photo (for example “S/N: MG20-2609-03518”).
          </div>
          <BoxPicker src={picture.url} naturalWidth={picture.width} onBox={onBox} />
        </div>
      )}

      {reading && <p className="muted small">Reading the label… this takes a few seconds.</p>}

      {showingResult && (
        <div>
          {result.serial ? (
            <div className="alert success alert-icon">
              <Icon name="scan" />
              <span>Found serial number via OCR. Check it against the physical label before using it.</span>
            </div>
          ) : (
            <div className="alert warn alert-icon">
              <Icon name="info" />
              <span>Couldn't find the serial number. Draw a box around it, or type it below.</span>
            </div>
          )}
          <label>Serial number (check it)
            <span className={`input-icon ${value.trim() ? 'ok' : ''}`}>
              <input value={value} onChange={(e) => setValue(e.target.value.toUpperCase())} placeholder="e.g. MG20-2609-03518" autoFocus />
              {value.trim() && <span className="input-check"><Icon name="check-circle" size={18} /></span>}
            </span>
          </label>
          <div className="panel-actions">
            <button type="button" className="btn primary" onClick={use} disabled={!value.trim()}>
              <Icon name="check" /> Use this serial number
            </button>
            {picture && <button type="button" className="btn ghost" onClick={() => setDrawing(true)}><Icon name="pencil" /> Wrong? Draw a box</button>}
            <button type="button" className="btn ghost" onClick={retry}><Icon name="refresh" /> Try again</button>
            <button type="button" className="btn-link" onClick={() => { stopCamera(); onClose(); }}>Close</button>
          </div>
        </div>
      )}

      {error && <div className="alert error">{error}</div>}
      {/* With a result showing, Close sits in the result's own button row. */}
      {!showingResult && (
        <div className={cameraError && !drawing ? 'camera-off-close' : 'actions'}>
          {drawing && <button type="button" className="btn ghost" onClick={retry}>Back</button>}
          <button type="button" className="btn ghost" onClick={() => { stopCamera(); onClose(); }}>Close</button>
        </div>
      )}
    </div>
  );
}

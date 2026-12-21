import { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import { cameraErrorMessage, countCameras, defaultFacing, deviceIdOf, facingOf, openCameraStream } from '../utils/camera.js';
import { awbFromScan } from '../utils/scan.js';

const SCAN_DELAY_MS = 120; // pause between read attempts (about 8 tries a second)
const SLOW_HINT_MS = 5000; // show tips when nothing was read for this long

// The scan box: the middle of the picture (as a share of its width / height). Only this part
// is read, so other codes around it are ignored and each attempt is faster. The box drawn on
// screen uses the same shares.
const BOX = { width: 0.8, height: 0.5 };
const MAX_CROP_WIDTH = 1280; // big frames are scaled down before reading (enough detail, much faster)

// Only the codes we use: courier AWB barcodes (Code 128 / Code 39 / EAN) and our own label QR.
// Searching for fewer types is faster and gives fewer misreads; TRY_HARDER looks more carefully
// at each frame (e.g. small, tilted or slightly blurry barcodes).
const SCAN_HINTS = new Map([
  [DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.CODE_128,
    BarcodeFormat.CODE_39,
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.QR_CODE,
  ]],
  [DecodeHintType.TRY_HARDER, true],
]);

// A usable scan: an AWB (6–25 letters/digits) or our label QR link (which holds the AWB).
// Anything else (a product QR, a phone number barcode…) is skipped and scanning goes on.
const isAwbCode = (text) => /^[A-Za-z0-9]{6,25}$/.test(awbFromScan(text));

// Short beep + vibration when a code is read. Both are best effort (not every device allows them).
function successFeedback() {
  try { navigator.vibrate?.(80); } catch { /* not supported */ }
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 1200;
    gain.gain.value = 0.15;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
    osc.onended = () => ctx.close();
  } catch { /* no sound */ }
}

// Reads a barcode/QR code from the device camera and calls onDetected(text) once.
// Phones start on the back camera, laptops on the front camera; "Switch camera" flips it.
// The camera only works on https:// or http://localhost.
export default function CameraScanner({ onDetected, onClose }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const slowTimerRef = useRef(null);
  const canvasRef = useRef(null);
  const readerRef = useRef(null);
  const doneRef = useRef(false);
  const skippedRef = useRef('');
  const [facing, setFacing] = useState(defaultFacing);
  const [cameraCount, setCameraCount] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [torch, setTorch] = useState({ available: false, on: false });
  const [slow, setSlow] = useState(false);
  const [skipped, setSkipped] = useState('');

  const stopAll = () => {
    clearTimeout(timerRef.current);
    clearTimeout(slowTimerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  // One read attempt: copy the scan box out of the current frame and look for a code in it.
  const scanFrame = () => {
    if (doneRef.current) return;
    const video = videoRef.current;
    if (video && video.readyState >= 2 && video.videoWidth) {
      const sw = Math.round(video.videoWidth * BOX.width);
      const sh = Math.round(video.videoHeight * BOX.height);
      const sx = Math.round((video.videoWidth - sw) / 2);
      const sy = Math.round((video.videoHeight - sh) / 2);
      const scale = Math.min(1, MAX_CROP_WIDTH / sw);
      const canvas = (canvasRef.current ||= document.createElement('canvas'));
      canvas.width = Math.round(sw * scale);
      canvas.height = Math.round(sh * scale);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      try {
        const text = readerRef.current.decodeFromCanvas(canvas).getText();
        if (isAwbCode(text)) {
          doneRef.current = true;
          stopAll();
          successFeedback();
          onDetected(text);
          return;
        }
        if (skippedRef.current !== text) {
          skippedRef.current = text;
          setSkipped(text.length > 40 ? `${text.slice(0, 40)}…` : text);
        }
      } catch {
        // No code in this frame: normal, try the next one.
      }
    }
    timerRef.current = setTimeout(scanFrame, SCAN_DELAY_MS);
  };

  // Sharper picture for barcodes: continuous autofocus where the camera supports it.
  const tuneCamera = async (track) => {
    const caps = track.getCapabilities?.() || {};
    if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
      await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    }
    setTorch({ available: Boolean(caps.torch), on: false });
  };

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const on = !torch.on;
    try {
      await track.applyConstraints({ advanced: [{ torch: on }] });
      setTorch({ available: true, on });
    } catch {
      setTorch({ available: false, on: false }); // the camera refused: hide the button
    }
  };

  const startScan = async (requested, exact = false) => {
    if (!window.isSecureContext) {
      setError('Camera needs a secure (https) connection. Type the AWB or use a USB scanner instead.');
      setBusy(false);
      return;
    }
    const oldId = deviceIdOf(streamRef.current);
    stopAll();
    setBusy(true);
    setError('');
    setSlow(false);
    setSkipped('');
    skippedRef.current = '';
    try {
      const stream = await openCameraStream({ facing: requested, exact, currentDeviceId: oldId, hd: true });
      streamRef.current = stream;
      setFacing(facingOf(stream, requested));
      const video = videoRef.current;
      video.srcObject = stream;
      await video.play().catch(() => {});
      await tuneCamera(stream.getVideoTracks()[0]);
      readerRef.current ||= new BrowserMultiFormatReader(SCAN_HINTS);
      scanFrame();
      slowTimerRef.current = setTimeout(() => setSlow(true), SLOW_HINT_MS);
      setCameraCount(await countCameras());
    } catch (err) {
      if (exact) return startScan(facing); // switching failed: go back to the camera we had
      setError(cameraErrorMessage(err).replace('choose a video file', 'type the AWB'));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    startScan(facing);
    return stopAll;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const switchCamera = () => startScan(facing === 'user' ? 'environment' : 'user', true);

  return (
    <div className="scanner">
      {error ? (
        <div className="alert error">{error}</div>
      ) : (
        <div className="live-wrap">
          <video ref={videoRef} muted playsInline className={facing === 'user' ? 'mirror' : ''} />
          <div className="scan-box" style={{ width: `${BOX.width * 100}%`, height: `${BOX.height * 100}%` }} aria-hidden="true">
            <span className="scan-line" />
          </div>
          <span className="cam-label">{facing === 'user' ? 'Front camera' : 'Back camera'}</span>
          <div className="cam-buttons">
            {torch.available && (
              <button type="button" className={`btn ghost small ${torch.on ? 'torch-on' : ''}`} onClick={toggleTorch} aria-pressed={torch.on}>
                🔦 {torch.on ? 'Flash on' : 'Flash'}
              </button>
            )}
            {cameraCount > 1 && (
              <button type="button" className="btn ghost small" onClick={switchCamera} disabled={busy}>
                {busy ? 'Switching…' : '⟲ Switch camera'}
              </button>
            )}
          </div>
        </div>
      )}
      {!error && <p className="muted small">Hold the AWB barcode or label QR inside the box.</p>}
      {!error && skipped && (
        <p className="small scan-skipped">Skipped a code that isn't an AWB ({skipped}). Keep the AWB barcode inside the box.</p>
      )}
      {!error && slow && (
        <div className="alert warn small">
          Not reading yet? Move the phone 10–20 cm from the label, hold it steady, keep the barcode straight
          {torch.available ? ' and turn on the flash' : ' and use good light'}. You can also type the AWB.
        </div>
      )}
      <button type="button" className="btn ghost" onClick={() => { stopAll(); onClose(); }}>Close camera</button>
    </div>
  );
}

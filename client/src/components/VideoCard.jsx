import { useEffect, useRef, useState } from 'react';
import { getToken } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { formatDateTime } from '../utils/format.js';
import { cameraErrorMessage, countCameras, defaultFacing, deviceIdOf, facingOf, openCameraStream } from '../utils/camera.js';

const MAX_SECONDS = 90;
const MIME_CHOICES = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];

function pickMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  return MIME_CHOICES.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

// Opens the camera with sound; if there is no microphone, falls back to video only.
async function openWithAudio(opts) {
  try {
    return { stream: await openCameraStream({ ...opts, audio: true }), withAudio: true };
  } catch (err) {
    if (!['NotFoundError', 'NotReadableError', 'OverconstrainedError'].includes(err.name)) throw err;
    return { stream: await openCameraStream({ ...opts, audio: false }), withAudio: false };
  }
}

function videoDuration(blob) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.onloadedmetadata = () => { URL.revokeObjectURL(v.src); resolve(v.duration); };
    v.onerror = () => resolve(NaN);
    v.src = URL.createObjectURL(blob);
  });
}

// Uploads with progress (fetch has no upload progress).
function uploadVideo(base, blob, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${base}/video`);
    xhr.setRequestHeader('Authorization', `Bearer ${getToken()}`);
    xhr.setRequestHeader('Content-Type', (blob.type || 'video/webm').split(';')[0]);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let body = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else reject(new Error(body.error || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Network error while uploading'));
    xhr.send(blob);
  });
}

// On Vercel: requests over 4.5 MB are rejected, so the video goes straight from the
// browser to Vercel Blob, then the server takes it from there to WorkDrive.
async function uploadViaBlob(base, blobPath, blob, access, onProgress) {
  const { upload } = await import('@vercel/blob/client');
  const type = (blob.type || 'video/webm').split(';')[0];
  const ext = type.includes('mp4') ? 'mp4' : type.includes('quicktime') ? 'mov' : 'webm';
  const auth = { Authorization: `Bearer ${getToken()}` };
  const file = new File([blob], `video.${ext}`, { type });

  const uploaded = await upload(`${blobPath}/video.${ext}`, file, {
    access,
    handleUploadUrl: `${base}/video/blob-token`,
    headers: auth,
    multipart: file.size > 8 * 1024 * 1024,
    onUploadProgress: ({ percentage }) => onProgress(Math.round(percentage)),
  });
  onProgress(100);

  const res = await fetch(`${base}/video/from-blob`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: uploaded.url, contentType: type }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Saving the video failed (${res.status})`);
  return body;
}

// Step 8: open camera (switchable), record up to 90 s, preview / retake, upload to Zoho WorkDrive.
// By default it handles the agent's video on a report; the warehouse passes its own
// upload address (apiBase), Blob folder, current video and title.
export default function VideoCard({
  report,
  onUploaded,
  apiBase = `/api/reports/${encodeURIComponent(report.ReportID)}`,
  blobFolder = 'videos',
  videoURL = report.VideoURL,
  videoUploadedAt = report.VideoUploadedAt,
  title = `Video (up to ${MAX_SECONDS} seconds)`,
  embedded = false, // true: shown inside another card (no card of its own, smaller heading)
  // Deferred mode (the agent's report page): no Upload button here. The page's Submit button
  // uploads the waiting video by calling uploadRef.current(), and onPendingChange(true|false)
  // tells the page whether a recorded/chosen video is waiting to be uploaded.
  uploadRef,
  onPendingChange,
}) {
  const deferred = Boolean(uploadRef);
  const { appConfig } = useAuth();
  // idle | ready (camera open, not recording) | recording | preview | uploading | processing
  const [mode, setMode] = useState('idle');
  const [facing, setFacing] = useState(defaultFacing);
  const [cameraCount, setCameraCount] = useState(0);
  const [switching, setSwitching] = useState(false);
  const [streamTick, setStreamTick] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [previewUrl, setPreviewUrl] = useState('');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const liveRef = useRef(null);
  const streamRef = useRef(null);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const blobRef = useRef(null);
  const timerRef = useRef(null);

  const stopStream = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  // Show the camera in the live view whenever it is open or the camera changes.
  useEffect(() => {
    if ((mode === 'ready' || mode === 'recording') && liveRef.current && streamRef.current) {
      liveRef.current.srcObject = streamRef.current;
    }
  }, [mode, streamTick]);

  useEffect(() => () => {
    clearInterval(timerRef.current);
    stopStream();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const applyStream = ({ stream, withAudio }, requestedFacing) => {
    streamRef.current = stream;
    setFacing(facingOf(stream, requestedFacing));
    setStreamTick((t) => t + 1);
    setMessage(withAudio ? '' : 'No microphone found: the video will be recorded without sound.');
  };

  // Step 1: open the camera in preview (phones: back camera, laptops: front camera).
  const openCamera = async () => {
    setError('');
    setMessage('');
    if (pickMime() === null) return setError('This browser cannot record video. Use "Choose video file" instead.');
    if (!window.isSecureContext) return setError('The camera needs a secure (https) connection.');
    try {
      applyStream(await openWithAudio({ facing }), facing);
      setCameraCount(await countCameras());
      setMode('ready');
    } catch (err) {
      stopStream();
      setError(cameraErrorMessage(err));
      setMode('idle');
    }
  };

  // Front <-> back. Phones can only open one camera at a time, so close the old one first.
  const switchCamera = async () => {
    const next = facing === 'user' ? 'environment' : 'user';
    const oldId = deviceIdOf(streamRef.current);
    setSwitching(true);
    setError('');
    stopStream();
    try {
      applyStream(await openWithAudio({ facing: next, exact: true, currentDeviceId: oldId }), next);
    } catch {
      try {
        applyStream(await openWithAudio({ facing }), facing);
        setError('Could not switch camera; staying on the current one.');
      } catch (err) {
        setError(cameraErrorMessage(err));
        setMode('idle');
      }
    } finally {
      setSwitching(false);
    }
  };

  const cancelCamera = () => {
    stopStream();
    setMode('idle');
  };

  // Step 2: record from the open camera.
  const startRecording = () => {
    const stream = streamRef.current;
    if (!stream) return;
    const mime = pickMime();
    chunksRef.current = [];
    const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 2_500_000 });
    rec.ondataavailable = (e) => e.data.size && chunksRef.current.push(e.data);
    rec.onstop = () => {
      const blob = new Blob(chunksRef.current, { type: rec.mimeType || mime || 'video/webm' });
      blobRef.current = blob;
      setPreviewUrl((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(blob); });
      stopStream();
      setMode('preview');
    };
    recorderRef.current = rec;
    rec.start(1000);

    setSeconds(0);
    setMode('recording');
    const startedAt = Date.now();
    timerRef.current = setInterval(() => {
      const s = Math.floor((Date.now() - startedAt) / 1000);
      setSeconds(s);
      if (s >= MAX_SECONDS) stopRecording();
    }, 250);
  };

  const stopRecording = () => {
    clearInterval(timerRef.current);
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  };

  // Alternative to the live camera: pick a video file (on phones this can open the camera app).
  const chooseFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setMessage('');
    if (!file.type.startsWith('video/')) return setError('Please choose a video file.');
    const duration = await videoDuration(file);
    if (duration > MAX_SECONDS + 0.5) {
      return setError(`This video is ${Math.round(duration)} seconds long. The limit is ${MAX_SECONDS} seconds.`);
    }
    stopStream();
    blobRef.current = file;
    setPreviewUrl((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(file); });
    setMode('preview');
  };

  const retake = () => {
    blobRef.current = null;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl('');
    openCamera();
  };

  // Uploads the waiting video. Returns the saved result; throws when it fails (the video stays
  // in the preview so it can be tried again).
  const runUpload = async () => {
    if (!blobRef.current) return null;
    setError('');
    setProgress(0);
    setMode('uploading');
    try {
      const onProgress = (p) => {
        setProgress(p);
        if (p >= 100) setMode('processing');
      };
      const updated = appConfig?.videoUpload === 'blob'
        ? await uploadViaBlob(apiBase, `${blobFolder}/${report.ReportID}`, blobRef.current, appConfig.blobAccess, onProgress)
        : await uploadVideo(apiBase, blobRef.current, onProgress);
      setMessage('Video uploaded to Zoho WorkDrive.');
      setMode('idle');
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl('');
      blobRef.current = null;
      onUploaded(updated);
      return updated;
    } catch (err) {
      setError(err.message);
      setMode('preview');
      throw err;
    }
  };
  const upload = () => runUpload().catch(() => {}); // the Upload button shows the error itself
  if (uploadRef) uploadRef.current = runUpload;

  // A recorded/chosen video that isn't uploaded yet.
  const pending = Boolean(previewUrl) && ['preview', 'uploading', 'processing'].includes(mode);
  useEffect(() => { onPendingChange?.(pending); }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps

  const remaining = MAX_SECONDS - seconds;
  const live = mode === 'ready' || mode === 'recording';
  const sideLabel = facing === 'user' ? 'Front camera' : 'Back camera';

  const Heading = embedded ? 'h3' : 'h2';
  return (
    <section className={embedded ? 'video-embedded' : 'card'}>
      <Heading>{title}</Heading>

      {videoURL && mode === 'idle' && (
        <div className="alert success">
          Video saved {formatDateTime(videoUploadedAt)} ·{' '}
          <a href={videoURL} target="_blank" rel="noreferrer">Open in WorkDrive</a>
        </div>
      )}

      {live && (
        <div className="recorder">
          <div className="live-wrap">
            {/* Front camera is mirrored on screen only (like a selfie); the recording is not mirrored. */}
            <video ref={liveRef} autoPlay muted playsInline className={facing === 'user' ? 'mirror' : ''} />
            <span className="cam-label">{sideLabel}</span>
            {cameraCount > 1 && mode === 'ready' && (
              <button className="btn ghost small switch-btn" onClick={switchCamera} disabled={switching} title="Switch camera">
                {switching ? 'Switching…' : '⟲ Switch camera'}
              </button>
            )}
          </div>
          {mode === 'recording' && (
            <div className="rec-bar">
              <span className="rec-dot" /> Recording {seconds}s · {remaining}s left
              <button className="btn primary small" onClick={stopRecording}>Stop</button>
            </div>
          )}
        </div>
      )}

      {(mode === 'preview' || mode === 'uploading' || mode === 'processing') && previewUrl && (
        <div className="recorder">
          <video src={previewUrl} controls playsInline />
        </div>
      )}

      {deferred && mode === 'preview' && !error && (
        <p className="small muted">Video ready. It will be uploaded when you press <strong>Submit report</strong>.</p>
      )}
      {mode === 'uploading' && <p className="small">Uploading… {progress}%</p>}
      {mode === 'processing' && <p className="small">Converting to MP4 and saving to WorkDrive… this can take up to a minute.</p>}
      {message && <div className={`alert ${mode === 'idle' ? 'success' : 'warn'}`}>{message}</div>}
      {error && <div className="alert error">{error}</div>}

      <div className="actions">
        {(mode === 'idle' || mode === 'preview') && (
          <label className="btn ghost file-btn">
            Choose video file
            <input type="file" accept="video/*" onChange={chooseFile} hidden />
          </label>
        )}
        {mode === 'idle' && (
          <button className="btn primary" onClick={openCamera}>{videoURL ? 'Record new video' : 'Create video'}</button>
        )}
        {mode === 'ready' && (
          <>
            <button className="btn ghost" onClick={cancelCamera}>Cancel</button>
            <button className="btn primary" onClick={startRecording} disabled={switching}>● Start recording</button>
          </>
        )}
        {mode === 'preview' && (
          <>
            <button className="btn ghost" onClick={retake}>Record again</button>
            {!deferred && <button className="btn primary" onClick={upload}>Upload to WorkDrive</button>}
          </>
        )}
      </div>
    </section>
  );
}

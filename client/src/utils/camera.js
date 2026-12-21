// Shared camera helpers for the AWB scanner and the video recorder.
// Phones/tablets start on the back camera; laptops/PCs start on the front (built-in) camera.

export function isMobileDevice() {
  if (navigator.userAgentData?.mobile) return true;
  // iPadOS reports itself as a Mac, so also check for touch.
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export const defaultFacing = () => (isMobileDevice() ? 'environment' : 'user');

export async function countCameras() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'videoinput').length;
  } catch {
    return 0;
  }
}

// Builds the video constraints for a camera.
// - facing: 'environment' (back) or 'user' (front)
// - exact: insist on that side (used when switching, so the browser doesn't hand back the same camera)
// - deviceId: a specific camera (used on PCs with several webcams that report no side)
// hd: ask for Full HD (the barcode scanner needs the extra detail; video recording doesn't).
export function videoConstraints({ facing, exact = false, deviceId, hd = false } = {}) {
  const base = hd ? { width: { ideal: 1920 }, height: { ideal: 1080 } } : { width: { ideal: 1280 }, height: { ideal: 720 } };
  if (deviceId) return { ...base, deviceId: { exact: deviceId } };
  return { ...base, facingMode: exact ? { exact: facing } : { ideal: facing } };
}

// Opens the camera on the requested side. If that side doesn't exist (e.g. a laptop asked
// for a back camera), moves to the next camera in the device list instead.
export async function openCameraStream({ facing, exact = false, audio = false, currentDeviceId, hd = false } = {}) {
  try {
    return await navigator.mediaDevices.getUserMedia({ video: videoConstraints({ facing, exact, hd }), audio });
  } catch (err) {
    if (!exact || !['OverconstrainedError', 'NotFoundError'].includes(err.name)) throw err;
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    if (cams.length < 2) throw err;
    const idx = cams.findIndex((c) => c.deviceId === currentDeviceId);
    const next = cams[(idx + 1) % cams.length];
    return navigator.mediaDevices.getUserMedia({ video: videoConstraints({ deviceId: next.deviceId, hd }), audio });
  }
}

export const deviceIdOf = (stream) => stream?.getVideoTracks()[0]?.getSettings().deviceId;

// Which side the open camera is actually on (falls back to what we asked for).
export const facingOf = (stream, requested) => stream?.getVideoTracks()[0]?.getSettings().facingMode || requested;

export function cameraErrorMessage(err) {
  switch (err?.name) {
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera was found on this device. Connect a webcam, use a phone or tablet, or choose a video file instead.';
    case 'NotAllowedError':
      return 'Camera permission is blocked. Click the camera icon in the browser address bar, allow the camera, and try again.';
    case 'NotReadableError':
      return 'The camera is being used by another app (for example Teams or Zoom). Close it and try again.';
    default:
      return `Could not open the camera: ${err?.message || err}`;
  }
}

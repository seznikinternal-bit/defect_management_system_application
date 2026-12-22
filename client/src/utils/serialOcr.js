// Reads a product serial number from a photo of the product label with OCR.space (online,
// through our server: see server/src/routes/ocr.js; the key stays on the server).
//
// Our labels print it as "S/N: MG20-2609-03518": 2 letters + 2 digits, 4 digits, 5 digits.

// Copies (part of) a photo or camera frame onto a canvas of the given width.
function toCanvas(source, rect, width) {
  const scale = width / rect.w;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(rect.w * scale);
  canvas.height = Math.round(rect.h * scale);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const sizeOf = (s) => ({ w: s.videoWidth || s.naturalWidth || s.width, h: s.videoHeight || s.naturalHeight || s.height });
// Letters and digits that OCR mixes up, fixed by position in the known serial shape.
const TO_DIGIT = { O: '0', Q: '0', D: '0', I: '1', L: '1', T: '1', Z: '2', S: '5', B: '8', G: '6' };
const TO_LETTER = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 8: 'B', 6: 'G' };

// "MG2O 26O9 O3518" -> "MG20-2609-03518" when it fits the shape (2 letters, then 11 digits).
function fitShape(raw) {
  const chars = raw.replace(/[^A-Z0-9]/g, '');
  if (chars.length !== 13) return '';
  const fixed = [...chars].map((c, i) => (i < 2 ? TO_LETTER[c] || c : TO_DIGIT[c] || c)).join('');
  if (!/^[A-Z]{2}\d{11}$/.test(fixed)) return '';
  return `${fixed.slice(0, 4)}-${fixed.slice(4, 8)}-${fixed.slice(8)}`;
}

// Finds the serial number in the text read from a label. Returns '' when there is none.
// 1. The text after "S/N" (OCR often reads it as SIN, S1N, SN, S/N.).
// 2. Otherwise anything shaped like a serial (e.g. MG20-2609-03518) anywhere in the text.
// 3. Last, a plain value after a clear "S/N:" / "SN:" (labels with another serial format).
// OCR often reads the dashes as dots or spaces, so those count as separators too.
export function extractSerial(text) {
  // OCR reads S as $ or § and 0 as Ø now and then.
  const upper = String(text || '').toUpperCase().replace(/[$§]/g, 'S').replace(/Ø/g, '0');
  const lines = upper.split(/\n/);
  const SN = /\bS\s*[/|\\I1L]?\s*N\s*([:;.,-]?)\s*([A-Z0-9][A-Z0-9 .\-]{5,30})/;

  for (const line of lines) {
    const m = line.match(SN);
    if (!m) continue;
    const value = m[2].trim();
    const shaped = fitShape(value.split(/\s{2,}/)[0]) || fitShape(value.slice(0, 18)) || fitShape(value);
    if (shaped) return shaped;
  }
  const loose = upper.match(/[A-Z0-9]{4}[ .\-]?[A-Z0-9]{4}[ .\-]?[A-Z0-9]{5}/g) || [];
  for (const candidate of loose) {
    const shaped = fitShape(candidate);
    if (shaped) return shaped;
  }
  for (const line of lines) {
    const m = line.match(SN);
    if (!m || !m[1] && !/S\s*\/\s*N/.test(line)) continue; // needs "S/N" or "SN:" to trust it
    const plain = m[2].trim().split(/\s+/)[0].replace(/[^A-Z0-9-]/g, '');
    if (plain.length >= 6) return plain;
  }
  return '';
}

// Reads the serial from a photo / frozen camera frame (img or canvas). Returns { serial, text }.
// rect = null: the whole photo; rect = an area (the camera's scan box, or a box the agent drew).
// The picture goes as a JPEG of at most 2000 px and under ~900 KB (OCR.space's free plan
// takes files up to 1 MB). Throws with a readable message when OCR.space can't be used.
export async function readSerial(source, rect = null) {
  const full = sizeOf(source);
  const area = rect || { x: 0, y: 0, w: full.w, h: full.h };
  const longest = Math.max(area.w, area.h);
  // Big photos are shrunk to 2000 px; a small box is enlarged a little (small text reads better).
  const width = longest > 2000 ? area.w * (2000 / longest) : Math.max(area.w, Math.min(area.w * 2, 1200));
  const canvas = toCanvas(source, area, width);
  let jpeg = '';
  for (const quality of [0.9, 0.8, 0.7, 0.6, 0.5]) {
    jpeg = canvas.toDataURL('image/jpeg', quality).split(',')[1];
    if (jpeg.length < 1_200_000) break;
  }
  const { api } = await import('../api/client.js');
  try {
    const { text } = await api.ocrText(jpeg);
    return { serial: extractSerial(text), text: text || '' };
  } catch (err) {
    if (err.status === 503) throw new Error('Serial scanning is not set up on the server yet (OCR.space key missing). Type the serial number for now.');
    throw new Error(`${err.message}. Try again, or type the serial number.`);
  }
}
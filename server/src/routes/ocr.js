import express, { Router } from 'express';
import { z } from 'zod';
import axios from 'axios';
import { asyncHandler, HttpError } from '../middleware/errors.js';
import { requireRole } from '../middleware/auth.js';

// POST /api/ocr/text { image: <base64 JPEG, no data: prefix> } -> { text, engine }
// Reads the text on a photo of a product label with OCR.space (free key by email, no card),
// engine 2. The key stays on the server (OCR_SPACE_API_KEY). The browser picks the serial
// number out of the text. 503 = no key: the browser then uses its own reader (Tesseract).

const router = Router();
const MAX_BASE64 = 4 * 1024 * 1024;

// Photos are bigger than normal requests, so this route has its own body limit.
router.use(express.json({ limit: '5mb' }));

// OCR.space free plan: files up to 1 MB (the app sends a smaller JPEG); engine 2 reads
// numbers and mixed letters/digits best.
async function readWithOcrSpace(key, image) {
  const form = new URLSearchParams({
    base64Image: `data:image/jpeg;base64,${image}`,
    language: 'eng',
    OCREngine: '2',
    scale: 'true',
    detectOrientation: 'true',
  });
  const { data } = await axios.post('https://api.ocr.space/parse/image', form.toString(), {
    headers: { apikey: key, 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 30_000,
  });
  if (data?.IsErroredOnProcessing) {
    throw new Error([].concat(data.ErrorMessage || data.ErrorDetails || 'unknown error').join(' '));
  }
  return (data?.ParsedResults || []).map((r) => r.ParsedText || '').join('\n');
}

router.post('/text', requireRole('agent', 'admin'), asyncHandler(async (req, res) => {
  const key = (process.env.OCR_SPACE_API_KEY || '').trim();
  if (!key) throw new HttpError(503, 'Online OCR is not set up (OCR_SPACE_API_KEY)');
  const { image } = z.object({ image: z.string().min(100).max(MAX_BASE64) }).parse(req.body);
  try {
    res.json({ text: await readWithOcrSpace(key, image), engine: 'ocr.space' });
  } catch (err) {
    // Never log the key: only the service's own error message.
    const reason = err.response?.data?.ErrorMessage || err.message;
    console.error('OCR.space failed:', reason);
    throw new HttpError(502, `The online reader could not read the photo: ${reason}`);
  }
}));

export default router;

import express, { Router } from 'express';
import { z } from 'zod';
import { handleUpload } from '@vercel/blob/client';
import { get as getBlob, del as deleteBlob } from '@vercel/blob';
import { store } from '../services/store/index.js';
import { asyncHandler, HttpError } from '../middleware/errors.js';
import { toMp4, videoFileName } from '../services/video.js';
import { uploadFile, createExternalLink } from '../services/zoho/workdrive.js';
import { saveVideoLink } from '../services/zoho/crm.js';
import { config } from '../config/env.js';
import { nowStamp } from '../utils/dates.js';
import { isReportAgent } from '../config/constants.js';

const BLOB_ACCESS = process.env.BLOB_ACCESS || 'private';

// Step 8 — two ways to get a video to the server:
//  1. Direct  (local PC): browser POSTs the raw video to /:id/video.
//  2. Blob    (Vercel):   Vercel rejects requests over 4.5 MB, so the browser uploads the
//     video to Vercel Blob first (/:id/video/blob-token gives it permission), then calls
//     /:id/video/from-blob; the server downloads it, converts it, sends it to WorkDrive
//     and deletes the temporary Blob copy.
//
// The same routes serve the agent's video (on a report) and the warehouse check video.
// options:
//   load(req)            -> { report, current: { url, fileId } } (throws 403/404 when not allowed)
//   blobFolder           -> Blob path folder, e.g. 'videos' -> videos/<ReportID>/...
//   fileSuffix           -> added to the WorkDrive file name
//   workdriveFolder()    -> WorkDrive folder id for the upload (default: ZOHO_WORKDRIVE_FOLDER_ID)
//   persist(report, vid) -> saves { url, fileId, uploadedAt }; its result is sent back
//   crmField             -> 'agent' | 'warehouse': which CRM link field gets this video's link
export function createVideoRoutes({ load, blobFolder, fileSuffix = '', workdriveFolder = () => undefined, persist, crmField }) {
  const router = Router();

  async function saveVideo(report, current, buffer, contentType) {
    const mp4 = await toMp4(buffer, contentType);
    const filename = videoFileName(report, fileSuffix);
    const fileId = await uploadFile({ buffer: mp4, filename, contentType: 'video/mp4', parentId: workdriveFolder() || undefined });
    if (!fileId) throw new Error('WorkDrive upload returned no file id');

    // A retake with the same name overwrites the file (same id), so the old link still works.
    const url = fileId === current.fileId && current.url
      ? current.url
      : await createExternalLink(fileId, filename);
    const saved = await persist(report, { url: url || '', fileId, uploadedAt: nowStamp() });

    // Also put the link on the customer's CRM record. A CRM problem must not lose the video
    // (it is already in WorkDrive and saved), so it is only logged.
    if (url && crmField && config.lookupSource === 'zoho') {
      await saveVideoLink(report.AWB, crmField, url).catch((err) => console.error(`Could not save the video link to CRM (AWB ${report.AWB}):`, err.message));
    }
    return saved;
  }

  // 1. Direct upload (raw video bytes in the body).
  router.post(
    '/:id/video',
    express.raw({ type: ['video/*', 'application/octet-stream'], limit: '2gb' }), // local PC only; effectively no size limit
    asyncHandler(async (req, res) => {
      const { report, current } = await load(req);
      if (!Buffer.isBuffer(req.body) || req.body.length < 1000) throw new HttpError(400, 'No video received');
      res.json(await saveVideo(report, current, req.body, req.headers['content-type']));
    })
  );

  // 2a. Gives the browser a short-lived permission to upload this video to Vercel Blob.
  router.post('/:id/video/blob-token', asyncHandler(async (req, res) => {
    if (!process.env.BLOB_READ_WRITE_TOKEN) throw new HttpError(400, 'Vercel Blob is not set up');
    const { report } = await load(req);
    const prefix = `${blobFolder}/${report.ReportID}/`;
    const result = await handleUpload({
      request: req,
      body: req.body,
      onBeforeGenerateToken: async (pathname) => {
        if (!pathname.startsWith(prefix)) throw new HttpError(400, 'Invalid upload path');
        return {
          allowedContentTypes: ['video/*'],
          // No size or length limit of our own.
          addRandomSuffix: true,
          validUntil: Date.now() + 15 * 60 * 1000,
        };
      },
    });
    res.json(result);
  }));

  // 2b. Takes the uploaded Blob, converts it and saves it to WorkDrive.
  router.post('/:id/video/from-blob', asyncHandler(async (req, res) => {
    const { url, contentType } = z.object({ url: z.string().url(), contentType: z.string().optional().default('') }).parse(req.body);
    const { report, current } = await load(req);

    const blob = await getBlob(url, { access: BLOB_ACCESS });
    if (!blob || blob.statusCode !== 200) throw new HttpError(400, 'Uploaded video not found');
    if (!blob.blob.pathname.startsWith(`${blobFolder}/${report.ReportID}/`)) throw new HttpError(400, 'Video does not belong to this report');

    try {
      const buffer = Buffer.from(await new Response(blob.stream).arrayBuffer());
      res.json(await saveVideo(report, current, buffer, contentType));
    } finally {
      await deleteBlob(url).catch((err) => console.error('Could not delete temporary blob:', err.message));
    }
  }));

  return router;
}

// The agent's inspection video on a report: the assigned agent (the creator while unassigned) or an admin.
export default createVideoRoutes({
  blobFolder: 'videos',
  crmField: 'agent',
  async load(req) {
    const report = await store.getReport(req.params.id);
    if (!report) throw new HttpError(404, 'Report not found');
    const allowed = req.user.role === 'admin' || isReportAgent(report, req.user.id);
    if (!allowed) throw new HttpError(403, 'Only the assigned agent or an admin can add the video');
    return { report, current: { url: report.VideoURL, fileId: report.VideoFileID } };
  },
  persist: (report, v) => store.updateReport(report.ReportID, {
    VideoURL: v.url,
    VideoFileID: v.fileId,
    VideoUploadedAt: v.uploadedAt,
    UpdatedAt: v.uploadedAt,
  }),
});

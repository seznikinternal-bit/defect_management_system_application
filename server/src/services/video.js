import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';

// The OS temp folder: works on Windows and on Vercel (where only /tmp is writable).
const TMP_DIR = path.join(os.tmpdir(), 'ops-videos');

// File name rule from the requirements: AWB_CustomerName_ProductName.mp4
// Spaces become "-", characters Windows/WorkDrive reject are removed.
// suffix tells videos of the same report apart, e.g. '_Warehouse' for the warehouse check video.
export function videoFileName({ AWB, CustomerName, ProductName }, suffix = '') {
  const clean = (s) => String(s || '').trim().replace(/[\\/:*?"<>|#%{}~&]/g, '').replace(/\s+/g, '-').slice(0, 60) || 'NA';
  return `${clean(AWB)}_${clean(CustomerName)}_${clean(ProductName)}${suffix}.mp4`;
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed (${code}): ${stderr.split('\n').slice(-5).join(' ')}`))));
  });
}

// Produces an MP4 (no length limit). Returns the MP4 bytes.
// - MP4 input (most phones/Chrome): video is copied as-is, only audio is made AAC.
//   This takes seconds, which matters on Vercel's time limits.
// - Anything else (WebM, MOV…): full conversion to H.264 + AAC.
export async function toMp4(inputBuffer, contentType = '') {
  await fs.mkdir(TMP_DIR, { recursive: true });
  const id = crypto.randomUUID();
  const inFile = path.join(TMP_DIR, `${id}.in`);
  const outFile = path.join(TMP_DIR, `${id}.mp4`);
  const isMp4 = /^video\/mp4\b/i.test(contentType);
  const videoArgs = isMp4
    ? ['-c:v', 'copy']
    : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '27', '-maxrate', '2500k', '-bufsize', '5000k',
       '-pix_fmt', 'yuv420p', '-vf', "scale='min(1280,iw)':-2"];
  try {
    await fs.writeFile(inFile, inputBuffer);
    await runFfmpeg([
      '-y', '-i', inFile,
      ...videoArgs,
      '-c:a', 'aac', '-b:a', '96k',
      '-movflags', '+faststart',
      outFile,
    ]);
    return await fs.readFile(outFile);
  } finally {
    await fs.rm(inFile, { force: true });
    await fs.rm(outFile, { force: true });
  }
}

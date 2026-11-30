import { mkdirSync, writeFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';

import { UPLOADS_DIR } from '../db.ts';
import { newId } from '../db.ts';

/**
 * Saves an uploaded file to data/uploads and pulls out whatever text it
 * holds, so a PDF or docx becomes searchable the same way a pasted note is.
 * Extraction failures are swallowed here — a scrap with no extracted text
 * still saves; it just has less to search on until enrichment (or a manual
 * note) fills the gap.
 */

export interface SavedFile {
  filePath: string; // relative path under data/uploads, stored on the scrap
  absolutePath: string;
  extractedText: string;
}

export async function saveUpload(buffer: Buffer, originalName: string, mime: string): Promise<SavedFile> {
  mkdirSync(UPLOADS_DIR, { recursive: true });
  const ext = extname(originalName) || guessExt(mime);
  const filename = `${newId()}${ext}`;
  const absolutePath = resolve(UPLOADS_DIR, filename);
  writeFileSync(absolutePath, buffer);

  const extractedText = await extractText(buffer, mime, ext);

  return { filePath: `uploads/${filename}`, absolutePath, extractedText };
}

function guessExt(mime: string): string {
  if (mime === 'application/pdf') return '.pdf';
  if (mime.includes('wordprocessingml')) return '.docx';
  if (mime.startsWith('image/')) return `.${mime.split('/')[1] ?? 'bin'}`;
  return '';
}

async function extractText(buffer: Buffer, mime: string, ext: string): Promise<string> {
  try {
    if (mime === 'application/pdf' || ext === '.pdf') {
      const { extractText: pdfExtract, getDocumentProxy } = await import('unpdf');
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      const { text } = await pdfExtract(pdf, { mergePages: true });
      return typeof text === 'string' ? text : (text as string[]).join('\n\n');
    }
    if (mime.includes('wordprocessingml') || ext === '.docx') {
      const mammoth = await import('mammoth');
      const { value } = await mammoth.extractRawText({ buffer });
      return value;
    }
  } catch (error) {
    console.error('[files] extraction failed:', (error as Error).message);
  }
  return '';
}

export function isSupportedDocument(mime: string): boolean {
  return mime === 'application/pdf' || mime.includes('wordprocessingml');
}

export function isSupportedImage(mime: string): boolean {
  return mime.startsWith('image/');
}

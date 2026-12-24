// A file the visitor attached, read in the page once it is added: an image drawn again at the size models
// read, a PDF kept whole, a text file as its text. When the question is sent, its attachments become the
// parts the answering model reads: a PDF whole for a model that reads PDFs and as its text and scanned pages
// for the others, and an image only for a model that reads images.

import { encodeBase64Text } from '../chatContent.ts';
import { decodedSize } from '../toolResults.ts';
import type { ContentPart, FilePart, ImagePart, ReadableParts } from '../types.ts';
import type { AttachmentKind } from './attachmentPolicy.ts';
import { blobDataUrl, preparedImage, UnreadableFileError } from './imagePrep.ts';
import { readPdf } from './pdfPrep.ts';

export interface PreparedAttachment {
  name: string;
  // The size of the file as the visitor gave it, in bytes.
  size: number;
  kind: AttachmentKind;
  part: ImagePart | FilePart;
  // The size the part takes on the way to the model, in bytes.
  bytes: number;
  // The PDF itself, read again by pdf.js for a model that does not read PDFs.
  source?: Blob;
}

// What a model reads when its account does not say: images, which every account of the wallet passes on,
// and PDFs as their text.
export const UNKNOWN_READS: ReadableParts = { image: true, pdf: false };

// A PDF opens with this signature within its first kilobyte, where PDF readers look for it.
const PDF_SIGNATURE = '%PDF-';
const PDF_HEADER_BYTES = 1024;

// The PDF as a `data:` URL of the type the check gave it, since a PDF the browser left untyped would carry
// `application/octet-stream`. A file named `.pdf` without the signature, such as a web page saved under that
// name, is refused as unreadable.
async function pdfDataUrl(file: File, mediaType: string): Promise<string> {
  const header = new TextDecoder('latin1').decode(await file.slice(0, PDF_HEADER_BYTES).arrayBuffer());
  if (!header.includes(PDF_SIGNATURE)) {
    throw new UnreadableFileError(file.name);
  }
  return blobDataUrl(file.slice(0, file.size, mediaType));
}

// Any letter past ASCII but U+FFFD, which stands for each byte the reading as UTF-8 could not place.
const READ_PAST_ASCII = /[^\p{ASCII}\uFFFD]/u;

function isUtf8(bytes: ArrayBuffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

// The text of a file. The browser does not say how a picked file is written, and `File.text()` reads it as UTF-8, so
// the plain CSV that Excel saves on Windows lost each accent and each euro sign. A file whose every letter past ASCII
// is lost that way is read as Windows-1252, the encoding the HTML Standard suggests for a text that names none in most
// languages (https://html.spec.whatwg.org/multipage/parsing.html#determining-the-character-encoding). A UTF-8 file with
// a damaged part keeps its other letters, so it stays UTF-8.
async function fileText(file: File): Promise<string> {
  const text = await file.text();
  if (!text.includes('\uFFFD') || READ_PAST_ASCII.test(text)) {
    return text;
  }
  const bytes = await file.arrayBuffer();
  return isUtf8(bytes) ? text : new TextDecoder('windows-1252').decode(bytes);
}

export async function prepareAttachment(
  file: File, kind: AttachmentKind, mediaType: string,
): Promise<PreparedAttachment> {
  const facts = { name: file.name, size: file.size, kind };
  if (kind === 'image') {
    const part = await preparedImage(file, file.name);
    return { ...facts, part, bytes: partBytes(part) };
  }
  if (kind === 'pdf') {
    const part: FilePart = { type: 'file', name: file.name, url: await pdfDataUrl(file, mediaType) };
    return { ...facts, part, bytes: file.size, source: file };
  }
  const text = encodeBase64Text(await fileText(file));
  const part: FilePart = { type: 'file', name: file.name, url: `data:${mediaType};base64,${text}` };
  return { ...facts, part, bytes: partBytes(part) };
}

// The bytes a base64 `data:` URL holds, excluding the padding that encodes no byte of the attachment.
function partBytes(part: ImagePart | FilePart): number {
  const comma = part.url.indexOf(',');
  return decodedSize(part.url.slice(comma + 1));
}

// Whether the model reads the attachment as the page prepared it, for the interface to say so on its chip.
export function readsAttachment(kind: AttachmentKind, reads: ReadableParts): boolean {
  return kind !== 'image' || reads.image;
}

// The characters the attachments of one question may take once its scanned pages are drawn, out of the 8 million the
// wallet takes in one request. Drawn at the size models read, 20 dense pages would pass that limit on their own.
const QUESTION_LENGTH = 5_000_000;

export interface ModelParts {
  parts: ContentPart[];
  // Images and pages the model will not see.
  unread: number;
}

export async function partsForModel(attachments: PreparedAttachment[], reads: ReadableParts): Promise<ModelParts> {
  const parts: ContentPart[] = [];
  let unread = 0;
  const drawnPdfs = attachments.filter(({ kind, source }) => kind === 'pdf' && !reads.pdf && source);
  const wholeLength = attachments
    .filter((attachment) => !drawnPdfs.includes(attachment) && (attachment.kind !== 'image' || reads.image))
    .reduce((sum, { part }) => sum + part.url.length, 0);
  const scansLength = (QUESTION_LENGTH - wholeLength) / drawnPdfs.length;
  for (const attachment of attachments) {
    if (attachment.kind === 'image' && !reads.image) {
      unread += 1;
    } else if (attachment.kind === 'pdf' && !reads.pdf && attachment.source) {
      const pdf = await readPdf(attachment.source, attachment.name, reads.image, scansLength);
      parts.push(...pdf.parts);
      unread += pdf.unread;
    } else {
      parts.push(attachment.part);
    }
  }
  return { parts, unread };
}

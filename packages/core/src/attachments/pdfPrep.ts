// A PDF for a model that does not read PDFs: pdf.js reads it in the page, its text goes as a text file
// under the PDF's name, and each page without text, such as a scan, goes as an image when the model reads
// images. pdf.js loads only when such a PDF is sent (pdfModule.ts).

import { encodeBase64Text } from '../chatContent.ts';
import type { ContentPart, ImagePart } from '../types.ts';
import { blobDataUrl, encodedImage, IMAGE_LONG_SIDE } from './imagePrep.ts';
import { loadPdfJs } from './pdfModule.ts';

// The pages read from one PDF, and the scanned pages sent as images.
const MAX_PAGES = 200;
const MAX_SCANNED_PAGES = 20;

// A page holding fewer characters than this is read as a scan.
const SCAN_TEXT_LENGTH = 16;

type PdfLoading = ReturnType<typeof import('pdfjs-dist').getDocument>;
type PdfPage = Awaited<ReturnType<Awaited<PdfLoading['promise']>['getPage']>>;

async function loadPdf(bytes: ArrayBuffer): Promise<PdfLoading> {
  const pdfjs = await loadPdfJs();
  return pdfjs.getDocument({ data: new Uint8Array(bytes) });
}

async function pageText(page: PdfPage): Promise<string> {
  const content = await page.getTextContent();
  return content.items
    .map((item) => ('str' in item ? `${item.str}${item.hasEOL ? '\n' : ''}` : ''))
    .join('')
    .trim();
}

async function drawnPage(page: PdfPage, scale: number): Promise<ImagePart> {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport, background: '#fff' }).promise;
  return { type: 'image', url: await blobDataUrl(await encodedImage(canvas, canvas.width, canvas.height)) };
}

// The page drawn with its long side at IMAGE_LONG_SIDE. A PDF measures its pages in points, 72 to an inch, whatever
// the scan inside holds, so a page is scaled up as well as down: at one pixel per point an A4 page would reach the
// model at 595 by 842 pixels, too few to read its small print. A page that takes more than its `room` is drawn again
// with fewer pixels, and never with fewer than one per point.
async function pageImage(page: PdfPage, room: number): Promise<ImagePart> {
  const { width, height } = page.getViewport({ scale: 1 });
  const fullScale = IMAGE_LONG_SIDE / Math.max(width, height);
  const image = await drawnPage(page, fullScale);
  if (image.url.length <= room) {
    return image;
  }
  // The size of an encoded image follows its count of pixels, the square of its scale.
  const fittingScale = fullScale * Math.sqrt(Math.max(0, room) / image.url.length);
  return drawnPage(page, Math.max(fittingScale, Math.min(1, fullScale)));
}

export interface ReadPdf {
  parts: ContentPart[];
  // Pages the model will not see: scans for a model without images, and pages past the limits.
  unread: number;
}

// `scansLength` is the count of characters the images of the scanned pages may take together.
export async function readPdf(
  file: Blob, name: string, readsImages: boolean, scansLength: number,
): Promise<ReadPdf> {
  const loading = await loadPdf(await file.arrayBuffer());
  const pdf = await loading.promise;
  const texts: string[] = [];
  const images: ImagePart[] = [];
  let scansLeft = scansLength;
  let unread = Math.max(0, pdf.numPages - MAX_PAGES);
  try {
    for (let number = 1; number <= Math.min(pdf.numPages, MAX_PAGES); number += 1) {
      const page = await pdf.getPage(number);
      const text = await pageText(page);
      if (text.length >= SCAN_TEXT_LENGTH) {
        texts.push(`[Page ${number}]\n${text}`);
      } else if (readsImages && images.length < MAX_SCANNED_PAGES) {
        // Each page that may still be a scan keeps an equal share, so the last ones are not left out.
        const pagesLeft = Math.min(pdf.numPages - number + 1, MAX_SCANNED_PAGES - images.length);
        const image = await pageImage(page, scansLeft / pagesLeft);
        scansLeft -= image.url.length;
        images.push(image);
      } else {
        unread += 1;
      }
      page.cleanup();
    }
  } finally {
    await loading.destroy();
  }
  const text: ContentPart[] = texts.length
    ? [{ type: 'file', name, url: `data:text/plain;base64,${encodeBase64Text(texts.join('\n\n'))}` }]
    : [];
  return { parts: [...text, ...images], unread };
}

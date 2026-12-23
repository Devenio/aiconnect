// The size a scanned page is drawn at for a model that reads images. pdf.js reads PDFs written here, in its build for
// Node.js; the drawing of a page needs a browser, so a stand-in takes its place and keeps the size it was asked for.

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, before, test } from 'node:test';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { IMAGE_LONG_SIDE } from './imagePrep.ts';

interface Drawing {
  canvas: { width: number; height: number };
  viewport: { width: number; height: number };
}

const drawings: Drawing[] = [];

// pdf.js with pages that keep the canvas and the viewport they are drawn with, and draw nothing.
async function loadPdfJs() {
  return { getDocument: (source: { data: Uint8Array }) => {
    const loading = pdfjs.getDocument({ ...source, verbosity: 0 });
    const promise = loading.promise.then((pdf) => ({ numPages: pdf.numPages, getPage: async (number: number) => {
      const page = await pdf.getPage(number);
      return Object.assign(page, { render: ({ canvas, viewport }: Drawing) => {
        drawings.push({ canvas: { width: canvas.width, height: canvas.height }, viewport });
        return { promise: Promise.resolve() };
      } });
    } }));
    return { promise, destroy: () => loading.destroy() };
  } };
}
Object.assign(globalThis, { scannedPageTest: { loadPdfJs } });

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/pdfPrep.ts') && specifier === './pdfModule.ts') {
      const module = 'export const { loadPdfJs } = globalThis.scannedPageTest;';
      return { url: `data:text/javascript,${encodeURIComponent(module)}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { partsForModel, prepareAttachment } = await import('./preparedAttachment.ts');

// How many characters each pixel of a drawn page takes, as a scan holds more or less detail.
let charactersPerPixel = 0;

const createElement = () => ({
  width: 0,
  height: 0,
  getContext: () => ({ drawImage: () => undefined }),
  toBlob(done: (blob: Blob) => void, type: string) {
    done(new Blob(['A'.repeat(Math.round(this.width * this.height * charactersPerPixel))], { type }));
  },
});

class PageFileReader {
  result = '';
  onload: () => void = () => undefined;
  readAsDataURL(blob: Blob) {
    void blob.text().then((data) => {
      this.result = `data:${blob.type};base64,${data}`;
      this.onload();
    });
  }
}

before(() => Object.assign(globalThis, { document: { createElement }, FileReader: PageFileReader }));
after(() => ['document', 'FileReader', 'scannedPageTest'].forEach((name) => Reflect.deleteProperty(globalThis, name)));

// A PDF of `count` pages without text, each `width` by `height` points, as a scanner writes it.
function scan(width: number, height: number, count = 1): File {
  const kids = Array.from({ length: count }, (_, index) => `${index + 3} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${count} >>`,
    ...Array<string>(count).fill(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] >>`),
  ];
  const body = objects.map((object, index) => `${index + 1} 0 obj ${object} endobj\n`).join('');
  return new File([`%PDF-1.7\n${body}trailer << /Root 1 0 R /Size ${objects.length + 1} >>\n%%EOF\n`], 'scan.pdf');
}

// The images the model receives of the PDFs, beside a photo of `photoLength` characters, and their length together.
async function sent(files: File[], photoLength = 0) {
  drawings.length = 0;
  const pdfs = await Promise.all(files.map((file) => prepareAttachment(file, 'pdf', 'application/pdf')));
  const part = { type: 'image' as const, url: 'A'.repeat(photoLength) };
  const photo = { name: 'photo.webp', size: 1, kind: 'image' as const, part, bytes: 1 };
  const { parts, unread } = await partsForModel([photo, ...pdfs], { image: true, pdf: false });
  const urls = parts.flatMap((sentPart) => (sentPart.type === 'image' ? [sentPart.url] : []));
  return { pages: urls.length - 1, unread, length: urls.reduce((sum, url) => sum + url.length, 0) };
}

async function drawnSize(width: number, height: number) {
  charactersPerPixel = 0;
  const { pages, unread } = await sent([scan(width, height)]);
  assert.deepEqual({ pages, unread, drawings: drawings.length }, { pages: 1, unread: 0, drawings: 1 });
  const [{ canvas, viewport }] = drawings;
  // The page fills its canvas, to the pixel the canvas rounds to.
  assert.ok(Math.abs(viewport.width - canvas.width) <= 1 && Math.abs(viewport.height - canvas.height) <= 1);
  return canvas;
}

test('a scanned A4 or Letter page is drawn at the long side models read, not at one pixel per point', async () => {
  assert.deepEqual(await drawnSize(595, 842), { width: 1108, height: IMAGE_LONG_SIDE });
  assert.deepEqual(await drawnSize(612, 792), { width: 1212, height: IMAGE_LONG_SIDE });
});

test('a page on its side fills the long side by its width', async () => {
  assert.deepEqual(await drawnSize(842, 595), { width: IMAGE_LONG_SIDE, height: 1108 });
});

test('a page larger than the long side, such as a plan, is drawn smaller', async () => {
  assert.deepEqual(await drawnSize(2384, 3370), { width: 1109, height: IMAGE_LONG_SIDE });
});

// What a noisy 300 DPI page of small print took in Chrome: 525,000 characters at 1108 by 1568 pixels.
const DENSE = 0.3;

test('the dense pages of a long scan are drawn smaller, so all of them fit in one request', async () => {
  charactersPerPixel = DENSE;
  const { pages, unread, length } = await sent([scan(595, 842, 20)]);
  assert.deepEqual({ pages, unread }, { pages: 20, unread: 0 });
  assert.ok(length <= 5_010_000, `${length} characters`);
  // Every page still holds more pixels than one per point.
  assert.ok(drawings.every(({ canvas }) => canvas.height > 842));
});

test('the scans of a question share the room its photos leave', async () => {
  charactersPerPixel = DENSE;
  const beside = await sent([scan(595, 842, 10)], 3_000_000);
  assert.ok(beside.length <= 5_010_000, `${beside.length} characters`);
  const two = await sent([scan(595, 842, 8), scan(595, 842, 8)]);
  assert.deepEqual({ pages: two.pages, unread: two.unread }, { pages: 16, unread: 0 });
  assert.ok(two.length <= 5_010_000, `${two.length} characters`);
});

test('a page never holds fewer pixels than one per point, even when no room is left', async () => {
  charactersPerPixel = DENSE;
  await sent([scan(595, 842)], 6_000_000);
  assert.deepEqual(drawings.map(({ canvas }) => canvas.height), [IMAGE_LONG_SIDE, 842]);
});

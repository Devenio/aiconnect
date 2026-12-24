// A scan with a line of text over it, as the model receives it. pdf.js reads PDFs written here, in its build for
// Node.js; the drawing of a page needs a browser, so a stand-in takes its place.

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, before, test } from 'node:test';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { decodeBase64Text } from '../chatContent.ts';

// The numbers of the pages drawn for the model, in the order it receives them.
const drawn: number[] = [];

// pdf.js with pages that draw nothing.
async function loadPdfJs() {
  return { OPS: pdfjs.OPS, getDocument: (source: { data: Uint8Array }) => {
    const loading = pdfjs.getDocument({ ...source, verbosity: 0 });
    const promise = loading.promise.then((pdf) => ({ numPages: pdf.numPages, getPage: async (number: number) => {
      const page = await pdf.getPage(number);
      return Object.assign(page, { render: () => ({ promise: Promise.resolve(void drawn.push(number)) }) });
    } }));
    return { promise, destroy: () => loading.destroy() };
  } };
}
Object.assign(globalThis, { stampedScanTest: { loadPdfJs } });

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/pdfPrep.ts') && specifier === './pdfModule.ts') {
      const module = 'export const { loadPdfJs } = globalThis.stampedScanTest;';
      return { url: `data:text/javascript,${encodeURIComponent(module)}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { partsForModel, prepareAttachment } = await import('./preparedAttachment.ts');

const canvas = {
  getContext: () => ({ drawImage: () => undefined }),
  toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob(['page'], { type })),
};

class SpecFileReader {
  result = '';
  onload: () => void = () => undefined;
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((bytes) => {
      this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`;
      this.onload();
    });
  }
}

before(() => Object.assign(globalThis, { document: { createElement: () => canvas }, FileReader: SpecFileReader }));
after(() => ['document', 'FileReader'].forEach((name) => Reflect.deleteProperty(globalThis, name)));

const STAMP = 'Case 1:26-cv-01234 Document 12 Filed 12/23/26';

const stream = (entries: string, content: string) =>
  `<< ${entries} /Length ${content.length} >> stream\n${content}\nendstream`;

// A PDF of pages of 600 by 800 points, each with its text at its foot and the drawing it makes with /Image, one grey
// pixel, with /Mask, a mask of four, or with /Form, which paints that image on 600 by 800 points through its matrix.
function pdf(...pages: [text: string, paint: string][]): File {
  const resources = '/Resources << /Font << /F 3 0 R >> /XObject << /Image 4 0 R /Mask 5 0 R /Form 6 0 R >> >>';
  const image = '/Type /XObject /Subtype /Image';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${7 + 2 * index} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream(`${image} /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8`, '~'),
    stream(`${image} /Width 2 /Height 2 /ImageMask true /BitsPerComponent 1`, '@~'),
    stream(`/Type /XObject /Subtype /Form /BBox [0 0 1 1] /Matrix [600 0 0 800 0 0] ${resources}`, '/Image Do'),
    ...pages.flatMap(([text, paint], index) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents ${8 + 2 * index} 0 R ${resources} >>`,
      stream('', `q ${paint} Q BT /F 9 Tf 20 20 Td (${text}) Tj ET`),
    ]),
  ];
  const body = objects.map((object, index) => `${index + 1} 0 obj ${object} endobj\n`).join('');
  return new File([`%PDF-1.7\n${body}trailer << /Root 1 0 R /Size ${objects.length + 1} >>\n%%EOF\n`], 'filing.pdf');
}

// What the model receives of the file: its text, the count of its images, and the count of pages left out.
async function sent(file: File, image = true) {
  drawn.length = 0;
  const attachment = await prepareAttachment(file, 'pdf', 'application/pdf');
  const { parts, unread } = await partsForModel([attachment], { image, pdf: false });
  const texts = parts.flatMap((part) => (part.type === 'file' ? [decodeBase64Text(part.url.split(',')[1])] : []));
  return { text: texts.join(), images: parts.filter((part) => part.type === 'image').length, unread };
}

const text = `[Page 1]\n${STAMP}`;
const SCAN = '600 0 0 800 0 0 cm /Image Do';

test('a scan with a line of text over it reaches the model as that text and as its image', async () => {
  assert.deepEqual(await sent(pdf([STAMP, SCAN])), { text, images: 1, unread: 0 });
});

test('a scan laid on its side, painted through a form, as a mask or inside the page is found as well', async () => {
  const inline = '600 0 0 800 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID ~ EI';
  for (const paint of ['0 800 -600 0 600 0 cm /Image Do', '/Form Do', '600 0 0 800 0 0 cm /Mask Do', inline]) {
    assert.equal((await sent(pdf([STAMP, paint]))).images, 1, paint);
  }
});

test('a scan in strips is found by the page they cover together', async () => {
  const strips = [0, 200, 400, 600].map((foot) => `q 600 0 0 200 0 ${foot} cm /Image Do Q`).join(' ');
  assert.equal((await sent(pdf([STAMP, strips]))).images, 1);
});

test('a model without images is told of the stamped scan it did not see', async () => {
  assert.deepEqual(await sent(pdf([STAMP, SCAN]), false), { text, images: 0, unread: 1 });
});

test('the scans without text keep their images when pages with a text over an image come before them', async () => {
  const slides = Array.from({ length: 22 }, (): [string, string] => [STAMP, SCAN]);
  const { images, unread } = await sent(pdf(...slides, ['', SCAN], ['', SCAN], ['', SCAN]));
  assert.deepEqual({ images, unread }, { images: 20, unread: 5 });
  assert.deepEqual(drawn, [...Array.from({ length: 17 }, (_, index) => index + 1), 23, 24, 25]);
});

test('a short page with a logo, and a full page of text over a background, go as their text alone', async () => {
  const logo = 'q 600 0 0 800 0 0 cm Q 100 0 0 50 20 700 cm /Image Do';
  assert.deepEqual(await sent(pdf([STAMP, logo])), { text, images: 0, unread: 0 });
  const prose = Array.from({ length: 10 }, () => 'The parties agree to the terms below.').join(') Tj 0 12 Td (');
  const { images, unread } = await sent(pdf([prose, SCAN]));
  assert.deepEqual({ images, unread }, { images: 0, unread: 0 });
});

// Attachment preparation preserves the decoded byte budget and checks whether a claimed PDF is readable.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fitsQuestion } from './attachmentPolicy.ts';
import { UnreadableFileError } from './imagePrep.ts';
import { prepareAttachment } from './preparedAttachment.ts';

// FileReader as the File API defines readAsDataURL: the blob's type, or application/octet-stream without one.
class SpecFileReader {
  result: string | null = null;
  error: Error | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((bytes) => {
      this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(bytes).toString('base64')}`;
      this.onload?.();
    });
  }
}

const scope = globalThis as { FileReader?: unknown };
before(() => {
  scope.FileReader = SpecFileReader;
});
after(() => {
  delete scope.FileReader;
});

const PDF = '%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n';

for (const text of ['', 'a', 'ab', 'abc', 'abcd', 'é', '😀']) {
  test(`the prepared text ${JSON.stringify(text)} counts decoded bytes and fits its exact budget`, async () => {
    const file = new File([text], 'note.txt', { type: 'text/plain' });
    const prepared = await prepareAttachment(file, 'text', file.type);
    assert.equal(prepared.bytes, file.size);
    assert.equal(fitsQuestion(prepared.bytes, 0, { maxBytes: file.size }), true);
    if (file.size > 0) {
      assert.equal(fitsQuestion(prepared.bytes, 0, { maxBytes: file.size - 1 }), false);
    }
  });
}

test('several padded text attachments fit their combined decoded byte budget', async () => {
  const files = [new File(['a'], 'one.txt'), new File(['ab'], 'two.txt')];
  let heldBytes = 0;
  for (const file of files) {
    const prepared = await prepareAttachment(file, 'text', 'text/plain');
    assert.equal(fitsQuestion(prepared.bytes, heldBytes, { maxBytes: 3 }), true);
    heldBytes += prepared.bytes;
  }
  assert.equal(heldBytes, 3);
  assert.equal(fitsQuestion(1, heldBytes, { maxBytes: 3 }), false);
});

test('a prepared image counts its encoded bytes rather than its original size or base64 padding', async (t) => {
  const browserScope = globalThis as { createImageBitmap?: unknown; document?: unknown };
  const descriptors = ['createImageBitmap', 'document'].map((key) => [
    key, Object.getOwnPropertyDescriptor(globalThis, key),
  ] as const);
  t.after(() => {
    for (const [key, descriptor] of descriptors) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor);
      } else {
        Reflect.deleteProperty(globalThis, key);
      }
    }
  });
  let closed = 0;
  browserScope.createImageBitmap = async () => ({ width: 1, height: 1, close: () => closed++ });
  for (const size of [1, 2, 3, 4]) {
    // The canvas stub supplies the encoded bytes; image decoding and drawing have their own responsibility.
    browserScope.document = { createElement: () => ({
      getContext: () => ({ drawImage() {} }),
      toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob([new Uint8Array(size)], { type })),
    }) };
    const file = new File(['a larger source image'], 'photo.png', { type: 'image/png' });
    const prepared = await prepareAttachment(file, 'image', file.type);
    assert.equal(prepared.size, file.size);
    assert.equal(prepared.bytes, size);
    assert.equal(fitsQuestion(prepared.bytes, 0, { maxBytes: size }), true);
    assert.equal(fitsQuestion(prepared.bytes, 0, { maxBytes: size - 1 }), false);
  }
  assert.equal(closed, 4);
});

test('a PDF the browser left untyped goes to the model typed as a PDF', async () => {
  for (const type of ['', 'application/octet-stream']) {
    const file = new File([PDF], 'menu.pdf', { type });
    const prepared = await prepareAttachment(file, 'pdf', 'application/pdf');
    assert.equal(prepared.part.type, 'file');
    assert.ok(prepared.part.url.startsWith('data:application/pdf;base64,'), type);
    assert.equal(Buffer.from(prepared.part.url.split(',')[1], 'base64').toString('latin1'), PDF);
    assert.equal(prepared.source, file);
    assert.equal(prepared.bytes, file.size);
  }
});

test('a file named .pdf without the PDF signature in its first kilobyte is refused as unreadable', async () => {
  const pages = [
    ['<!doctype html><title>Invoice</title>', ''],
    ['<!doctype html><title>Invoice</title>', 'application/pdf'],
    [`${' '.repeat(1024)}${PDF}`, ''],
  ];
  for (const [content, type] of pages) {
    const file = new File([content], 'invoice.pdf', { type });
    await assert.rejects(prepareAttachment(file, 'pdf', 'application/pdf'), UnreadableFileError);
  }
  const late = new File([`${' '.repeat(1019)}${PDF}`], 'invoice.pdf', { type: '' });
  assert.ok((await prepareAttachment(late, 'pdf', 'application/pdf')).part.url.startsWith('data:application/pdf'));
});

// What the model reads of a text file made of these bytes.
async function textRead(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const { part } = await prepareAttachment(new File([bytes], 'prices.csv'), 'text', 'text/csv');
  return Buffer.from(part.url.split(',')[1], 'base64').toString('utf8');
}

test('a text file written in Windows-1252, as the plain CSV of Excel, keeps its accents and its euro', async () => {
  const written = 'Produit;Prix\r\nCr\xE8me br\xFBl\xE9e;4,50 \x80\r\nNo\xEBl \x96 \x93offre\x94;12 \xA3\r\n';
  assert.equal(await textRead(new Uint8Array(Buffer.from(written, 'latin1'))),
    'Produit;Prix\r\nCrème brûlée;4,50 €\r\nNoël – “offre”;12 £\r\n');
});

test('a UTF-8 text stays UTF-8 with a damaged part or with a replacement character of its own', async () => {
  const cut = Buffer.from('Crème brûlée;4,50 €').subarray(0, -1);
  assert.match(await textRead(new Uint8Array(cut)), /^Crème brûlée;4,50 \uFFFD+$/);
  assert.equal(await textRead(new Uint8Array(Buffer.from('Cr\uFFFDme;4,50'))), 'Cr\uFFFDme;4,50');
});

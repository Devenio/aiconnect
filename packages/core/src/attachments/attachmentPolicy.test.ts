import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptsType, attachmentsOn, checkAttachment, fitsQuestion, mediaTypeOf } from './attachmentPolicy.ts';


test('reads a Markdown or CSV file the browser left untyped from its extension', () => {
  assert.equal(mediaTypeOf({ name: 'notes.md', type: '' }), 'text/markdown');
  assert.equal(mediaTypeOf({ name: 'data.CSV', type: 'application/vnd.ms-excel' }), 'text/csv');
  assert.equal(mediaTypeOf({ name: 'photo.jpg', type: 'image/jpeg' }), 'image/jpeg');
});

test('reads a PDF or an image the browser left untyped from its extension', () => {
  assert.deepEqual(checkAttachment({ name: 'menu.pdf', type: '', size: 10 }, {}, 0),
    { ok: true, kind: 'pdf', mediaType: 'application/pdf' });
  assert.deepEqual(checkAttachment({ name: 'photo.PNG', type: 'application/octet-stream', size: 10 }, {}, 0),
    { ok: true, kind: 'image', mediaType: 'image/png' });
  assert.deepEqual(checkAttachment({ name: 'scan.jpg', type: '', size: 10 }, {}, 0),
    { ok: true, kind: 'image', mediaType: 'image/jpeg' });
  assert.deepEqual(checkAttachment({ name: 'notes.pdf', type: 'application/zip', size: 10 }, {}, 0),
    { ok: false, refusal: 'type' });
  assert.equal(mediaTypeOf({ name: 'photo.png', type: 'image/jpeg' }), 'image/jpeg');
});

test('refuses a file whose extension names a key every object inherits, as constructor or __proto__', () => {
  for (const name of ['notes.constructor', 'notes.__proto__', 'notes.toString', 'notes.hasOwnProperty']) {
    assert.deepEqual(checkAttachment({ name, type: '', size: 10 }, {}, 0), { ok: false, refusal: 'type' });
    assert.deepEqual(checkAttachment({ name, type: 'application/octet-stream', size: 10 }, {}, 0),
      { ok: false, refusal: 'type' });
  }
  assert.equal(mediaTypeOf({ name: 'notes.constructor', type: 'text/plain' }), 'text/plain');
});

test('takes images, PDFs and text files, and refuses other types', () => {
  assert.deepEqual(checkAttachment({ name: 'a.png', type: 'image/png', size: 10 }, {}, 0),
    { ok: true, kind: 'image', mediaType: 'image/png' });
  assert.equal(checkAttachment({ name: 'a.pdf', type: 'application/pdf', size: 10 }, {}, 0).ok, true);
  assert.deepEqual(checkAttachment({ name: 'a.zip', type: 'application/zip', size: 10 }, {}, 0),
    { ok: false, refusal: 'type' });
});

test('follows the site\'s kinds and types', () => {
  const pdf = { name: 'a.pdf', type: 'application/pdf', size: 10 };
  assert.deepEqual(checkAttachment(pdf, { files: false }, 0), { ok: false, refusal: 'type' });
  assert.equal(acceptsType('image/png', { accept: ['image/*'] }), true);
  assert.equal(acceptsType('application/pdf', { accept: ['image/*'] }), false);
});

test('a site\'s type takes a file of that type whatever its parameters, as a charset', () => {
  const accept = ['text/plain'];
  for (const type of ['text/plain;charset=utf-8', 'text/plain; charset=UTF-8', 'text/plain ; charset="utf-8"']) {
    assert.deepEqual(checkAttachment({ name: 'app.log', type, size: 10 }, { accept }, 0),
      { ok: true, kind: 'text', mediaType: type }, type);
    assert.equal(acceptsType(type, { accept }), true, type);
  }
  assert.equal(acceptsType('text/plain;charset=utf-8', { accept: ['text/*'] }), true);
  assert.equal(acceptsType('text/csv;charset=utf-8', { accept }), false);
  assert.deepEqual(checkAttachment({ name: 'app.log', type: 'text/plain;charset=iso-8859-1', size: 10 }, { accept }, 0),
    { ok: false, refusal: 'type' });
});

test('a site\'s type and a file\'s type match in any case, as media types do', () => {
  const png = { name: 'cover', type: 'image/png', size: 10 };
  assert.deepEqual(checkAttachment(png, { accept: ['image/PNG'] }, 0),
    { ok: true, kind: 'image', mediaType: 'image/png' });
  assert.equal(acceptsType('image/png', { accept: ['Image/*'] }), true);
  assert.equal(acceptsType('image/png', { accept: [' image/png '] }), true);
  assert.equal(acceptsType('image/png', { accept: ['image/jpeg'] }), false);
});

test('a file typed in capitals has the kind and the accepted type of its lower case type', () => {
  assert.deepEqual(checkAttachment({ name: 'cover', type: 'Image/PNG', size: 10 }, { accept: ['image/png'] }, 0),
    { ok: true, kind: 'image', mediaType: 'Image/PNG' });
  assert.deepEqual(checkAttachment({ name: 'menu', type: 'Application/PDF', size: 10 }, {}, 0),
    { ok: true, kind: 'pdf', mediaType: 'Application/PDF' });
  assert.equal(acceptsType('IMAGE/PNG', { accept: ['image/*'] }), true);
});

test('a site\'s type that carries parameters of its own takes its type whatever the file\'s parameters', () => {
  assert.equal(acceptsType('text/plain', { accept: ['text/plain;charset=utf-8'] }), true);
  assert.equal(acceptsType('text/plain;charset=utf-8', { accept: ['text/plain; charset=utf-8'] }), true);
});

test('caps the count of files, the size the page reads and the size of a question', () => {
  const image = { name: 'a.png', type: 'image/png', size: 600 };
  assert.deepEqual(checkAttachment(image, { maxFiles: 2 }, 2), { ok: false, refusal: 'count' });
  const huge = { ...image, size: 60 * 1024 * 1024 };
  assert.deepEqual(checkAttachment(huge, {}, 0), { ok: false, refusal: 'size' });
  assert.equal(fitsQuestion(500, 600, { maxBytes: 1000 }), false);
  assert.equal(fitsQuestion(400, 600, { maxBytes: 1000 }), true);
});

test('is off without a policy or with both kinds off', () => {
  assert.equal(attachmentsOn(undefined), false);
  assert.equal(attachmentsOn({}), true);
  assert.equal(attachmentsOn({ images: false, files: false }), false);
});

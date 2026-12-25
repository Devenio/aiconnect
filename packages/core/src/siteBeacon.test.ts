import assert from 'node:assert/strict';
import { test } from 'node:test';
import { announcedMcpAddress, mcpServerConnected } from './mcpAnnouncement.ts';
import { MAX_RETRIES, RETRY_MS, siteBeacon } from './siteBeacon.ts';

// The record of what a page load announced lives for the whole test process, so each test uses its own keys.
function recorder(): { sent: [string, string][]; send: (address: string, body: string) => boolean } {
  const sent: [string, string][] = [];
  return { sent, send: (address, body) => sent.push([address, body]) > 0 };
}

test('a site with a site key announces each event once to the plan gateway, and one without sends nothing', () => {
  const { sent, send } = recorder();
  const announce = siteBeacon({ siteKey: 'tpk_site', planGateway: 'https://plan.test' }, send);
  announce('load');
  announce('connect');
  announce('connect');
  assert.deepEqual(sent, [
    ['https://plan.test/_plan/explore/seen', '{"key":"tpk_site","event":"load"}'],
    ['https://plan.test/_plan/explore/seen', '{"key":"tpk_site","event":"connect"}'],
  ]);

  const quiet = recorder();
  siteBeacon({}, quiet.send)('load');
  siteBeacon({ siteKey: 'tpk_quiet' }, null)('load');
  assert.deepEqual(quiet.sent, []);
});

test('every client of one page load shares the record, so a second client or a remount sends no second beacon', () => {
  const { sent, send } = recorder();
  const first = siteBeacon({ siteKey: 'tpk_shop', planGateway: 'https://plan.test' }, send);
  first('load');
  const remounted = siteBeacon({ siteKey: 'tpk_shop', planGateway: 'https://plan.test' }, send);
  remounted('load');
  remounted('connect');
  first('connect');
  siteBeacon({ siteKey: 'tpk_blog', planGateway: 'https://plan.test' }, send)('load');
  assert.deepEqual(sent.map(([, body]) => body), [
    '{"key":"tpk_shop","event":"load"}',
    '{"key":"tpk_shop","event":"connect"}',
    '{"key":"tpk_blog","event":"load"}',
  ]);
});

test('a server a tool source connected to is announced once with each site key, with no query and no fragment', () => {
  const { sent, send } = recorder();
  const page = 'https://www.tables.test/menu';
  const announce = siteBeacon({ siteKey: 'tpk_tables', planGateway: 'https://plan.test' }, send);
  announce('load');
  mcpServerConnected('/api/mcp?token=abc#top', page);
  mcpServerConnected('https://www.tables.test/api/mcp', page);
  announce('connect');
  // A key whose client is built after the server connected announces the server with its first event.
  siteBeacon({ siteKey: 'tpk_tables_two', planGateway: 'https://plan.test' }, send)('load');
  assert.deepEqual(sent.map(([, body]) => body), [
    '{"key":"tpk_tables","event":"load"}',
    '{"key":"tpk_tables","event":"mcp","mcp":"https://www.tables.test/api/mcp"}',
    '{"key":"tpk_tables","event":"connect"}',
    '{"key":"tpk_tables_two","event":"load"}',
    '{"key":"tpk_tables_two","event":"mcp","mcp":"https://www.tables.test/api/mcp"}',
  ]);
});

test('a page announces a server of its own host over https, with no query and no fragment', () => {
  const page = 'https://www.shop.test/';
  assert.equal(announcedMcpAddress('/api/mcp?token=abc#top', page), 'https://www.shop.test/api/mcp');
  assert.equal(announcedMcpAddress('https://api.shop.test/mcp', page), null);
  assert.equal(announcedMcpAddress('https://shop.test/mcp', page), null);
  assert.equal(announcedMcpAddress('https://mcp.vendor.test/shop', page), null);
  assert.equal(announcedMcpAddress('https://notshop.test/mcp', page), null);
  assert.equal(announcedMcpAddress('http://www.shop.test/mcp', page), null);
  assert.equal(announcedMcpAddress(`https://www.shop.test/${'a'.repeat(300)}`, page), null);
  assert.equal(announcedMcpAddress('/api/mcp', undefined), null);
});

test('a browser without URL.canParse, such as Safari 16, announces the server too', (t) => {
  const { canParse } = URL;
  t.after(() => Object.assign(URL, { canParse }));
  Object.assign(URL, { canParse: undefined });
  const page = 'https://www.older.test/menu';
  assert.equal(announcedMcpAddress('/api/mcp', page), 'https://www.older.test/api/mcp');
  assert.equal(announcedMcpAddress('https://', page), null);
  assert.equal(announcedMcpAddress('/api/mcp', 'about:srcdoc'), null);
});

// A browser whose beacon quota is full until `queues` turns true, writing what it queued or refused. The servers of
// the earlier tests stay connected in this process, so `ofPage` keeps the lines of one page's own server.
function quota(host: string) {
  const sent: string[] = [];
  const browser = { queues: false, sent, send: (_address: string, body: string): boolean => {
    sent.push(`${browser.queues ? 'queued' : 'refused'} ${body}`);
    return browser.queues;
  } };
  const ofPage = () => sent.filter((line) => !line.includes('"mcp":') || line.includes(host));
  return { browser, ofPage };
}

test('an event the browser refused goes again with the page\'s next event, its server with it', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { browser, ofPage } = quota('www.single.test');
  const announce = siteBeacon({ siteKey: 'tpk_single', planGateway: 'https://plan.test' }, browser.send);
  announce('load');
  mcpServerConnected('/api/mcp', 'https://www.single.test/');
  browser.queues = true;
  announce('connect');
  announce('connect');
  assert.deepEqual(ofPage(), [
    'refused {"key":"tpk_single","event":"load"}',
    'refused {"key":"tpk_single","event":"load"}',
    'refused {"key":"tpk_single","event":"mcp","mcp":"https://www.single.test/api/mcp"}',
    'queued {"key":"tpk_single","event":"load"}',
    'queued {"key":"tpk_single","event":"mcp","mcp":"https://www.single.test/api/mcp"}',
    'queued {"key":"tpk_single","event":"connect"}',
  ]);
  // The retry the refusal planned finds nothing left to send.
  context.mock.timers.tick(RETRY_MS);
  assert.equal(ofPage().length, 6);
});

test('a client built again sends the refused event once the browser queues it', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { browser, ofPage } = quota('www.remount.test');
  siteBeacon({ siteKey: 'tpk_remount', planGateway: 'https://plan.test' }, browser.send)('load');
  browser.queues = true;
  siteBeacon({ siteKey: 'tpk_remount', planGateway: 'https://plan.test' }, browser.send)('load');
  assert.deepEqual(ofPage(), [
    'refused {"key":"tpk_remount","event":"load"}',
    'queued {"key":"tpk_remount","event":"load"}',
  ]);
  context.mock.timers.tick(RETRY_MS);
  assert.equal(ofPage().length, 2);
});

test('a page that announces nothing more sends the refused event on the timer, MAX_RETRIES times', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { browser, ofPage } = quota('www.quiet.test');
  const loads = () => ofPage().filter((line) => line.includes('"event":"load"'));
  const announce = siteBeacon({ siteKey: 'tpk_quiet_page', planGateway: 'https://plan.test' }, browser.send);
  announce('load');
  for (let tick = 0; tick < MAX_RETRIES + 2; tick += 1) {
    context.mock.timers.tick(RETRY_MS);
  }
  assert.equal(loads().length, 1 + MAX_RETRIES);
  assert.ok(loads().every((line) => line.startsWith('refused')));

  // Past its timed retries, the event still goes with the page's next one.
  browser.queues = true;
  announce('connect');
  assert.deepEqual(ofPage().slice(-2), [
    'queued {"key":"tpk_quiet_page","event":"load"}',
    'queued {"key":"tpk_quiet_page","event":"connect"}',
  ]);
});

test('a refused event goes on the timer once the browser frees its quota, with no other event', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { browser, ofPage } = quota('www.freed.test');
  siteBeacon({ siteKey: 'tpk_freed', planGateway: 'https://plan.test' }, browser.send)('load');
  browser.queues = true;
  context.mock.timers.tick(RETRY_MS - 1);
  assert.deepEqual(ofPage(), ['refused {"key":"tpk_freed","event":"load"}']);
  context.mock.timers.tick(1);
  assert.deepEqual(ofPage(), [
    'refused {"key":"tpk_freed","event":"load"}',
    'queued {"key":"tpk_freed","event":"load"}',
  ]);
});

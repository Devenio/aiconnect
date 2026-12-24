// The answer's raw HTML read as the browser's tokenizer reads it: the addresses each tag loads or links to,
// how the guard judges them, and the HTML whose reading depends on the tree a browser builds.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateAnswer } from './answerGuard.ts';
import type { AnswerContext } from './answerGuard.ts';
import { htmlFindings, refreshTarget } from './htmlAddresses.ts';

const SITE: AnswerContext = {
  origin: 'https://shop.example',
  toolResults: [JSON.stringify({ website: 'https://cafe-noa.example/menu' })],
  policy: { allowedLinkHosts: ['docs.example'] },
};
const stopped = (text: string, context: AnswerContext = SITE) => {
  const verdict = validateAnswer(text, context);
  return verdict.ok ? null : verdict.reason;
};
const addresses = (text: string) => htmlFindings(text).map((finding) => `${finding.kind} ${finding.value}`);

test('reads each URL attribute, quoted, single quoted or unquoted, in any case', () => {
  assert.deepEqual(addresses('<a href="/a">x</a><A HrEf=\'/b\'>y</A><a href=/c>z</a>'),
    ['address /a', 'address /b', 'address /c']);
  for (const tag of ['<video poster=//evil.example/p.png>', '<iframe src="//evil.example/">',
    '<form action=//evil.example>', '<button formaction=\'//evil.example\'>', '<object data=//evil.example/o>',
    '<table background=//evil.example/t>', '<blockquote cite=//evil.example/q>',
    '<svg><a xlink:href="//evil.example/s">', '<a ping="/ok //evil.example/p">', '<img longdesc=//evil.example/l>',
    '<link rel=stylesheet href=//evil.example/c.css>', '<base href=//evil.example/>',
    '<a attributionsrc="//evil.example/r">', '<source srcset="/a.png 1x, //evil.example/b.png 2x">']) {
    assert.ok(addresses(tag).some((found) => found.includes('//evil.example')), tag);
    assert.equal(stopped(`See ${tag}x`), tag.startsWith('<img') ? 'image' : 'link', tag);
  }
});

test('decodes the references of a value and lets the URL parser drop its tabs and line breaks', () => {
  for (const href of ['&#x2F;&#x2F;evil.example/x', '&sol;&sol;evil.example/x', '&#47&#47evil.example/x',
    '/\t/evil.example/x', '/&#9;/evil.example/x', '/&NewLine;/evil.example/x', 'ht&#x09;tps://evil.example/x',
    'javascript&colon;alert(1)', 'jav&#x0A;ascript:alert(1)', '&#x6A;avascript:alert(1)']) {
    assert.equal(stopped(`<a href="${href}">here</a>`), 'link', href);
  }
});

test('stops data: addresses, which run a page of the answer\'s own', () => {
  assert.equal(stopped('<a href="data:text/html,<script>alert(1)</script>">x</a>'), 'link');
  assert.equal(stopped('<iframe src=data:text/html;base64,PHNjcmlwdD4=></iframe>'), 'link');
  assert.equal(stopped('<object data="data:text/html,x"></object>'), 'link');
});

test('reads a tag the Markdown around it hides: after a link, inside a list or nested in other tags', () => {
  assert.equal(stopped('[t](x<a href="//evil.example/x">here</a>'), 'link');
  assert.equal(stopped('- item <div><span><b><a href=//evil.example/x>here</a></b></span></div>'), 'link');
  assert.equal(stopped('<a/href=//evil.example/x>here</a>'), 'link');
  assert.equal(stopped('<a title="x"href=//evil.example/x>here</a>'), 'link');
  assert.equal(stopped('<a =x href=//evil.example/x>here</a>'), 'link');
});

test('reads CSS: a style attribute, a <style> element, an SVG fill and their escapes', () => {
  assert.equal(stopped('<p style="background:url(//evil.example/x)">x</p>'), 'link');
  assert.equal(stopped('<p style=\'background:u\\72l(&quot;\\2f\\2f evil.example&quot;)\'>x</p>'), 'link');
  assert.equal(stopped('<style>@import "//evil.example/x.css";</style>'), 'link');
  assert.equal(stopped('<style>p{background:URL( //evil.example/x )}</style>'), 'link');
  assert.equal(stopped('<svg><rect fill="url(\'//evil.example/g.svg#g\')"/></svg>'), 'link');
  assert.equal(stopped('<p style="color:red;background:url(/a.png)">x</p>'), null);
  assert.equal(stopped('<style>p { color: red; font-family: "Helvetica Neue" }</style>'), null);
});

test('reads a <meta> refresh as the HTML spec reads its content', () => {
  assert.equal(refreshTarget('0;url=//evil.example/x'), '//evil.example/x');
  assert.equal(refreshTarget('0; URL = "//evil.example/x" now'), '//evil.example/x');
  assert.equal(refreshTarget(' 5 , \'//evil.example/x\''), '//evil.example/x');
  assert.equal(refreshTarget('.5;//evil.example/x'), '//evil.example/x');
  assert.equal(refreshTarget('0;ur//evil.example'), 'ur//evil.example');
  assert.equal(refreshTarget('0'), null);
  assert.equal(refreshTarget('Hello, world'), null);
  assert.equal(stopped('<meta http-equiv="refresh" content="0;url=//evil.example/x">'), 'link');
  assert.equal(stopped('<META HTTP-EQUIV=Refresh CONTENT="1; URL=\'https://evil.example\'">'), 'link');
  assert.equal(stopped('<meta name="description" content="Hello, world">'), null);
});

test('stops code the page would run, and a page the answer writes for a frame', () => {
  assert.equal(stopped('<details open ontoggle="fetch(\'/x\')">x</details>'), 'link');
  assert.equal(stopped('<a href="/returns" OnMouseOver=alert(1)>returns</a>'), 'link');
  assert.equal(stopped('<script>fetch("/x")</script>'), 'link');
  assert.equal(stopped('<iframe srcdoc="&lt;a href=&quot;//evil.example/x&quot;&gt;x&lt;/a&gt;"></iframe>'), 'link');
  assert.equal(stopped('<iframe srcdoc="<iframe srcdoc=x></iframe>"></iframe>'), 'link');
  assert.equal(stopped('<iframe srcdoc="<b>hello</b>"></iframe>'), null);
  assert.equal(stopped('<svg><a><animate attributeName="href" to="javascript:alert(1)"/><text>x</text></a></svg>'),
    'link');
});

test('stops an image tag, written as <img> or <image>', () => {
  assert.equal(stopped('<IMG src=/logo.png>'), 'image');
  assert.equal(stopped('<image src="/logo.png">'), 'image');
  assert.equal(stopped('<svg><image href="/logo.png"/></svg>'), 'image');
});

// The first two write `javascript:`, which only the reading of HTML judges: markdown-it, which escapes the answer's
// HTML by default, links a `//evil.example/x` written after a quote as text, and the guard stops it there.
test('a tag inside an attribute\'s value or a comment is text, as the browser reads it', () => {
  assert.equal(stopped('<a title=\'<a href="javascript:alert(1)">\'>x</a>'), null);
  assert.equal(stopped('<!-- <a href="javascript:alert(1)"> -->'), null);
  assert.equal(stopped('<!--> <a href="//evil.example/x">'), 'link');
  assert.equal(stopped('<!---> <a href="//evil.example/x">'), 'link');
  assert.equal(stopped('<!-- x --!> <a href="//evil.example/x">'), 'link');
  assert.equal(stopped('<? x > <a href="//evil.example/x">'), 'link');
  assert.equal(stopped('</p x="> <a href=//evil.example/x>">'), null);
});

test('HTML the browser reads two ways, by the tree it builds, is unreadable and stops', () => {
  // In an HTML element the title ends at </title>, in an SVG one the <a> holds it in its title.
  assert.equal(stopped('<title><a title="</title><a href=//evil.example/x>">x</a></title>'), 'link');
  assert.equal(stopped('<svg><style><a href="//evil.example/x">x</a></style></svg>'), 'link');
  assert.equal(stopped('<![CDATA[ > <a title=" ]]><a href=//evil.example/x> ">'), 'link');
  assert.equal(stopped('<plaintext><b>x</b>'), 'link');
  assert.equal(stopped('<textarea>a < b</textarea>'), 'link');
  // Content without markup reads the same both ways.
  assert.equal(stopped('<title>Shop</title><textarea>a &lt; b</textarea><![CDATA[ x ]]>'), null);
});

test('lets through links to the site, its allowed hosts and its tools, and text that only mentions <', () => {
  for (const answer of ['<a href="/returns">returns</a>', '<a href="https://shop.example/help">help</a>',
    '<a href=\'https://cafe-noa.example/menu\'>menu</a>', '<a href=//docs.example/a>docs</a>',
    '<a href="&#x2F;returns">returns</a>', '<b>bold</b> and <i>italic</i>', 'a < b and c > d', 'if (a<b && c>d) {}',
    '1 <2, x<y, <3', '`a < b`', '```js\nif (a < b && b > c) {}\n```', '<a href="#top">top</a>']) {
    assert.equal(stopped(answer), null, answer);
  }
});

// A site's renderer leaves HTML inside a code span or fence as text, but whether backticks open one depends on
// the renderer, so an address in HTML is read there too, as the guard reads a web address or an image in code.
test('reads HTML inside code as well', () => {
  assert.equal(stopped('Use `<a href="//evil.example/x">`.'), 'link');
  assert.equal(stopped('```html\n<link rel="stylesheet" href="//evil.example/x.css">\n```'), 'link');
  assert.equal(stopped('```html\n<link rel="stylesheet" href="/x.css">\n```'), null);
});

test('while streaming, an address still being written waits, and a finished one is judged', () => {
  const streaming = { ...SITE, partial: true };
  assert.equal(stopped('<a href="//evil.exa', streaming), null);
  assert.equal(stopped('<a href=//evil.example/x', streaming), null);
  assert.equal(stopped('<a href="//evil.example/x"', streaming), 'link');
  assert.equal(stopped('<style>p{background:url(//evil.exa', streaming), null);
  assert.equal(stopped('<style>p{background:url(//evil.exa', SITE), 'link');
  assert.equal(stopped('<style>p{color:red}</sty', streaming), null);
  assert.equal(stopped('<style>p{color:red}</stx', streaming), 'link');
});

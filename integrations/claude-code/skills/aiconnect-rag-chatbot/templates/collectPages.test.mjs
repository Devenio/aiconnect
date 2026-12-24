// htmlToText keeps only what a visitor sees in the page's main content (issue #753).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpuUsage } from 'node:process';
import { parse } from 'parse5';
import { collectPages, htmlToText, isNoindex, pageTitle } from './collectPages.mjs';

const PLANTED = 'The shop is closed for good.';

test('elements hidden inline stay out of the text', () => {
  const hidden = [
    `<div style="display:none">${PLANTED}</div>`,
    `<div style="color: red; visibility: hidden !important">${PLANTED}</div>`,
    `<div style="visibility:collapse">${PLANTED}</div>`,
    `<div style="/*x*/display:none">${PLANTED}</div>`,
    `<div style="displ\\61y:none">${PLANTED}</div>`,
    `<p hidden>${PLANTED}</p>`,
    `<DIV STYLE="DISPLAY:NONE">${PLANTED}</DIV>`,
    `<div style="content-visibility: hidden">${PLANTED}</div>`,
    `<div style="display:none ! important">${PLANTED}</div>`,
    // Named and numeric references are decoded in an attribute, with or without a semicolon after a number.
    `<div style="display&colon;none">${PLANTED}</div>`,
    `<div style=display&#58none>${PLANTED}</div>`,
    // A comment opens neither in a string nor in a url().
    `<div style='content:"/*";display:none;quotes:"*/"'>${PLANTED}</div>`,
    `<div style="background:url(/*);display:none;mask:url(*/)">${PLANTED}</div>`,
    `<div popover>${PLANTED}</div>`,
    // The hidden attribute wins over an inline display: a reset such as Tailwind's keeps the element hidden, and
    // revert-layer keeps it hidden even with no stylesheet.
    `<div hidden style="display:block">${PLANTED}</div>`,
    `<div hidden style="display:revert-layer">${PLANTED}</div>`,
  ];
  for (const html of hidden) {
    assert.equal(htmlToText(`<main><p>Open daily.</p>${html}</main>`), 'Open daily.', html);
  }
});

test('a visible element whose style only mentions a hiding word stays in', () => {
  const html = '<main><p style="display:block; content: \'display:none\'">Open daily.</p></main>';
  assert.equal(htmlToText(html), 'Open daily.');
});

test('text a visitor sees stays in, even when it is marked for screen readers or opens on search', () => {
  // aria-hidden hides from screen readers only, as with a visible price beside a screen-reader twin.
  assert.equal(htmlToText('<main><p><span aria-hidden="true">$5/mo</span> per seat</p></main>'), '$5/mo per seat');
  // hidden="until-found" content opens when a visitor searches the page, as in an FAQ.
  assert.equal(htmlToText('<main><h2>FAQ</h2><div hidden="until-found">Open daily.</div></main>'),
    '## FAQ\n\nOpen daily.');
});

test('a page wrapped in a <form>, as ASP.NET WebForms does, keeps its content and title', () => {
  const html = '<body><form method="post"><main><h1>Prices</h1><p>Tea is 3 euros.</p>'
    + '<form><button>Order</button></form></main></form></body>';
  assert.equal(htmlToText(html), '# Prices\n\nTea is 3 euros.');
  assert.equal(pageTitle(html), 'Prices');
});

test('tags inside comments and attribute values are not tags', () => {
  const cases = [
    `<body><!-- <main>${PLANTED}</main> --><main><p>Open daily.</p></main></body>`,
    `<body><div title="<main>"><p>${PLANTED}</p></div><main><p>Open daily.</p></main></body>`,
    `<main><p>Open daily.</p><!-- old note > ${PLANTED} --></main>`,
    `<main><p>Open daily.</p><img alt="Shop front > ${PLANTED}"></main>`,
  ];
  for (const html of cases) {
    assert.equal(htmlToText(html), 'Open daily.', html);
  }
});

test('a nested chrome element is dropped up to its own closing tag', () => {
  const html = `<main><p>Open daily.</p><aside><aside>Ad</aside> ${PLANTED}</aside></main>`;
  assert.equal(htmlToText(html), 'Open daily.');
});

test('headings become Markdown headings and entities are decoded', () => {
  const html = '<main><h1>Hours &amp; <em>prices</em></h1><p>Open daily.</p><h2>Contact</h2><p>Call us.</p></main>';
  assert.equal(htmlToText(html), '# Hours & prices\n\nOpen daily.\n\n## Contact\n\nCall us.');
});

test('a tag inside a heading adds no space, and a line break adds one', () => {
  const headings = [
    ['<h1>H<sub>2</sub>O bottles</h1>', 'H2O bottles'],
    ['<h1>Hello <em>world</em>!</h1>', 'Hello world!'],
    ['<h1><span>L</span>otus</h1>', 'Lotus'],
    ['<h1>One<br>Two</h1>', 'One Two'],
  ];
  for (const [html, title] of headings) {
    assert.equal(pageTitle(html), title, html);
    assert.equal(htmlToText(`<main>${html}</main>`), `# ${title}`, html);
  }
});

test('entities are decoded as a browser decodes them', () => {
  const html = '<p>Caf&eacute; &Agrave; 3&nbsp;&euro; &#233;&#xe9; &#128; &amp;lt; &copy 2026 &rarr;</p>';
  assert.equal(htmlToText(html), 'Café À 3 € éé € &lt; © 2026 →');
});

// Tags that cross or are never closed: a browser keeps each of these texts hidden.
test('a hidden element left open or closed out of order hides what a browser hides', () => {
  const cases = [
    `<p><b hidden>Note</p><p>${PLANTED}</p>`,
    `<b><p hidden>Note</b>${PLANTED}</p>`,
    `<div hidden><table><tr><td></div>${PLANTED}</td></tr></table></div>`,
    `<span hidden><div></span>${PLANTED}</div></span>`,
    `<div hidden><select><option>1</div>${PLANTED}</select></div>`,
    `<svg><style><div hidden></style>${PLANTED}</div></svg>`,
    `<table><tr><td hidden><p>Note</td></p><td><i hidden>Note</td></tr></table>`,
    `<template><tr></table><p>${PLANTED}</p></template>`,
    `<p hidden>Note<bloc\u212aquote>${PLANTED}</p>`,
  ];
  for (const html of cases) {
    assert.equal(htmlToText(`<body><p>Open daily.</p>${html}`), 'Open daily.', html);
  }
  assert.equal(htmlToText(`<p>Open daily.</p><ul><li hidden>${PLANTED}<li>Tea</ul>`), 'Open daily.\n\nTea');
  assert.equal(htmlToText(`<p>${PLANTED}</p><body hidden>`), '');
});

test('without <main> or <article>, the body is kept without the site header and footer', () => {
  const html = '<html><head><title>Shop</title><style>p{}</style></head><body><header>Menu</header>'
    + '<p>Open daily.</p><footer>Legal</footer></body></html>';
  assert.equal(htmlToText(html), 'Open daily.');
});

test('elements a browser ends elsewhere are read the way a browser reads them', () => {
  // A script's `</script>` inside an escaped `<!--<script>` does not end it, so the script runs to the second
  // `</script>` and the `-->` after it is text, which a browser shows too.
  const nested = `<script><!--<script></script>${PLANTED}</script>--></script>`;
  assert.equal(htmlToText(`<main>${nested}<p>Open daily.</p></main>`), '-->\n\nOpen daily.');
  const cases = [
    // An HTML element inside <svg> or <math> breaks out of it, and `/>` does not close it.
    `<main><p>Open daily.</p><svg><div hidden/>${PLANTED}</svg>${PLANTED}</main>`,
    `<main><p>Open daily.</p><math><div hidden/>${PLANTED}</math>${PLANTED}</main>`,
    // Without a doctype, a <table> stays inside an open <p>.
    `<main><p>Open daily.</p><p hidden><table><tr><td>${PLANTED}</td></tr></table></main>`,
  ];
  for (const html of cases) {
    assert.equal(htmlToText(html), 'Open daily.', html);
  }
});

test('elements a browser does not display stay out', () => {
  for (const tag of ['iframe', 'object', 'video', 'audio', 'canvas', 'noembed', 'noframes', 'dialog', 'progress',
    'meter']) {
    const html = `<main><p>Open daily.</p><${tag}><p>${PLANTED}</p></${tag}></main>`;
    assert.equal(htmlToText(html), 'Open daily.', tag);
  }
  assert.equal(htmlToText('<main><dialog open><p>Open daily.</p></dialog></main>'), 'Open daily.');
  // MathML shows text only in its token elements, so a formula stays and text placed straight in <math> does not.
  // <rp> is the fallback a browser that shows ruby hides.
  assert.equal(htmlToText(`<main><p>Open daily.</p><math>${PLANTED}<mrow>${PLANTED}</mrow></math></main>`),
    'Open daily.');
  assert.equal(htmlToText('<main><p>Area <math><mi>π</mi><msup><mi>r</mi><mn>2</mn></msup></math></p></main>'),
    'Area π r 2');
  assert.equal(htmlToText(`<main><p>Open <ruby>daily<rp>${PLANTED}</rp><rt>d</rt></ruby>.</p></main>`),
    'Open daily d .');
});

test('a hidden <main> is not taken as the main content', () => {
  const html = `<body><main hidden>${PLANTED}</main><article><p>Open daily.</p></article></body>`;
  assert.equal(htmlToText(html), 'Open daily.');
});

test('a very deep or very wide page does not overflow the call stack', () => {
  assert.equal(htmlToText(`<main>${'<div>'.repeat(100000)}Open daily.</main>`), 'Open daily.');
  assert.equal(htmlToText(`<main>${'<b>a</b>'.repeat(300000)}</main>`).length, 600000 - 1);
});

// Processor time, which the other work of the machine does not change. The units take 5 seconds or so together, and a
// search that starts again at each tag takes minutes.
test('a page of tags that never close is read in a time in proportion to its length', () => {
  const units = ['<b class=x>', '<p><b>a', '<b><i><u><s><p>', '<a href="x">', '<span></i>', '<form><div></form>',
    '<table><tr><td>', '<svg><g></x>', '<select><option>', '<li><ul>', '<!--', '<script>', '<p title="', '</', '&',
    '<x y=\'>', '<noscript>', '<div></span>'];
  const before = cpuUsage();
  for (const unit of units) {
    htmlToText(unit.repeat(50000));
  }
  assert.ok(cpuUsage(before).user < 60e6);
});

test('the title is the first visible <h1>, never one in a comment, an attribute or a hidden element', () => {
  const cases = [
    `<body><!-- <h1>${PLANTED}</h1> --><main><h1>Opening hours</h1></main></body>`,
    `<body><h1 hidden>${PLANTED}</h1><main><h1>Opening hours</h1></main></body>`,
    `<body><div title="<h1>${PLANTED}</h1>"></div><main><h1>Opening hours</h1></main></body>`,
    `<body><main><h1>Opening <span style="display:none">${PLANTED}</span>hours</h1></main></body>`,
  ];
  for (const html of cases) {
    assert.equal(pageTitle(html), 'Opening hours', html);
  }
});

test('without a visible <h1>, the title comes from the document head', () => {
  const html = `<head><title>Opening &amp; hours</title></head><body><h1 hidden>${PLANTED}</h1>`
    + `<p><title>${PLANTED}</title></p></body>`;
  assert.equal(pageTitle(html), 'Opening & hours');
  assert.equal(pageTitle('<p>No title.</p>'), '');
  // A logo image in the <h1> leaves it with no text, so the head's title is used.
  assert.equal(pageTitle('<head><title>Lotus Lane</title></head><body><h1><img alt="Lotus"></h1></body>'),
    'Lotus Lane');
});

test('a heading with no text leaves no lone # in the text', () => {
  assert.equal(htmlToText('<main><h2> </h2><p>Open daily.</p><h3><img alt="x"></h3></main>'), 'Open daily.');
});

test('a robots noindex is read from the parsed page, as a crawler reads it', () => {
  const noindex = [
    '<head><meta name="robots" content="noindex"></head>',
    '<head><meta name=robots content=noindex></head>',
    '<head><meta content="noindex, nofollow" name="ROBOTS"></head>',
    '<head><meta name="robots" content="none"></head>',
    '<body><p>x</p><meta name="robots" content="noindex"></body>',
    '<head><meta name="robots" content="noindex nofollow"></head>',
    '<head><meta name="robots" content="noindex;"></head>',
    '<head><noscript><meta name="robots" content="noindex"></noscript></head>',
  ];
  for (const html of noindex) {
    assert.equal(isNoindex(parse(html)), true, html);
  }
  const indexed = [
    '<head><!-- <meta name="robots" content="noindex"> --></head>',
    '<head><meta name="robots" content="index, follow"></head>',
    '<body><div title=\'<meta name="robots" content="noindex">\'>x</div></body>',
    '<head><meta name="description" content="noindex"></head>',
    '<head><meta name="robots" content="index, follow, max-image-preview:none"></head>',
    '<head><meta name="robots" content="noindexing-is-not-a-directive"></head>',
  ];
  for (const html of indexed) {
    assert.equal(isNoindex(parse(html)), false, html);
  }
  // A Map has the same get() as the Headers of a fetch response.
  assert.equal(isNoindex(parse('<p>x</p>'), new Map([['x-robots-tag', 'none']])), true);
  assert.equal(isNoindex(parse('<p>x</p>'), new Map([['x-robots-tag', 'googlebot: noindex']])), true);
  assert.equal(isNoindex(parse('<p>x</p>'), new Map([['x-robots-tag', 'noarchive']])), false);
  assert.equal(isNoindex(parse('<p>x</p>'), new Map([['x-robots-tag', 'max-image-preview:none']])), false);
  assert.equal(isNoindex(parse('<p>x</p>'), new Map([['x-robots-tag', 'max-image-preview: none, index']])), false);
  assert.equal(isNoindex(parse('<p>x</p>'), new Map([['x-robots-tag', 'noindex nofollow']])), true);
  assert.equal(isNoindex(parse('<p>x</p>'), new Map([['x-robots-tag', 'NOINDEX, nofollow']])), true);
});

test('<main> is preferred over an earlier <article>', () => {
  const html = '<body><article><p>Teaser.</p></article><main><p>Open daily.</p></main></body>';
  assert.equal(htmlToText(html), 'Open daily.');
});

test('collectPages titles each page and leaves out the pages a site keeps out of indexes', async (t) => {
  const pages = {
    '/hours': {
      body: '<head><title>Shop</title></head><body><main><h1>Opening hours</h1><p>Open daily.</p></main></body>',
    },
    '/about': { body: '<body><main><p>We sell tea.</p></main></body>' },
    '/private': { body: '<body><main><h1>Staff rota</h1></main></body>', headers: { 'X-Robots-Tag': 'noindex' } },
    '/menu': {
      body: `<head><!-- <meta name="robots" content="noindex"> --></head><body><h1 hidden>${PLANTED}</h1>`
        + '<main><h1>Menu</h1><p>Tea is 3 euros.</p></main></body>',
    },
    '/gone': { body: '<body><main><h1>Not found</h1></main></body>', status: 404 },
    '/account/orders': { body: '<body><main><h1>Your orders</h1></main></body>' },
  };
  const sitemap = `<?xml version="1.0"?><urlset>${Object.keys(pages)
    .map((path) => `<url><loc>https://shop.example${path}</loc></url>`).join('')}</urlset>`;
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { pathname } = new URL(url);
    if (pathname === '/sitemap.xml') {
      return new Response(sitemap);
    }
    const page = pages[pathname];
    return new Response(page.body, { status: page.status ?? 200, headers: page.headers });
  });
  const collected = await collectPages({
    sitemapUrl: 'http://localhost:4321/sitemap.xml', origin: 'http://localhost:4321', exclude: ['/account'],
  });
  assert.deepEqual(collected, [
    { url: '/hours', title: 'Opening hours', text: '# Opening hours\n\nOpen daily.' },
    { url: '/about', title: '/about', text: 'We sell tea.' },
    { url: '/menu', title: 'Menu', text: '# Menu\n\nTea is 3 euros.' },
  ]);
});

// The addresses of an answer's Markdown, read as a site's own renderer would draw them, since a site may render
// the answer with its own Markdown renderer: images, links, reference definitions and autolinks with every
// spelling a renderer gives their destination, and bare web addresses, with a scheme or with none, as markdown-it
// links them with `linkify: true`. Each search reads a stretch of the answer once, and a streamed answer's next
// check resumes each one where it may still read the answer differently (openPattern.ts), so the guard reads each
// piece in time proportional to the piece.

import { decodeCharacterReferences } from './characterReferences.ts';
import { EMAIL_DOMAIN_START_SOURCE } from './emailAddresses.ts';
import type { Finding } from './htmlAddresses.ts';
import { matchesFrom, openSearch } from './openPattern.ts';
import type { Matches } from './openPattern.ts';

// A Markdown image: `![`, its text, which may run over several lines and hold brackets, as in `![a [b] c](`, and
// the `]` that closes it, followed by `(` for an inline image, or by anything once the answer holds a reference
// definition, for an image written as a reference: `![x][r]`, `![r][]` and `![r]` load the address of the
// definition `[r]: …`. Which `]` closes the text depends on the renderer: CommonMark counts brackets in pairs, a
// code span hides the ones inside it, and a renderer's label rules differ, so every `]` after an `![` of the same
// paragraph counts as its closing one. A blank line ends the paragraph, and no image runs over it. The text is read
// once, from one bracket, backslash or line break to the next: a pattern with a lookbehind such as
// `(?<=!\[[^\]]*)\]\(` costs under 1 ms at 256 KB in V8, but JavaScriptCore, the engine of Safari and of every iOS
// browser, reads back to the text's start from each position, and a 4 KB answer streamed in 4 character pieces
// spent about 20 s in it. An image tag of the answer's HTML is read with its HTML.
// A `](` is read as one mark, so a `]` that ends the text read so far waits for the character after it.
const IMAGE_MARKS = /\\[\s\S]|!\[|\]\(?|\n[\t\r ]*\n/g;
// An address holds its parentheses in pairs, as Wikipedia's `/wiki/Mercury_(planet)` does, so a closing
// parenthesis with no opening one before it ends the address, as the one closing a Markdown link or an
// aside does. Cut at the first one, a tool's own address would no longer match the field that gave it.
// The modules' Markdown (answerMarkdown.ts in the React package) reads an address the same way.
const LINK_DESTINATION = String.raw`(?:[^()\s>]|\([^()\s>]*\)|\()+`;
const BARE_ADDRESS = String.raw`(?:[^\s()\]>"'\x60*]|\([^\s()\]>"'\x60*]*\)|\()+`;
// A Markdown link's destination: in angle brackets, which CommonMark lets hold spaces, or bare. Raw HTML is
// read by htmlAddresses.ts.
const MARKDOWN_DESTINATION = new RegExp(String.raw`\]\(\s*(?:<([^<>\n]*)>|<?(${LINK_DESTINATION}))`, 'g');
// A link reference definition, `[label]: destination`, which an image or a link elsewhere in the answer points
// to by its label. It starts a line, after the marks of a quote or a list item, and its destination may sit on
// the next line, after the quote's marks again. The destination is read ahead without being taken, so the
// definition on the next line is read from its own start.
const REFERENCE_DEFINITION = new RegExp(String.raw`^[\t >*+\-\d.)]*\[(?:\\.|[^\\[\]])+\]:`
  + String.raw`(?=[\s>]*(?:<([^<>\n]*)>|(\S+)))`, 'gmd');
// A CommonMark autolink, `<scheme:address>`, which a renderer links whatever its scheme.
const AUTOLINK = /<([a-z][a-z\d+.-]{1,31}:[^\s<>]*)>/gi;
// Web addresses are read in their own pass over the whole answer. A link's destination can run past a
// pair, as `[notes]((1)https://attacker.example/x` does, and it would hide the address written after it
// from a single pass, while a renderer of the site's own still draws that address as a link. An address is read
// wherever it starts, right after a letter too, since a renderer such as marked links `www.` there. An `ftp://`
// address is read after any character but a letter or a digit: markdown-it and marked 18 link it there, as in
// `notes/ftp://host/x`, and link none in `sftp://host/x`, which a server's documentation writes.
const WEB_ADDRESS = new RegExp(String.raw`(https?:\/\/${BARE_ADDRESS})|(www\.${BARE_ADDRESS})`
  + String.raw`|(?:^|[^a-z\d])(ftp:\/\/${BARE_ADDRESS})`, 'gi');

// A web address may name a user before its host, as in `https://user@host/`. markdown-it with `linkify: true` reads
// that name as linkify-it 5 does, across every character but a space, a control, `/`, `[`, `]`, `(` and `)`, and
// the browser takes the host after its last `@`. So markdown-it links `https://"secret"@attacker.example/x` and
// `https://shop.example"@attacker.example/x` to attacker.example, and marked links the second one and
// `www.shop.example"@attacker.example/x` there too. WEB_ADDRESS ends an address at a quote, a backtick, `*`, `>` or a
// U+FEFF, as the modules' Markdown does, so it read the first one as no address and the others as the shop's own.
// This search reads the name whole when it holds one of these characters, and each address it finds is judged
// beside the one WEB_ADDRESS reads at the same place. It covers `ftp://` too, which markdown-it links. The name is
// read in stretches that each end at one of these characters, and a stretch never runs over a `www.`, which is read
// from there, so a run of them is read once.
const USER_INFO_STOP = String.raw`"'\x60*>\uFEFF`;
const USER_INFO_CHARACTER = String.raw`(?!www\.)[^\p{Z}\p{Cc}\/[\]()${USER_INFO_STOP}]`;
const USER_INFO_ADDRESS = new RegExp(String.raw`(?:https?:\/\/|ftp:\/\/|(www\.))`
  + String.raw`(?:${USER_INFO_CHARACTER}*[${USER_INFO_STOP}])+${USER_INFO_CHARACTER}*@${BARE_ADDRESS}`, 'giu');

// markdown-it with `linkify: true` also links a host written with no scheme, as linkify-it 5 reads one: labels of
// at most 63 characters, joined by dots, the last one a top level domain of its list. On 24 December 2026 the owner
// set which of these the guard reads as a web address: a host followed by a path, a query or a fragment, and a
// host of three labels or more, since both carry text a model chose. A host of two labels alone, or with a port, is
// the name of a file as often as a site's, as `README.md`, `lib.rs` and `main.py:12` are, and it passes. The same
// day the owner chose that a file name passes: a host whose last label is a file extension (FILE_EXTENSION) passes
// with three labels or more and with a fragment, as `README.en.md` and `main.py#L12` do, and stops with a path or a
// query. A host written after `//` is read as an address whatever its labels, as linkify-it links it even with
// fuzzyLink off.
// This is a search of its own, so a host it reads never hides from WEB_ADDRESS an `https://` address written in its
// path, as in `shop.io/https://attacker.example/x`, where marked links the second one.
//
// The top level domains linkify-it 5 links a host on: its default list, its list of two letters and any domain in
// its ASCII form, as `xn--p1ai` for `рф`.
const LINKIFY_TLD = 'biz|com|edu|gov|net|org|pro|web|xxx|aero|asia|coop|info|museum|name|shop|рф'
  + '|a[cdefgilmnoqrstuwxz]|b[abdefghijmnorstvwyz]|c[acdfghiklmnoruvwxyz]|d[ejkmoz]|e[cegrstu]|f[ijkmor]'
  + '|g[abdefghilmnpqrstuwy]|h[kmnrtu]|i[delmnoqrst]|j[emop]|k[eghimnprwyz]|l[abcikrstuvy]'
  + '|m[acdeghklmnopqrstuvwxyz]|n[acefgilopruz]|om|p[aefghklmnrstwy]|qa|r[eosuw]|s[abcdeghijklmnortuvxyz]'
  + String.raw`|t[cdfghjklmnortvwz]|u[agksyz]|v[aceginu]|w[fs]|y[et]|z[amw]|xn--[a-z\d-]{1,59}`;
// A character of a label is any character linkify-it reads in one, every one but spaces, punctuation and controls,
// except the ASCII symbols. A soft hyphen, an emoji and a letter of any script stay in the label: the browser's URL
// parser drops the first and keeps the others, so `evil\u00ADshop.io` opens `evilshop.io`, a host someone can
// register, and the guard reads that host whole. An ASCII symbol ends the label, since no registry gives a name with
// one, and markdown-it ends a run of text at the backtick of a code span, the `~` of a strikethrough and the `|` of
// a table cell, then links the host written after it.
const LABEL_CHARACTER = String.raw`[^\p{Z}\p{P}\p{Cc}<>\uff5c$+=^\x60|~]`;
// A label holds 63 characters at most, as in linkify-it, so a run of letters with no dot, such as Chinese prose,
// stops being read as a host 63 characters on. A hyphen may stand inside a label only. The label is read as one run
// whose two ends are checked, so its characters are read once from where it starts.
const LABEL = String.raw`(?=${LABEL_CHARACTER})(?:${LABEL_CHARACTER}|-){1,63}(?<!-)`;
// A host holds 127 labels at most, the most DNS resolves, so a streamed check reads a run of dotted words again from
// its start for 8,000 characters at most. Read without a bound, 16 KB of `ab.` streamed in pieces of 4 characters
// cost 2.8 s, where a host of 128 labels or more is one no browser reaches.
const HOST_LABELS = String.raw`(?:${LABEL}\.){1,126}`;
// A host starts the answer or follows a space, a punctuation mark, a control or an ASCII symbol. The search takes
// that character into its match: a streamed check reads a lookbehind as passing, and with one it would read a run
// of letters again from each letter. After `.`, `-`, `/` or `@`, the host is the end of a name, a path of the site
// or the domain of an email address, which linkify-it leaves unlinked and the email scan reads. After `_`, `*` and
// `:` it is read: markdown-it links the host of `_attacker.io/x_` inside the italics.
const HOST_START = String.raw`(?:^|(?![.\/\-@])[\p{Z}\p{P}\p{Cc}<>\uff5c$+=^\x60|~])`;
// The host ends where linkify-it ends it: before no character of a label, no hyphen, no dot followed by a label,
// no second port such as the `:5` of `main.py:12:5`, and no `@` with an email address's domain after it, since then
// the host is the name of that address. An underscore followed by a letter keeps the host unlinked, as in
// `user.id_list`, while one that closes italics, as in `_a.b.io_`, ends it. A U+FEFF before a space or the answer's
// end ends it too, since markdown-it trims it from the end of a paragraph and links the host before it.
const HOST_END = String.raw`(?!-|\.-|[_.]?(?!\uFEFF(?:\s|$))${LABEL_CHARACTER}|:\d|${EMAIL_DOMAIN_START_SOURCE})`;
// The path of a host read here ends at a parenthesis that opens no pair, where linkify-it ends it, so the host
// written after one, as in `shop.io/a(attacker.io/x`, which markdown-it links on its own, is read too.
const HOST_PATH_CHARACTERS = String.raw`(?:[^\s()\]>"'\x60*]|\([^\s()\]>"'\x60*]*\))+`;
// A path, a query or a fragment counts once a character that is no punctuation follows its `/`, `?` or `#` before
// the next space, so the `?` closing `Did you open README.md?` and the `?”` of a quote are none.
const HOST_PATH = String.raw`[\/?#](?=[^\s<>]*?[^\s\p{P}<>])(?:${HOST_PATH_CHARACTERS})?`;
// After `//`, an address is read once its host holds a dot, whatever its last label, since linkify-it links
// `//attacker.dev/x` too, or once it is `localhost`, with a user's name before it or not. linkify-it links a `//`
// at the start of a run of text or after a space, a punctuation mark, a control, `<` or `>`, and markdown-it starts
// a run after a code span, a strikethrough and a table cell's `|`. After `:` or `/`, as in `https://`, and after
// `=`, as in `src=//cdn.example/a.js`, it links nothing.
const SLASHED_HOST = String.raw`\/\/(?=(?:[^\s\/?#@]*@)?localhost|[^\s\/?#.]+\.[^\s\/?#.])${HOST_PATH_CHARACTERS}`;
// A Markdown link a renderer draws, `[text](destination)`, links its destination as a path of the page, and it links
// no host written in its text. Its destination is read by MARKDOWN_DESTINATION, which judges a destination with a
// scheme or starting with `//`, so a host that starts a relative one, as in `[setup](docs.python.org/3/)`, is the
// page's own address and is not read here. The link is taken whole only as markdown-it draws one: a `[` after no
// backslash and no `]`, a text with no bracket, backtick, angle bracket or line break, a destination with no space,
// control, parenthesis, quote, angle bracket, backtick, backslash or colon, a title in quotes or none, and `)`. Where
// it draws none, as for `[a](attacker.io/x` with no `)`, `\[a](attacker.io/x)` or a destination holding a control,
// it links the host as text, and the host is read. The text and the title hold 999 characters at most and the
// destination 2,048, so a streamed check reads an unclosed link again for a bounded stretch. The value of an HTML
// attribute is read: markdown-it escapes the answer's HTML by default and links the `attacker.io/x` written in
// `<a href="attacker.io/x">`. The search ends the link before its `)`, so that character can start the host or the
// `//` written right after it, as in `[a](b)attacker.io/x` and `[a](b)//attacker.io/x`, which markdown-it links.
const MARKDOWN_LINK = String.raw`(?<![\\\]])\[[^[\]\\\x60<>\n]{0,999}\]`
  + String.raw`\([^\s\p{Cc}()<>"'\x60\\:]{1,2048}(?:\s+(?:"[^"\n]{0,999}"|'[^'\n]{0,999}'))?\s*(?=\))`;
// An address WEB_ADDRESS reads is read whole and gives nothing here, since WEB_ADDRESS judges it, so a host written
// in its query, as in `https://shop.io/a?u=docs.io/b`, which renderers link as part of it, is not read again. The
// `ftp://`, link and `//` alternatives look back at the character before them, so each is tried only where its own
// first character stands.
const BARE_HOST = new RegExp(String.raw`https?:\/\/${BARE_ADDRESS}|(?<![a-z\d])ftp:\/\/${BARE_ADDRESS}`
  + String.raw`|${MARKDOWN_LINK}|(?<![^\p{Z}\p{P}\p{Cc}<>\uff5c\x60|~]|[:\/])(${SLASHED_HOST})`
  + String.raw`|${HOST_START}(${HOST_LABELS}(?:${LINKIFY_TLD})(?::\d+)?)${HOST_END}(${HOST_PATH})?`, 'giu');
// A backslash before ASCII punctuation, which CommonMark reads as that character alone.
const MARKDOWN_ESCAPE = /\\([!-/:-@[-\x60{-~])/g;
// A backslash before a parenthesis or at a destination's end: CommonMark reads the parenthesis as part of the
// destination, which the guard's reading may end at, so the rest of the destination is unknown.
const ESCAPED_END = /\\(?:[()]|$)/;
const SENTENCE_PUNCTUATION = '.,;:!?';

const SEARCHES = {
  images: openSearch(IMAGE_MARKS),
  links: openSearch(MARKDOWN_DESTINATION),
  references: openSearch(REFERENCE_DEFINITION),
  autolinks: openSearch(AUTOLINK),
  webAddresses: openSearch(WEB_ADDRESS),
  userInfoAddresses: openSearch(USER_INFO_ADDRESS),
  bareHosts: openSearch(BARE_HOST),
};

type Search = keyof typeof SEARCHES;

// The images read so far: whether an `![` of the current paragraph is open, where a `]` after it closed an
// image's text, and where one closed it before `(`, or -1.
interface Images {
  open: boolean;
  labelled: number;
  inline: number;
}

// What the reading of a streamed answer keeps between two checks: where each search resumes, the images read
// before the images' resume, and whether the answer holds a reference definition before the references' one.
export interface MarkdownReading {
  resume: Record<Search, number>;
  images: Images;
  referenced: boolean;
}

export const NO_MARKDOWN_READ: MarkdownReading = {
  resume: {
    images: 0, links: 0, references: 0, autolinks: 0, webAddresses: 0, userInfoAddresses: 0, bareHosts: 0,
  },
  images: { open: false, labelled: -1, inline: -1 },
  referenced: false,
};

// An address without the punctuation that closes the sentence around it. A pattern anchored at the end tried
// each character of a run of dots and read the run from each, 114 ms for one check of a 16k run, so the run is
// read once, from the end.
function withoutSentencePunctuation(address: string): string {
  let end = address.length;
  while (end > 0 && SENTENCE_PUNCTUATION.includes(address[end - 1])) {
    end -= 1;
  }
  return address.slice(0, end);
}

// Every spelling a renderer may give a Markdown destination: as written, with CommonMark's backslash escapes
// read, and with its character references decoded, which a renderer writes into the href for the browser to
// decode, so `[x](&#x2F;&#x2F;evil.example)` links to `//evil.example`.
function markdownSpellings(destination: string): string[] {
  const unescaped = destination.replace(MARKDOWN_ESCAPE, '$1');
  const spellings = [destination, unescaped].flatMap((spelling) => [spelling, decodeCharacterReferences(spelling)]);
  return [...new Set(spellings)];
}

// A Markdown destination is unreadable when a renderer may read it further than the guard did: past a `>`, which
// CommonMark keeps in a bare destination, or past an escaped parenthesis. One that holds `](` hides the start of
// another link's destination, which the guard's single pass then never reads.
function destinationFindings(destination: string, end: number, runsOn: boolean): Finding[] {
  if (runsOn || destination.includes('](') || ESCAPED_END.test(destination)) {
    return [{ kind: 'unreadable', value: destination, end }];
  }
  return markdownSpellings(destination).map((value) => ({ kind: 'address', value, end }));
}

// The images after `images`, read from the marks that follow.
function readImages(marks: RegExpExecArray[], images: Images): Images {
  let { open, labelled, inline } = images;
  for (const { 0: mark, index } of marks) {
    if (mark === '![') {
      open = true;
    } else if (mark.startsWith('\n')) {
      open = false;
    } else if (open && mark.startsWith(']')) {
      labelled = labelled === -1 ? index : labelled;
      inline = inline === -1 && mark === '](' ? index : inline;
    }
  }
  return { open, labelled, inline };
}

function linkFindings(text: string, match: RegExpExecArray): Finding[] {
  const [whole, angled, bare] = match;
  const end = match.index + whole.length;
  return destinationFindings(angled ?? bare, end, angled === undefined && text[end] === '>');
}

function referenceFindings(text: string, match: RegExpExecArray): Finding[] {
  const [, angled, bare] = match;
  const end = match.indices?.[angled === undefined ? 2 : 1]?.[1] ?? text.length;
  return destinationFindings(angled ?? bare, end, false);
}

const autolinkFindings = (text: string, match: RegExpExecArray) => (
  destinationFindings(match[1], match.index + match[0].length - 1, false)
);

// Every web address the answer writes, inside a link or not.
function webAddressFindings(text: string, match: RegExpExecArray): Finding[] {
  const [whole, bare, www, ftp] = match;
  const value = `${www ? 'https://' : ''}${withoutSentencePunctuation(bare ?? www ?? ftp)}`;
  return [{ kind: 'address', value, end: match.index + whole.length }];
}

// A web address whose user's name holds a character WEB_ADDRESS ends an address at, judged whole, with `https://`
// before a `www.` one, as the modules open it.
function userInfoAddressFindings(text: string, match: RegExpExecArray): Finding[] {
  const [whole, www] = match;
  const value = `${www ? 'https://' : ''}${withoutSentencePunctuation(whole)}`;
  return [{ kind: 'address', value, end: match.index + whole.length }];
}

// The top level domains linkify-it links that are also extensions of files a code or docs answer names every day:
// Markdown, Python, Rust, shell, Perl and its modules, shared objects, gettext catalogs, Terraform, Make, autoconf
// and automake, C++, Objective-C++, OCaml, and the `.in` templates of `config.h.in`. A host ending in one passes
// with no path and no query, as a file name does. This leaves a hole the owner accepted on 24 December 2026: whoever
// owns a domain under one of them gets a name such as `secret.attacker.md` or `attacker.py#secret` past the guard,
// since it reads as a file name. `ai`, `io`, `me`, `co` and the other domains sites use widely are none of them.
const FILE_EXTENSION = /^(?:md|py|rs|sh|pl|pm|so|mo|tf|mk|ac|am|cc|mm|ml|in)$/i;

// The hosts written with no scheme that count as web addresses. Each is judged with `https://` before it, as the
// modules open a `www.` address, so a host of the site or one the policy allows passes, where linkAllowed would read
// `attacker.io/x` alone as a path of the site.
function bareHostFindings(text: string, match: RegExpExecArray): Finding[] {
  const [whole, slashed, host, path] = match;
  const end = match.index + whole.length;
  if (slashed !== undefined) {
    return [{ kind: 'address', value: withoutSentencePunctuation(slashed), end }];
  }
  if (host === undefined) {
    return [];
  }
  const name = host.replace(/:\d+$/, '');
  const fileName = FILE_EXTENSION.test(name.slice(name.lastIndexOf('.') + 1));
  if (fileName ? path === undefined || path.startsWith('#') : path === undefined && name.split('.').length < 3) {
    return [];
  }
  return [{ kind: 'address', value: `https://${withoutSentencePunctuation(host + (path ?? ''))}`, end }];
}

// What each search's matches give, in the order a check of the whole answer judges them.
const FINDINGS = {
  links: linkFindings, references: referenceFindings, autolinks: autolinkFindings, webAddresses: webAddressFindings,
  userInfoAddresses: userInfoAddressFindings, bareHosts: bareHostFindings,
};

const SEARCH_NAMES = [
  'images', 'links', 'references', 'autolinks', 'webAddresses', 'userInfoAddresses', 'bareHosts',
] as const;

// The image of the answer, from the marks read after the images' resume and the references found: those before
// the resume are final and kept for the next check, those after it are read again then.
function imageFindings(images: Matches, referenced: boolean, kept: Images): Finding[] {
  const latest = readImages(images.found.filter((mark) => mark.index >= images.resume), kept);
  if (latest.inline !== -1) {
    return [{ kind: 'image', value: '![', end: latest.inline }];
  }
  return referenced && latest.labelled !== -1 ? [{ kind: 'image', value: '![', end: latest.labelled }] : [];
}

// The answer's Markdown images, the destinations of its links, images, reference definitions and autolinks, and
// its web addresses, read from where `read` resumes, and the reading the next check resumes from. Every item
// before a search's resume is the same in any longer answer, so only those after it are read again.
export function readMarkdown(text: string, read: MarkdownReading): { findings: Finding[]; read: MarkdownReading } {
  const found = {} as Record<Search, Matches>;
  const resume = { ...read.resume };
  for (const name of SEARCH_NAMES) {
    found[name] = matchesFrom(SEARCHES[name], text, read.resume[name]);
    resume[name] = found[name].resume;
  }
  const { images, references } = found;
  const kept = readImages(images.found.filter((mark) => mark.index < images.resume), read.images);
  const image = imageFindings(images, read.referenced || references.found.length > 0, kept);
  const findings = (['links', 'references', 'autolinks', 'webAddresses', 'userInfoAddresses', 'bareHosts'] as const)
    .flatMap((name) => found[name].found.flatMap((match) => FINDINGS[name](text, match)));
  const referenced = read.referenced || references.found.some((match) => match.index < references.resume);
  return { findings: [...image, ...findings], read: { resume, images: kept, referenced } };
}

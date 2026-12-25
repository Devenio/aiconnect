// This file decides whether an answer may link to an address or give an email address. An answer may link to a page
// of the site, to a page of a host the policy allows, or to an address the site's tools returned as a whole field of
// their results, compared as the browser resolves it. It may give an email address the visitor typed, the policy
// lists or a tool returned. The guard reads every address with the URL parser, which resolves it as the browser does
// on a click.

import type { AnswerContext } from './answerGuard.ts';
import { WHOLE_EMAIL, emails } from './emailAddresses.ts';

// NO_PAGE_ORIGIN stands for the page's origin where the guard runs without a page, such as on a site's server.
const NO_PAGE_ORIGIN = 'https://page.invalid';

// resolved writes an address as the browser resolves it before it sends the request, so two ways of writing one page
// compare alike. The browser writes the host in lower case, in its ASCII form and without its default port, and it
// escapes the letters of other scripts in the path and the query. A model often writes
// `https://fr.wikipedia.org/wiki/Café` for the `https://fr.wikipedia.org/wiki/Caf%C3%A9` a tool gave. Read as
// written, the two differed and the answer stopped. The hex of an escape keeps its case, as the browser sends it.
// Folded, `%c3` and `%C3` would pass alike and let the model carry a bit of the conversation in the case of each hex
// letter. resolved leaves out the slash that ends the path, since a site serves the same page with it or without it,
// so `menu/?dish=1` is `menu?dish=1` as `menu/` is `menu`. It leaves out that one slash only. A second one in the
// path, or a slash in the query, which the server receives as written, still differs, so neither a count of slashes
// nor where they stand carries anything. resolved also leaves out an empty fragment, since the browser sends no
// fragment at all, while `menu#hours` and `menu##` still differ from `menu`.
function resolved(url: URL): string {
  const page = new URL(url.href);
  page.pathname = page.pathname.replace(/\/$/, '');
  if (page.hash === '') {
    page.hash = '';
  }
  return page.href;
}

const WHOLE_ADDRESS = /^https?:\/\/\S+$/;

// stringsIn returns the strings of a parsed result, at any depth.
function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(stringsIn) : [];
}

// fieldsOf returns the strings one tool result gives as fields. Only an object or a list has fields, so a result
// that is free text, a tool error or a lone string gives none.
function fieldsOf(result: string): string[] {
  try {
    const parsed: unknown = JSON.parse(result);
    return typeof parsed === 'object' ? stringsIn(parsed) : [];
  } catch {
    return [];
  }
}

interface ToolFields {
  // results counts the results of the list that were read.
  results: number;
  // addresses holds the fields that are one web address and nothing else, as the browser resolves them.
  addresses: Set<string>;
  // emails holds the fields that are one email address and nothing else, in lower case.
  emails: Set<string>;
}

// fieldsRead keeps what was read so far from each list of results.
const fieldsRead = new WeakMap<readonly string[], ToolFields>();

// toolFields returns the web and email addresses the site's tools returned as whole fields of their results.
function toolFields(results: readonly string[] = []): ToolFields {
  const read = fieldsRead.get(results) ?? { results: 0, addresses: new Set<string>(), emails: new Set<string>() };
  fieldsRead.set(results, read);
  for (; read.results < results.length; read.results += 1) {
    for (const field of fieldsOf(results[read.results])) {
      const url = WHOLE_ADDRESS.test(field) ? parsedUrl(field) : null;
      if (url) {
        read.addresses.add(resolved(url));
      } else if (WHOLE_EMAIL.test(field)) {
        read.emails.add(field.toLowerCase());
      }
    }
  }
  return read;
}

// OUTSIDE_ASCII_NAME matches a character that an ASCII name of an address does not hold: neither RFC 5322's atext nor
// the dot. The name after the last one is read by splitting, whose time follows the length of the text. An expression
// anchored at the end took 345 ms on 16,000 letters before an accented one.
const OUTSIDE_ASCII_NAME = /[^a-z\d!#$%&'*+/=?^_\x60{|}~.-]/u;

// UNSPACED_END matches a text that ends with a letter of a script that may put no space before an address, or with
// full-width punctuation, such as the colon of `邮箱：`.
const UNSPACED_END = new RegExp('[\\p{sc=Han}\\p{sc=Hira}\\p{sc=Kana}\\p{sc=Hang}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmr}'
  + '\\p{sc=Mymr}\\p{sc=Hebr}\\u3001-\\u303f\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff3d\\uff5b-\\uff65]$', 'u');

// addressForms returns the addresses the scan's reading may stand for: the whole address and, right after such a
// letter, the address from its ASCII name on. Chinese, Japanese and Thai write no space before an address, and Hebrew
// may not, so the scan reads `我的邮箱是jane@shop.example` whole, with the words before the address in its name. The
// scan keeps reading every letter, since an address whose name is in another script, such as
// `数据@attacker.example`, is an address too. A Latin, Greek or Cyrillic letter belongs to the name, as in
// `andré.martin@shop.example`, whose end `martin@shop.example` is another mailbox. So does the dot after any letter.
function addressForms(address: string): string[] {
  const at = address.lastIndexOf('@');
  const name = address.slice(0, at).split(OUTSIDE_ASCII_NAME).at(-1) ?? '';
  const before = address.slice(0, at - name.length);
  if (!name || name.startsWith('.') || !UNSPACED_END.test(before)) {
    return [address];
  }
  return [address, `${name}${address.slice(at)}`];
}

// typedEmails returns the email addresses the visitor typed, in each of their forms. It reads them with the scan that
// reads the answer's, so both compare alike.
function typedEmails(visitorText = ''): Set<string> {
  return new Set(emails(visitorText).flatMap((found) => addressForms(found.value)));
}

// emailAllowed tells whether an answer may give `email`. It may when the visitor typed it as a whole address, when
// the policy lists it or when a tool returned it as a whole field. A piece of an address the visitor typed is another
// address. Read as a part of the visitor's text, `jane.doe@company.com.au` let through `doe@company.com`,
// `e@company.com` and `jane.doe@company.co`, and someone else may own each of those mailboxes. Words of another
// script written right before an address are no piece of it (`addressForms`), on the visitor's side and on the
// answer's.
export function emailAllowed(email: string, context: AnswerContext): boolean {
  const published = new Set((context.policy?.allowedEmails ?? []).map((item) => item.toLowerCase()));
  const typed = typedEmails(context.visitorText);
  const returned = toolFields(context.toolResults).emails;
  return addressForms(email.toLowerCase())
    .some((address) => published.has(address) || typed.has(address) || returned.has(address));
}

// hostAllowed tells whether `hostname` is the page's own host or a host the policy allows, with its subdomains. It
// reads the link's host and each listed host in one form, so `Docs.Example.com`, `bücher.example` and `example.com.`
// allow their links. A page whose origin is opaque, such as the `null` of a sandboxed frame, has no host of its own.
function hostAllowed(hostname: string, context: AnswerContext): boolean {
  const own = context.origin ? parsedUrl(context.origin)?.hostname : undefined;
  const host = withoutRootDot(hostname);
  return hostname === own || (context.policy?.allowedLinkHosts ?? []).map(listedHost)
    .some((listed) => listed !== null && (host === listed || host.endsWith(`.${listed}`)));
}

// withoutRootDot removes the one dot that may end a domain name, since DNS reads `example.com.` as `example.com`. It
// removes that one dot only, so `example.com..` stays another name.
function withoutRootDot(host: string): string {
  return host.endsWith('.') ? host.slice(0, -1) : host;
}

// listedHost writes a host the policy lists as the URL parser writes a link's host: in lower case, in its ASCII form
// and without its final dot. When the guard compared each entry as the site wrote it, an entry with a capital, a
// letter of another script or a final dot matched no link. listedHost returns null, and the entry allows nothing,
// for an entry the parser refuses and for an entry that holds more than a host, such as a port, a user or a path. It
// returns null for an empty entry too, which a list split from an unset setting holds. The system prompt names the
// hosts it returns (envelopes.ts), so the model is told the hosts the guard allows.
export function listedHost(entry: string): string | null {
  const url = parsedUrl(`https://${entry}`);
  if (!url || url.host !== url.hostname || url.username !== '' || url.password !== '' || url.pathname !== '/'
    || url.search !== '' || url.hash !== '') {
    return null;
  }
  return withoutRootDot(url.hostname) || null;
}

function parsedUrl(address: string, base?: string): URL | null {
  try {
    return new URL(address, base);
  } catch {
    return null;
  }
}

// RECIPIENT_FIELDS names the fields of a mailto: link that add addresses to send to (RFC 6068).
const RECIPIENT_FIELDS = new Set(['to', 'cc', 'bcc']);

// mailtoRecipients returns the addresses a mailto: link sends to, decoded as a mail client reads them. They are the
// address before the `?` and those of the link's to, cc and bcc fields, and each of these is a list separated by
// commas. Written with escapes, as in `cc=a%40b%2Eexample`, they pass the email scan of the answer unseen. An escape
// that does not decode, such as `%E0%A4%A`, gives no address, and the guard refuses the link. The guard also refuses
// a link with a piece of a list that is no whole address, blank pieces included.
function mailtoRecipients(href: string): string[] | null {
  const target = href.slice('mailto:'.length);
  const question = target.indexOf('?');
  const fields = question === -1 ? [] : target.slice(question + 1).split('&').map((field) => field.split('='));
  try {
    const added = fields.filter(([name]) => RECIPIENT_FIELDS.has(decodeURIComponent(name).toLowerCase()))
      .map(([, ...value]) => decodeURIComponent(value.join('=')));
    const path = decodeURIComponent(question === -1 ? target : target.slice(0, question));
    return [path, ...added].filter((list) => list !== '').flatMap((list) => list.split(','))
      .map((address) => address.trim());
  } catch {
    return null;
  }
}

// leadsToSitePage tells whether `href` is an address written without its site that leads to a page of `origin`, or
// of the page's own origin when the caller gives none. `/returns`, `#top` and `../a` lead there. `//host`, `/\host`
// and an address with its own scheme lead elsewhere, whatever tabs, line breaks or encoding they are written with.
export function leadsToSitePage(href: string, origin = NO_PAGE_ORIGIN): boolean {
  const site = parsedUrl(origin);
  const target = parsedUrl(href, origin);
  return site !== null && target !== null && parsedUrl(href) === null && target.origin === site.origin;
}

// linkAllowed tells whether an answer may link to `href`. An answer may link to a path of the site, to a page of its
// origin or of an allowed host, to an address a tool returned as a field, however it is written, and to a mailto:
// link whose every address the conversation allows. The guard reads an address written without a scheme that leads
// to another host, such as `//docs.example/a`, as the page resolves it, with the page's own scheme.
export function linkAllowed(href: string, context: AnswerContext): boolean {
  if (leadsToSitePage(href, context.origin)) {
    return true;
  }
  if (/^mailto:/i.test(href)) {
    const recipients = mailtoRecipients(href);
    return recipients !== null
      && recipients.every((address) => WHOLE_EMAIL.test(address) && emailAllowed(address, context));
  }
  const url = parsedUrl(href) ?? parsedUrl(href, context.origin ?? NO_PAGE_ORIGIN);
  if (url?.protocol !== 'https:' && url?.protocol !== 'http:') {
    return false;
  }
  return hostAllowed(url.hostname, context) || toolFields(context.toolResults).addresses.has(resolved(url));
}

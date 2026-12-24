// The email addresses an answer writes, read from each `@`, and where a streamed answer's reading of them resumes.

import { openAt, openSearch } from './openPattern.ts';

export interface FoundEmail {
  value: string;
  end: number;
}

// An address's last label is a to z letters, letters in any script, as `.рф` and `.中国`, with the marks some
// scripts write them with, as `.भारत`, or that label in its ASCII form, as `.xn--p1ai`. Read as a to z alone, an
// address at such a domain went unseen, and the ASCII form was cut to `.xn`, so a tool's own address no longer
// matched. The a to z label is tried before any script, so Japanese, Chinese or Thai text written right after an
// address, as in `help@shop.exampleまでお願いします`, stays out of it. A name holds no `,` or `;` (RFC 5322) and a
// domain no `?`, `&`, `=`, `,` or `;`, so the addresses of a list, as in `mailto:help@shop.example,me@visitor.example`,
// are read one by one, and a domain ends where the fields of a mailto: link start, as in `?cc=`. One source makes
// the whole address and its two parts.
const EMAIL_NAME_CHARACTER_SOURCE = String.raw`[^\s@<>()[\]"'\x60:,;]`;
const EMAIL_HOST_CHARACTER_SOURCE = String.raw`[^\s@<>()[\]"'\x60?&=,;]`;
const EMAIL_DOMAIN_SOURCE = String.raw`@${EMAIL_HOST_CHARACTER_SOURCE}+\.(?:xn--[a-z\d-]+|[a-z]{2,}|[\p{L}\p{M}]{2,})`;
// The start of a domain this scan reads from an `@`, as far as it takes to tell one starts there, with a host of 253
// characters at most, as DNS names are. The reading of bare hosts (markdownAddresses.ts) reads a host written right
// before it as the name of an address, which this scan judges, and reads no further, so a streamed check knows where
// that reading ends.
export const EMAIL_DOMAIN_START_SOURCE = String.raw`@${EMAIL_HOST_CHARACTER_SOURCE}{1,253}\.`
  + String.raw`(?:xn--[a-z\d-]|[a-z]{2}|[\p{L}\p{M}]{2})`;
export const WHOLE_EMAIL = new RegExp(`^${EMAIL_NAME_CHARACTER_SOURCE}+${EMAIL_DOMAIN_SOURCE}$`, 'iu');
const EMAIL_NAME_CHARACTER = new RegExp(EMAIL_NAME_CHARACTER_SOURCE, 'u');
const EMAIL_DOMAIN = new RegExp(EMAIL_DOMAIN_SOURCE, 'iuy');
const DOMAIN_SEARCH = openSearch(EMAIL_DOMAIN);

// What the reading of a streamed answer keeps between two checks: the `@` it reads from, and the end of the
// address before it, which a name read back from that `@` stops at.
export interface EmailReading {
  from: number;
  floor: number;
}

export const NO_EMAIL_READ: EmailReading = { from: 0, floor: 0 };

// The email addresses of the answer, in lower case, read from each `@`. A search for the whole address
// tried each position of a run without a space, such as a base64 block, and read to the run's end from
// each, so one check of a 16k character run took over 100 ms and a streamed 8k block took seconds. From
// each `@`, the name is read back to the previous `@`, the previous address's end or a character no name
// holds, and the domain forward to the next `@` or a character no domain holds, so each stretch between
// two `@` is read from its two ends only and the cost grows with the answer's length. The addresses found
// and where they end are those of the search, which the tests run beside this scan.
// While the answer streams, the reading resumes at the first `@` whose domain may still grow or end otherwise.
// A name ends at a quote, so `"help@shop.example"` reads as `help@shop.example`. linkify-it 5, which markdown-it
// links addresses with, also reads a quote inside a name after its first character, and `,`, `;` and `:` anywhere
// in it, so markdown-it links `www."s"@attacker.example`, `x"@attacker.example` and `a,"@attacker.example`. A name
// read back stopped at the character right before their `@` and found none, so the scan read no address there. When
// no name comes before an `@`, it is read back across these characters too, from the first one that is no quote.
export function readEmails(text: string, read: EmailReading): { found: FoundEmail[]; read: EmailReading } {
  const found: FoundEmail[] = [];
  let end = read.floor;
  let resume: EmailReading | null = null;
  for (let at = text.indexOf('@', read.from); at !== -1; at = text.indexOf('@', at + 1)) {
    let start = at;
    while (start > end && EMAIL_NAME_CHARACTER.test(text[start - 1])) {
      start -= 1;
    }
    if (start === at) {
      start = quotedNameStart(text, at, end);
    }
    if (start < at && resume === null && openAt(DOMAIN_SEARCH, text, at)) {
      resume = { from: at, floor: end };
    }
    EMAIL_DOMAIN.lastIndex = at;
    const domain = start < at ? EMAIL_DOMAIN.exec(text) : null;
    if (domain) {
      end = at + domain[0].length;
      found.push({ value: text.slice(start, end).toLowerCase(), end });
    }
  }
  return { found, read: resume ?? { from: text.length, floor: end } };
}

// The start of a name read back from `at` across quotes, `,`, `;` and `:`, after the quotes that open it.
function quotedNameStart(text: string, at: number, floor: number): number {
  let start = at;
  while (start > floor && ('",;:'.includes(text[start - 1]) || EMAIL_NAME_CHARACTER.test(text[start - 1]))) {
    start -= 1;
  }
  while (start < at && text[start] === '"') {
    start += 1;
  }
  return start;
}

export function emails(text: string): FoundEmail[] {
  return readEmails(text, NO_EMAIL_READ).found;
}

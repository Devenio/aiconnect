// The guard on the model's answer, run as it streams and once it ends, before the visitor sees it. An
// answer stops on an envelope tag or the salt, which mean the model is repeating its instructions; on
// an image, which loads by itself and can carry the conversation to another server; on a link or an
// email address that comes from neither the site, its tools, nor the visitor; and on the site's own
// internal names and withheld content. A web address or an email address counts as the tools' own when
// a result gives it as a whole field, such as a restaurant's `website` or a shop's `email`: the result
// is read as JSON, and a string of it that is one address and nothing else is such a field. An address
// written inside free text, such as a review a third party planted, is none, whatever quotes surround
// it, and a result that is not JSON gives no address at all. A tool's address and the answer's are compared
// as the browser resolves them, so the answer may write the same page another way. While the answer streams,
// a link or an address still being written is left for the next check, so a host is judged once it is complete.
// Every address is read with the URL parser, which resolves it as the browser does on a click.
//
// The links are read as a site's own renderer would draw them, since a site may render the answer with its own
// Markdown or HTML renderer: Markdown links, images, reference definitions and autolinks with every spelling a
// renderer gives their destination, bare web addresses, with a scheme or with none (markdownAddresses.ts), and the
// addresses of the answer's raw HTML, which htmlAddresses.ts reads. Each pattern reads a stretch of the answer
// once, so a check costs time in proportion to the answer's length. While the answer streams, the guard runs on
// every piece, and answerStream.ts reads each piece once, so a long answer costs time in proportion to its length
// too.

import { AnswerReading, patternsOf } from './answerStream.ts';
import type { AnswerVerdict, GuardPolicy } from './policy.ts';

export { emailAllowed, leadsToSitePage, linkAllowed } from './answerLinks.ts';
export { createAnswerStream } from './answerStream.ts';
export type { AnswerStream } from './answerStream.ts';
export { emails } from './emailAddresses.ts';

export interface AnswerContext {
  salt?: string;
  policy?: GuardPolicy;
  // Everything the visitor typed in the conversation.
  visitorText?: string;
  // Each result the site's tools returned in the conversation, as the tool gave it. A conversation
  // adds its results to the same list, which the guard reads once each.
  toolResults?: readonly string[];
  // The page's own origin, whose pages an answer may always link to.
  origin?: string;
  // The answer is still streaming.
  partial?: boolean;
}

export function validateAnswer(text: string, context: AnswerContext = {}): AnswerVerdict {
  return new AnswerReading(() => context).add(text, context.partial ?? false);
}

// The guard a site's MCP server runs on each tool result before it leaves the server: the internal names
// and the withheld content of its policy. Anyone can call the server without the page, so these never
// leave it.
export function checkToolResult(text: string, policy: GuardPolicy): AnswerVerdict {
  const { deny, withhold } = patternsOf(policy);
  const denied = deny.find((re) => re.test(text));
  if (denied) {
    return { ok: false, reason: 'denied', detail: denied.source };
  }
  return withhold.some((re) => re.test(text)) ? { ok: false, reason: 'withheld' } : { ok: true };
}

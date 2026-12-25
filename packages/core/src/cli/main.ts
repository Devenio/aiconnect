#!/usr/bin/env node
// The AI Connect command line. `npx @tensorpass/aiconnect site-key <domain>` creates the TensorPass site key of
// a domain after the developer signs in to TensorPass in their browser, which comes back to the command on
// this computer. `--gateway <url>` names another TensorPass gateway, and `--no-browser` only prints the sign
// in's address, for a developer who opens it themselves. `npx @tensorpass/aiconnect local-sources` prints the
// Content-Security-Policy `connect-src` sources of the TensorPass app on an Android phone on one line, for a
// policy written in a server's config file, such as a Caddyfile, which cannot import them.

import { spawn } from 'node:child_process';
import { PLAN_GATEWAY } from '@tensorpass/aiconnect';
import { LOCAL_CONNECT_SOURCES } from '@tensorpass/aiconnect/local-connection';
import { runSiteKey } from './siteKeyCommand.ts';

const USAGE = [
  'Usage: npx @tensorpass/aiconnect site-key <domain> [--gateway <url>] [--no-browser]',
  '       npx @tensorpass/aiconnect local-sources',
].join('\n');
const OPENERS: Record<string, string> = { darwin: 'open', win32: 'explorer', linux: 'xdg-open' };

function openBrowser(url: string): void {
  const opener = OPENERS[process.platform];
  if (opener) {
    spawn(opener, [url], { stdio: 'ignore', detached: true }).on('error', () => undefined).unref();
  }
}

function optionValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function siteKey(args: string[]): Promise<void> {
  const domain = args[1];
  if (!domain || domain.startsWith('--')) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  await runSiteKey({
    domain,
    gateway: (optionValue(args, '--gateway') ?? PLAN_GATEWAY).replace(/\/+$/, ''),
    directory: process.cwd(),
    fetch: (input, init) => fetch(input, init),
    print: (line) => console.log(line),
    openBrowser: args.includes('--no-browser') ? () => undefined : openBrowser,
  });
}

async function main(args: string[]): Promise<void> {
  // Read before any command, since `site-key` would take `-h` for a domain and start a sign in.
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return;
  }
  const command = args[0];
  if (command === 'site-key') {
    await siteKey(args);
    return;
  }
  if (command === 'local-sources' && args.length === 1) {
    console.log(LOCAL_CONNECT_SOURCES.join(' '));
    return;
  }
  console.error(USAGE);
  process.exitCode = 2;
}

main(process.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});

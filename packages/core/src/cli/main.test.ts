// The command line's own options, run as a developer runs it, in a process of its own: what it prints, on which
// stream, and the exit code a script reads.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';

const MAIN = path.join(import.meta.dirname, 'main.ts');

// A `site-key` that misses the option starts a sign in and waits ten minutes for it, so the timeout ends that run.
function runCli(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [MAIN, ...args], {
    encoding: 'utf8', timeout: 10_000,
  });
  return { status, stdout, stderr };
}

for (const args of [
  ['--help'], ['-h'], ['site-key', '--help'], ['site-key', '-h', '--no-browser'], ['local-sources', '--help'],
  ['site-key', 'shop.example', '--no-browser', '--help'],
]) {
  test(`aiconnect ${args.join(' ')} prints the usage on stdout and succeeds`, () => {
    const { status, stdout, stderr } = runCli(...args);
    assert.deepEqual({ status, stderr }, { status: 0, stderr: '' });
    assert.match(stdout, /^Usage: npx @tensorpass\/aiconnect site-key <domain>/);
  });
}

test('a command line it cannot run still prints the usage on stderr and fails', () => {
  for (const args of [[], ['unknown'], ['site-key']]) {
    const { status, stdout, stderr } = runCli(...args);
    assert.deepEqual({ status, stdout }, { status: 2, stdout: '' }, args.join(' '));
    assert.match(stderr, /^Usage: /);
  }
});

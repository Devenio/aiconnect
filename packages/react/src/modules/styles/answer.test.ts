// Checks that links inside .aic-answer keep a visible underline without hover by verifying the
// underline token clears WCAG 1.4.11 non-text contrast (3:1) in both light and dark themes.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const answerCss = readFileSync(new URL('./answer.css', import.meta.url), 'utf8');
const tokensCss = readFileSync(new URL('../../../../design/tokens.css', import.meta.url), 'utf8');

function blockAfter(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `Expected selector ${selector} to exist`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  assert.ok(open !== -1 && close !== -1, `Expected braces for ${selector}`);
  return css.slice(open + 1, close);
}

function tokenValue(block: string, name: string): string {
  const match = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(block);
  const value = match?.[1];
  assert.ok(value !== undefined, `Expected hex token ${name}`);
  return value;
}

function relativeLuminance(hex: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((index) => {
    const value = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(first: string, second: string): number {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

test('.aic-answer a underline token has at least 3:1 contrast in light and dark themes', () => {
  const linkBlock = blockAfter(answerCss, '.aic-answer a {');
  const match = /text-decoration-color:\s*var\((--aic-[a-z-]+)\)\s*;/.exec(linkBlock);
  const underlineToken = match?.[1];
  assert.ok(underlineToken !== undefined, 'Expected .aic-answer a text-decoration-color to use an --aic-* token');

  const themes = [
    { name: 'light', block: blockAfter(tokensCss, ':root {') },
    { name: 'dark', block: blockAfter(tokensCss, '[data-aic-theme=\'dark\'] {') },
    { name: 'auto dark', block: blockAfter(tokensCss, '[data-aic-theme=\'auto\'] {') },
  ];

  for (const theme of themes) {
    const underline = tokenValue(theme.block, underlineToken);
    const surface = tokenValue(theme.block, '--aic-surface');
    const ground = tokenValue(theme.block, '--aic-ground');
    const surfaceRatio = contrastRatio(underline, surface);
    const groundRatio = contrastRatio(underline, ground);

    assert.ok(
      surfaceRatio >= 3,
      `${theme.name}: ${underlineToken} (${underline}) vs --aic-surface (${surface}) is ${surfaceRatio.toFixed(2)}:1`,
    );
    assert.ok(
      groundRatio >= 3,
      `${theme.name}: ${underlineToken} (${underline}) vs --aic-ground (${ground}) is ${groundRatio.toFixed(2)}:1`,
    );
  }
});

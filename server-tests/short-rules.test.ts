import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { shortRulesStyles } from '../src/ui/shortRulesStyles';

test('games in a frame get the same short rules styles as the host page', () => {
  const css = readFileSync('src/ui/short-rules.css', 'utf8');
  assert.ok(css.startsWith(shortRulesStyles.trimStart()), 'shortRulesStyles.ts differs from short-rules.css');
});

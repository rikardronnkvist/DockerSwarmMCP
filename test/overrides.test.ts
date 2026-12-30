import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env['REDACT_EXTRA_NAMES'] = 'homepage.widget.custom,PLAIN';
process.env['REDACT_IGNORE_NAMES'] = 'homepage.widget.key,PUBLIC_KEY';

test('overrides match full label names and env names', async () => {
  const { MASK, redactDeep, redactEnv } = await import('../src/util/redact.js');
  assert.deepEqual(
    redactDeep({ 'homepage.widget.key': 'a', 'homepage.widget.custom': 'b', 'other.key': 'c' }),
    { 'homepage.widget.key': 'a', 'homepage.widget.custom': MASK, 'other.key': MASK },
  );
  assert.deepEqual(redactEnv(['PUBLIC_KEY=a', 'PLAIN=b']), ['PUBLIC_KEY=a', `PLAIN=${MASK}`]);
});

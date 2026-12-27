import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coerce, extractJson, strictSchema } from '../lib/json.js';
import { TASKS } from '../tasks.js';

test('extractJson reads plain, fenced and prose-wrapped JSON', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Sure! Here it is: {"a":"x}y","b":{"c":2}} hope it helps'), { a: 'x}y', b: { c: 2 } });
  assert.equal(extractJson('no json here'), null);
  assert.equal(extractJson('{"a":'), null);
});

test('coerce fixes types, enums, lengths and list sizes', () => {
  const out = coerce(TASKS.explain.schema, {
    type: 'WORD',
    headline: '  meaning  ',
    examples: ['one', '', 'two', 'three'],
    related: 'single',
    extra: 'dropped',
  });
  assert.equal(out.type, 'word');
  assert.equal(out.headline, 'meaning');
  assert.deepEqual(out.examples, ['one', 'two']);
  assert.deepEqual(out.related, ['single']);
  assert.equal(out.body, '');
  assert.equal('extra' in out, false);
  assert.equal(coerce(TASKS.explain.schema, { type: 'poem' }).type, 'sentence');
  assert.ok(coerce({ type: 'string', maxLength: 5 }, 'abcdefgh').length <= 5);
});

test('coerce drops blank objects from lists', () => {
  const out = coerce(TASKS.digest.schema, { terms: [{ term: '', note: '' }, { term: 'Darcy', note: 'proud' }] });
  assert.deepEqual(out.terms, [{ term: 'Darcy', note: 'proud' }]);
  assert.equal(out.skip, false);
});

test('strictSchema closes every object and drops size limits', () => {
  const s = strictSchema(TASKS.digest.schema);
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(s.required, Object.keys(s.properties));
  assert.equal(s.properties.points.maxItems, undefined);
  assert.equal(s.properties.terms.items.additionalProperties, false);
  assert.equal(JSON.stringify(s).includes('maxLength'), false);
});

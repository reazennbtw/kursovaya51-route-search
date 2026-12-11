import test from 'node:test';
import assert from 'node:assert/strict';
import { formatUtcTimestamp, parseIsoUtcTimestamp } from '../public/date-utils.mjs';

test('каноническая UTC-дата корректно разбирается', () => {
  const date = parseIsoUtcTimestamp('2026-12-09T14:01:16.078Z');
  assert.ok(date instanceof Date);
  assert.equal(date.toISOString(), '2026-12-09T14:01:16.078Z');
  assert.notEqual(formatUtcTimestamp('2026-12-09T14:01:16.078Z'), '—');
});

test('30 февраля отклоняется, а не нормализуется в март', () => {
  assert.equal(parseIsoUtcTimestamp('2026-02-30T14:01:16.078Z'), null);
  assert.equal(formatUtcTimestamp('2026-02-30T14:01:16.078Z'), '—');
});

test('плохой формат и невозможное время не отображаются как реальные даты', () => {
  assert.equal(parseIsoUtcTimestamp('2026-12-09'), null);
  assert.equal(parseIsoUtcTimestamp('2026-12-09T25:01:16.078Z'), null);
  assert.equal(formatUtcTimestamp('not-a-date'), '—');
});

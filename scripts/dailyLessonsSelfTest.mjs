import assert from 'node:assert/strict';
import { dailyLesson, dailyLessons } from '../dist/web/dailyLessons.js';

const day = 86_400_000;
const start = Date.parse('2026-12-01T00:00:00Z');
const titles = new Set();
for (let offset = 0; offset < 30; offset++) {
  const now = start + offset * day;
  const lesson = dailyLesson(now);
  titles.add(lesson.title);
  assert.deepEqual(dailyLesson(now + day - 1), lesson, 'Retries keep the same topic until UTC midnight');

}
assert.equal(dailyLessons.length, 30);
assert.equal(titles.size, 30, 'Each topic is different across a full 30-day cycle');
assert.deepEqual(dailyLesson(start + 30 * day), dailyLesson(start));
assert.ok(dailyLesson(start - day).title, 'Dates before the anchor still select a lesson');
assert.throws(() => dailyLesson(NaN), /valid edition time/);
assert.throws(() => dailyLesson(Infinity), /valid edition time/);

console.log('Daily lesson library self-test passed: 30 topics and UTC boundaries');

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildNoviDaily, createEmailDelivery } from '../dist/web/emailDelivery.js';

const directory = mkdtempSync(join(tmpdir(), 'novi-delivery-'));
const file = join(directory, 'delivery.json');
const noon = Date.parse('2026-11-30T12:00:00Z');
const minute = 60_000;
const rows = [
  { email: 'above@example.org', active: ['sol', 'daily'], unsubscribeToken: 'a', rule: { id: 'r1', target: 100, direction: 'above' } },
  { email: 'below@example.org', active: ['sol'], unsubscribeToken: 'b', rule: { id: 'r2', target: 100, direction: 'below' } },
  { email: 'legacy@example.org', active: ['news'], unsubscribeToken: 'c' },
  { email: 'pending@example.org', active: [], unsubscribeToken: 'd', pending: { topics: ['daily'] } },
];
const sent = new Map();
const attempts = [];
let loseResponse = true;
const sender = async (message, key) => {
  attempts.push(key);
  if (sent.has(key)) assert.deepEqual(message, sent.get(key));
  else sent.set(key, message);
  if (loseResponse) {
    loseResponse = false;
    throw new Error('Mock provider accepted email, but the response was lost');
  }
};
const restart = () => createEmailDelivery(file, 'https://novi.example', () => rows, sender);
const quote = (price, slot, timestamp = noon) => ({ price, slot, timestamp, source: 'Jupiter Price API v3' });

try {
  let delivery = restart();
  delivery.observe(quote(99, 1), noon);
  delivery.observe(quote(101, 2, noon - 3 * minute), noon);
  delivery.observe(quote(101, 2, noon + minute), noon);
  delivery.observe(quote(100, 3), noon);
  delivery.observe(quote(101, 2), noon);
  await delivery.flush(noon);
  assert.equal(sent.size, 0);

  delivery = restart();
  delivery.observe(quote(101, 4), noon);
  delivery.observe(quote(102, 5), noon);
  await delivery.flush(noon);
  assert.equal(sent.size, 1);
  const alert = sent.values().next().value;
  assert.equal(alert.to, 'above@example.org');
  assert.match(alert.text, /Observed price: USD 101/);
  assert.match(alert.text, /Jupiter Price API v3/);
  assert.match(alert.text, /2026-11-30T12:00:00.000Z/);
  assert.match(alert.text, /\/email-signup\/unsubscribe\?token=a/);

  delivery = restart();
  delivery.observe(quote(101, 4), noon);
  await delivery.flush(noon + minute);
  assert.deepEqual(attempts, ['sol/r1/4', 'sol/r1/4']);
  assert.equal(sent.size, 1);
  delivery = restart();
  await delivery.flush(noon + 2 * minute);
  assert.equal(attempts.length, 2);

  delivery.observe(quote(99, 6), noon);
  delivery.observe(quote(101, 7), noon);
  await delivery.flush(noon);
  assert.equal(sent.get('sol/r2/6').to, 'below@example.org');
  assert.equal(sent.get('sol/r1/7').to, 'above@example.org');

  delivery.observe(quote(99, 8), noon);
  rows.splice(1, 1);
  await delivery.flush(noon);
  assert.ok(!sent.has('sol/r2/8'));

  const article = {
    title: 'Exchange publishes quarterly report',
    summary: 'The report lists trading volumes and revenue for the quarter.',
    url: 'https://publisher.example/quarterly-report',
    publishedAt: '2026-11-29T08:00:00Z',
  };
  let loads = 0;
  const load = async () => {
    loads++;
    return { quote: { ...quote(101, 7), change24h: 2 }, articles: [
      article, article, { ...article, title: 'Old article', publishedAt: '2026-11-28T08:00:00Z' },
    ] };
  };
  assert.throws(() => buildNoviDaily(quote(101, 7), [], noon), /valid 24-hour change/);
  assert.throws(() => buildNoviDaily({ ...quote(101, 7, noon - 3 * minute), change24h: 2 }, [], noon), /fresh SOL quote/);
  await delivery.digest(load, noon);
  delivery = restart();
  await delivery.digest(load, noon);
  await delivery.flush(noon, false);
  assert.ok(![...sent.values()].some(message => message.subject.startsWith('Novi Daily')));
  await delivery.flush(noon);
  delivery = restart();
  await delivery.flush(noon);
  assert.equal(loads, 1);
  const digests = [...sent.values()].filter(message => message.subject.startsWith('Novi Daily'));
  assert.equal(digests.length, 1);
  assert.equal(digests[0].to, 'above@example.org');
  assert.equal(digests[0].text.split(article.url).length, 2);
  assert.match(digests[0].text, /2026-11-29T08:00:00.000Z/);
  assert.match(digests[0].text, /24-hour price change: \+2.00%/);
  assert.match(digests[0].text, /What Novi observed/);
  assert.match(digests[0].text, /Beginner lesson/);
  assert.match(digests[0].text, /paper-trading results are simulated/);
  assert.match(digests[0].text, /For information only/);
  assert.match(digests[0].text, /\/email-signup\/unsubscribe\?token=a/);
  assert.doesNotMatch(digests[0].text, /Old article/);

  const nextDay = noon + 24 * 60 * minute;
  await delivery.digest(async () => ({ quote: { ...quote(102, 9, nextDay), change24h: -1 } }), nextDay);
  await delivery.flush(nextDay + 24 * 60 * minute - 12 * 60 * minute);
  assert.equal([...sent.values()].filter(message => message.subject.startsWith('Novi Daily')).length, 1);

  delivery.observe(quote(101, 9), noon);
  await delivery.flush(noon + 24 * 60 * minute);
  assert.ok(!sent.has('sol/r1/9'));
  console.log('Email delivery self-test passed');
} finally {
  rmSync(directory, { recursive: true });
}

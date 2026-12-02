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
    whyItMatters: 'The report lists trading volumes and revenue for the quarter.',
    url: 'https://publisher.example/quarterly-report',
    publishedAt: '2026-11-29T08:00:00Z',
  };
  const sendTime = Date.parse('2026-11-30T02:00:00Z');
  const market = { end: sendTime, btc: [100, ...Array(23).fill(101), 102], eth: Array(25).fill(2000) };
  const reviewed = { ...article, editionDate: '2026-11-30', approved: true,
    reviewedAt: '2026-11-30T01:00:00Z',
    fact: 'Bitcoin blocks record transactions.',
    lesson: { title: 'Reading a report', text: 'Trading volume counts trades over a period.' },
    video: { title: 'A lesson', channel: 'Example', duration: '4:28',
      url: 'https://www.youtube.com/watch?v=JXJKiNCuFKY' } };
  let loads = 0;
  const load = async () => {
    loads++;
    return { market, articles: [
      article, reviewed, { ...reviewed, title: 'Old article', publishedAt: '2026-11-28T08:00:00Z' },
    ] };
  };
  assert.throws(() => buildNoviDaily(market, [], sendTime), /reviewed headline/);
  assert.throws(() => buildNoviDaily({ ...market, end: sendTime - 60 * minute }, [article], sendTime), /current BTC and ETH/);
  await delivery.digest(load, sendTime - 1);
  await delivery.digest(load, sendTime + minute);
  assert.equal(loads, 0);
  for (const candidate of [article, { ...reviewed, approved: false }, { ...reviewed, fact: undefined }, { ...reviewed, video: undefined },
    { ...reviewed, editionDate: '2026-11-29' }, { ...reviewed, reviewedAt: '2026-11-30T02:01:00Z' }]) {
    await delivery.digest(async () => ({ market, articles: [candidate] }), sendTime);
  }
  await delivery.digest(async () => ({ market: { ...market, end: sendTime - 60 * minute }, articles: [reviewed] }), sendTime);
  await assert.rejects(delivery.digest(async () => ({ market: { ...market, eth: [] },
    articles: [reviewed] }), sendTime), /current BTC and ETH/);
  await delivery.flush(sendTime);
  assert.ok(![...sent.values()].some(message => message.subject.startsWith('Novi Daily')));
  loseResponse = true;
  await delivery.digest(load, sendTime);
  delivery = restart();
  await delivery.digest(load, sendTime);
  await delivery.flush(sendTime, false);
  assert.ok(![...sent.values()].some(message => message.subject.startsWith('Novi Daily')));
  await delivery.flush(sendTime);
  delivery = restart();
  await delivery.flush(sendTime + minute);
  assert.equal(loads, 1);
  const digests = [...sent.values()].filter(message => message.subject.startsWith('Novi Daily'));
  assert.equal(digests.length, 1);
  assert.equal(digests[0].to, 'above@example.org');
  assert.equal(digests[0].text.split(article.url).length, 2);
  assert.match(digests[0].text, /2026-11-29T08:00:00.000Z/);
  assert.match(digests[0].text, /BTC: \$102\.00 USD · \+2\.00% over 24 hours/);
  assert.match(digests[0].text, /Beginner lesson: Reading a report/);
  assert.match(digests[0].text, /10:00 SGT/);
  assert.match(digests[0].text, /Watch on YouTube/);
  assert.match(digests[0].html, /Watch on YouTube/);
  assert.match(digests[0].html, /Bitcoin blocks record transactions/);
  assert.equal(attempts.filter(id => id.startsWith('digest/')).length, 2);
  assert.match(digests[0].text, /For information only/);
  assert.match(digests[0].text, /\/email-signup\/unsubscribe\?token=a/);
  assert.match(digests[0].html, /\$102\.00/);
  assert.match(digests[0].html, /https:\/\/novi\.example\/email-signup\/unsubscribe\?token=a/);
  assert.doesNotMatch(digests[0].html, /NOVI_SUBSCRIPTION_FOOTER|one-off test/);
  assert.doesNotMatch(digests[0].text, /Old article/);

  const nextDay = sendTime + 24 * 60 * minute;
  await delivery.digest(async () => ({
    market: { ...market, end: nextDay },
    articles: [{ ...reviewed, editionDate: '2026-12-01', publishedAt: '2026-11-30T08:00:00Z',
      reviewedAt: '2026-12-01T01:00:00Z', url: 'https://example.org/new-story',
      fact: 'Bitcoin halvings change the block subsidy.',
      lesson: { title: 'Reading an order book', text: 'Bids and asks are listed separately.' },
      video: { ...reviewed.video, url: 'https://www.youtube.com/watch?v=kjSQSBne0wg' } }],
  }), nextDay);
  await delivery.flush(nextDay + 14 * 60 * minute);
  assert.equal([...sent.values()].filter(message => message.subject.startsWith('Novi Daily')).length, 1);

  delivery.observe(quote(101, 9), noon);
  await delivery.flush(noon + 24 * 60 * minute);
  assert.ok(!sent.has('sol/r1/9'));
  console.log('Email delivery self-test passed');
} finally {
  rmSync(directory, { recursive: true });
}

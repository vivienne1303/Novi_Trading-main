import assert from 'node:assert/strict';
import { buildNoviDaily } from '../dist/web/emailDelivery.js';
import { finalizeDailyEmail } from '../dist/web/dailyEmailTemplate.js';
import { resendSender } from '../dist/web/emailSubscriptions.js';

const now = Date.parse('2026-12-01T02:40:27Z');
const end = Date.parse('2026-12-01T02:00:00Z');
const market = { end, btc: [100, 90, ...Array(22).fill(110), 102], eth: Array(25).fill(2000) };
const article = { title: 'Bitcoin product update', whyItMatters: 'A plain-English explanation.',
  url: 'https://publisher.example/story', publishedAt: '2026-11-30T09:00:00Z' };
const edition = buildNoviDaily(market, [article,
  { ...article, title: 'Older story', publishedAt: '2026-11-30T08:00:00Z' },
  { ...article, title: 'Too old', publishedAt: '2026-11-29T08:00:00Z' },
  { ...article, title: 'Future', publishedAt: '2026-12-01T08:00:00Z' },
  { ...article, title: 'Unreviewed', whyItMatters: '', publishedAt: '2026-11-30T12:00:00Z' },
], now);
for (const body of [edition.html, edition.text]) {
  assert.ok(body.indexOf(article.title) < body.indexOf('Market snapshot'));
  assert.ok(body.indexOf('Market snapshot') < body.indexOf('Beginner lesson'));
  assert.match(body, /10:00 SGT/);
  assert.match(body, /BTC/);
  assert.match(body, /ETH/);
  assert.doesNotMatch(body, /youtube|Older story|Too old|Future|Unreviewed/);
}
assert.match(edition.html, /Start \$100\.00/);
assert.match(edition.html, /End \$102\.00/);
assert.match(edition.html, /\$90\.00 to \$110\.00/);
assert.equal((edition.html.match(/&#9679;/g) || []).length, 25);
assert.match(edition.text, /\+2\.00% over 24 hours/);
assert.throws(() => buildNoviDaily({ ...market, btc: market.btc.slice(1) }, [article], now), /complete/);

const unsubscribe = 'https://novi.example/email-signup/unsubscribe?token=a&edition=$daily';
const html = finalizeDailyEmail(edition.html, unsubscribe);
assert.match(html, /token=a&amp;edition=\$daily/);
assert.match(html, /Unsubscribe from Novi emails/);
assert.doesNotMatch(html, /NOVI_SUBSCRIPTION_FOOTER|one-off test/);
assert.match(finalizeDailyEmail(edition.html), /local preview or one-off test/);
assert.doesNotMatch(finalizeDailyEmail(edition.html), /mailto:onboarding/);
assert.throws(() => finalizeDailyEmail(edition.html, 'javascript:alert(1)'), /HTTPS/);
assert.throws(() => finalizeDailyEmail(edition.html, 'https://secret@example.com/'), /HTTPS/);

const story = { title: '<script>alert("title")</script>', whyItMatters: '<img src=x onerror="alert(1)">',
  url: 'https://publisher.example/story?a=1&b=2', publishedAt: '2026-11-30T09:00:00Z' };
const withNews = buildNoviDaily(market, [story], now).html;
assert.match(withNews, /&lt;script&gt;/);
assert.match(withNews, /&lt;img/);
assert.match(withNews, /story\?a=1&amp;b=2/);
assert.doesNotMatch(withNews, /<script|<img src=x/);
assert.match(edition.html, /<img src="https:\/\/novi-paper-public\.onrender\.com\/assets\/novi-logo\.png" width="34" height="34" alt=""[^>]+border-radius:50%/);

// Check that the actual sending adapter forwards both MIME alternatives.
const fetch = globalThis.fetch;
let payload;
globalThis.fetch = async (url, options) => {
  assert.equal(url, 'https://api.resend.com/emails');
  payload = JSON.parse(options.body);
  assert.equal(options.headers['Idempotency-Key'], 'template-selftest');
  return new Response('{}', { status: 200 });
};
try {
  await resendSender('mock-key', 'Novi <test@example.com>')({ to: 'reader@example.com',
    subject: edition.subject, text: edition.text, html }, 'template-selftest');
  assert.equal(payload.html, html);
  assert.equal(payload.text, edition.text);
} finally {
  globalThis.fetch = fetch;
}
console.log('HTML email self-test passed: market states, SGT time, escaped content, unsubscribe and sending payload');

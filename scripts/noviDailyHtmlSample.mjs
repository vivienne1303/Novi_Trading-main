import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildNoviDaily } from '../dist/web/emailDelivery.js';
import { loadDailyMarket } from '../dist/web/dailyMarket.js';
import { finalizeDailyEmail } from '../dist/web/dailyEmailTemplate.js';

// Historical edition pairing the SEC announcement with actual hourly prices.
const now = Date.parse('2024-01-11T23:15:00Z');
const headline = {
  title: 'U.S. SEC clears spot Bitcoin products for exchange trading',
  whyItMatters: 'The decision let U.S. exchanges list products that track the price of Bitcoin. People can get exposure to its price through a brokerage account without handling a crypto wallet. The products still rise and fall with Bitcoin.',
  url: 'https://www.sec.gov/newsroom/speeches-statements/gensler-statement-spot-bitcoin-011023',
  publishedAt: '2024-01-10T00:00:00Z',
};
const edition = buildNoviDaily(await loadDailyMarket(now), [headline], now);
const path = resolve(process.argv[2] || 'novi-daily-preview.html');
writeFileSync(path, finalizeDailyEmail(edition.html));
console.log(`Saved historical HTML preview to ${path}. No email was sent.`);

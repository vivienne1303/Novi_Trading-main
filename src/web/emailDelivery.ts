import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fetchPrices } from '../priceFeed.js';
import type { Sender, Subscription } from './emailSubscriptions.js';

type Quote = { price: number; source: string; timestamp: number; slot: number; change24h?: number };
type Article = { title: string; summary: string; url: string; publishedAt: string };
type Observation = { side?: 'above' | 'below'; slot: number };
type Delivery = {
  id: string;
  subscriber: string;
  ruleId?: string;
  subject: string;
  text: string;
  queuedAt: number;
};
type State = { observations: Record<string, Observation>; digestDay?: string; outbox: Delivery[] };
const minute = 60_000;
const day = 24 * 60 * minute;
const maxQuoteAge = 2 * minute;
const maxDeliveryAge = 23 * 60 * minute;
const informational = 'For information only. This email does not provide investment advice.';
const sol = 'So11111111111111111111111111111111111111112';

function freshQuote(quote: Quote, now: number) {
  return Number.isSafeInteger(quote.slot) && quote.slot > 0 &&
    Number.isFinite(quote.price) && quote.price > 0 &&
    Number.isFinite(quote.timestamp) && quote.timestamp <= now && now - quote.timestamp <= maxQuoteAge;
}

export function buildNoviDaily(quote: Quote, articles: unknown = [], now = Date.now()) {
  const change = quote.change24h;
  if (!freshQuote(quote, now) || typeof change !== 'number' || !Number.isFinite(change) || change < -100) {
    throw new Error('A fresh SOL quote and valid 24-hour change are required for Novi Daily');
  }
  const date = new Date(now).toISOString().slice(0, 10);
  const signedChange = `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`;
  const observed = change === 0
    ? 'The source reported no net change from 24 hours earlier. The price could still have moved within that window.'
    : `The source reported a ${change > 0 ? 'higher' : 'lower'} reference price than 24 hours earlier. This comparison describes those two points in time.`;
  const news = digestArticles(articles, Date.parse(date));
  const headlines = news.length ? [
    '', 'Crypto news from the previous UTC day',
    ...news.map(article => `${article.title}\n${article.summary}\nPublished ${article.publishedAt}\n${article.url}\n`),
  ] : [];
  return {
    subject: `Novi Daily · ${date}`,
    text: [
      `Novi Daily | ${date} UTC`, '',
      'SOL market snapshot',
      `Reference price: USD ${quote.price.toFixed(2)}`,
      `24-hour price change: ${signedChange}`,
      `Source: ${quote.source} · https://developers.jup.ag/docs/price`,
      `Quote time: ${new Date(quote.timestamp).toISOString()} · Solana slot ${quote.slot}`,
      '', 'What Novi observed', observed,
      '', 'Beginner lesson: What does a 24-hour change measure?',
      'It compares two prices 24 hours apart. If a price goes from $100 to $102, that is a 2% increase. The percentage tells you where the window ended. It leaves out the highs and lows along the way.',
      '', 'Paper trading: Novi’s paper-trading results are simulated. This edition includes no trading results.',
      ...headlines,
    ].join('\n'),
  };
}

export function createEmailDelivery(file: string, origin: string, subscriptions: () => Subscription[], send: Sender) {
  let state: State;
  try {
    state = JSON.parse(readFileSync(file, 'utf8'));
    if (!state.observations || !Array.isArray(state.outbox)) throw new Error('Invalid delivery state');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    state = { observations: {}, outbox: [] };
  }

  function save(next: State) {
    writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600, flush: true });
    renameSync(file + '.tmp', file);
    state = next;
  }

  function observe(quote: Quote, now = Date.now()) {
    if (!freshQuote(quote, now)) return;

    const observations: State['observations'] = {};
    const outbox = [...state.outbox];
    for (const row of subscriptions()) {
      const rule = row.rule;
      if (!row.active.includes('sol') || !rule) continue;
      const previous = state.observations[rule.id];
      if (previous) observations[rule.id] = previous;
      if (previous && quote.slot <= previous.slot) continue;
      if (quote.price === rule.target) {
        observations[rule.id] = { side: previous?.side, slot: quote.slot };
        continue;
      }
      const side = quote.price > rule.target ? 'above' : 'below';
      observations[rule.id] = { side, slot: quote.slot };
      if (!previous?.side || previous.side === side || side !== rule.direction) continue;
      outbox.push({
        id: `sol/${rule.id}/${quote.slot}`,
        subscriber: row.unsubscribeToken,
        ruleId: rule.id,
        subject: `Novi SOL alert: crossed ${side} USD ${rule.target.toFixed(2)}`,
        text: `SOL crossed ${side} USD ${rule.target.toFixed(2)}.\nObserved price: USD ${quote.price}\n` +
          `Source: ${quote.source}\nQuote time: ${new Date(quote.timestamp).toISOString()}\n`,
        queuedAt: now,
      });
    }
    if (outbox.length !== state.outbox.length || JSON.stringify(observations) !== JSON.stringify(state.observations)) {
      save({ ...state, observations, outbox });
    }
  }

  async function digest(load: () => Promise<{ quote: Quote; articles?: unknown }>, time?: number) {
    const date = new Date(time ?? Date.now()).toISOString().slice(0, 10);
    if (state.digestDay && state.digestDay >= date) return;
    if (!subscriptions().some(row => row.active.includes('daily'))) return;
    const { quote, articles } = await load();
    const now = time ?? Date.now();
    if (new Date(now).toISOString().slice(0, 10) !== date || (state.digestDay && state.digestDay >= date)) return;
    const edition = buildNoviDaily(quote, articles, now);
    // Read current consent again after fetching articles.
    const deliveries = subscriptions().filter(row => row.active.includes('daily')).map(row => ({
      id: `digest/${date}/${createHash('sha256').update(row.unsubscribeToken).digest('hex')}`,
      subscriber: row.unsubscribeToken,
      ...edition,
      queuedAt: now,
    }));
    save({ ...state, digestDay: date, outbox: [...state.outbox, ...deliveries] });
  }

  async function flush(time?: number, includeDaily = true) {
    const now = time ?? Date.now();
    const current = state.outbox.filter(item => now < item.queuedAt + maxDeliveryAge &&
      (item.ruleId || (item.subject.startsWith('Novi Daily · ') && Math.floor(item.queuedAt / day) === Math.floor(now / day))));
    if (current.length !== state.outbox.length) save({ ...state, outbox: current });
    // Process a bounded batch per tick so large digests cannot block price polling.
    const batch = state.outbox.filter(item => item.ruleId || includeDaily).slice(0, 20);
    const retry: Delivery[] = [];
    for (const item of batch) {
      if (!item.ruleId && Math.floor(item.queuedAt / day) !== Math.floor(((time ?? Date.now()) + minute) / day)) continue;
      const row = subscriptions().find(row => row.unsubscribeToken === item.subscriber);
      const eligible = item.ruleId ? row?.active.includes('sol') && row.rule?.id === item.ruleId : row?.active.includes('daily');
      if (row && eligible) {
        try {
          await send({
            to: row.email,
            subject: item.subject,
            text: `${item.text}\n${informational}\n\nUnsubscribe from all Novi emails: ` +
              `${origin}/email-signup/unsubscribe?token=${row.unsubscribeToken}\n`,
          }, item.id);
        } catch {
          retry.push(item);
          continue;
        }
      }
      save({ ...state, outbox: state.outbox.filter(message => message.id !== item.id) });
    }
    if (retry.length && state.outbox.length > retry.length) {
      save({ ...state, outbox: [...state.outbox.filter(item => !retry.includes(item)), ...retry] });
    }
  }

  return { observe, digest, flush };
}

function digestArticles(input: unknown, end: number): Article[] {
  if (!Array.isArray(input)) throw new Error('Invalid news feed');
  const articles: Article[] = [];
  for (const item of input) {
    if (!item || typeof item.title !== 'string' || typeof item.summary !== 'string' ||
        typeof item.url !== 'string' || typeof item.publishedAt !== 'string') continue;
    const timestamp = Date.parse(item.publishedAt);
    if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(item.publishedAt) ||
        !Number.isFinite(timestamp) || timestamp < end - day || timestamp >= end) continue;
    let url: URL;
    try { url = new URL(item.url); } catch { continue; }
    if (url.protocol !== 'https:' || url.username || url.password) continue;
    const title = item.title.replace(/\s+/g, ' ').trim();
    const summary = item.summary.replace(/\s+/g, ' ').trim();
    if (!title || title.length > 200 || !summary || summary.length > 350) continue;
    url.hash = '';
    articles.push({ title, summary, url: url.href, publishedAt: new Date(timestamp).toISOString() });
  }
  const seen = new Set<string>();
  return articles.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).filter(article => {
    if (seen.has(article.url)) return false;
    seen.add(article.url);
    return true;
  }).slice(0, 5);
}

export async function solQuote(rpc: string): Promise<Quote | null> {
  const [point] = await fetchPrices([sol], { jupiterOnly: true });
  if (!point?.slot || !Number.isSafeInteger(point.slot) || point.slot <= 0) return null;
  const response = await fetch(rpc, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBlockTime', params: [point.slot] }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Quote timestamp unavailable');
  const { result } = await response.json();
  return typeof result === 'number' ? { price: point.price, source: 'Jupiter Price API v3', slot: point.slot,
    timestamp: result * 1000, change24h: point.change24h } : null;
}

export function startEmailDelivery(file: string, origin: string, subscriptions: () => Subscription[], send: Sender) {
  const rpc = process.env.NOVI_SOLANA_RPC_URL;
  const feed = process.env.NOVI_NEWS_FEED_URL;
  const dailyEnabled = process.env.NOVI_DAILY_SCHEDULE_ENABLED === 'true';
  if (!rpc || new URL(rpc).protocol !== 'https:' || (feed && new URL(feed).protocol !== 'https:')) {
    throw new Error('Email delivery requires an HTTPS RPC and, when supplied, an HTTPS news feed');
  }
  const delivery = createEmailDelivery(file, origin, subscriptions, send);
  function schedule(label: string, interval: number, task: () => Promise<void>) {
    let busy = false;
    const run = async () => {
      if (busy) return;
      busy = true;
      try { await task(); } catch { console.error(`Novi email ${label} failed; will retry.`); }
      finally { busy = false; }
    };
    void run();
    setInterval(run, interval).unref();
  }
  schedule('price monitor', minute, async () => {
    if (!subscriptions().some(row => row.active.includes('sol') && row.rule)) return;
    const quote = await solQuote(rpc);
    if (quote) delivery.observe(quote);
  });
  if (dailyEnabled) schedule('Novi Daily', 15 * minute, async () => {
    await delivery.digest(async () => {
      let articles: unknown;
      if (feed) {
        const response = await fetch(feed, { redirect: 'error', signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error('News feed unavailable');
        articles = await response.json();
      }
      const quote = await solQuote(rpc);
      if (!quote) throw new Error('SOL quote timestamp unavailable');
      return { quote, articles };
    });
  });
  schedule('outbox', minute, async () => { await delivery.flush(undefined, dailyEnabled); });
}

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fetchPrices } from '../priceFeed.js';
import { loadDailyMarket, marketSource, marketSourceUrl, marketWindow, percent, priceChange,
  singaporeTime, usd, type DailyMarket } from './dailyMarket.js';
import { renderDailyEmail, finalizeDailyEmail, type DailyStory, type LessonVideo } from './dailyEmailTemplate.js';
import type { DailyLesson } from './dailyLessons.js';
import type { Sender, Subscription } from './emailSubscriptions.js';

type Quote = { price: number; source: string; timestamp: number; slot: number; change24h?: number };
type Observation = { side?: 'above' | 'below'; slot: number };
type Delivery = {
  id: string;
  subscriber: string;
  ruleId?: string;
  subject: string;
  text: string;
  html?: string;
  queuedAt: number;
  reviewedDaily?: true;
};
type State = { observations: Record<string, Observation>; digestDay?: string; lastDaily?: DailyContent; outbox: Delivery[] };
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * 60 * minute;
const maxQuoteAge = 2 * minute;
const maxDeliveryAge = 23 * 60 * minute;
const informational = 'For information only. This email does not provide investment advice.';
const sol = 'So11111111111111111111111111111111111111112';
const localDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Singapore',
  year: 'numeric', month: '2-digit', day: '2-digit' });
const localClock = new Intl.DateTimeFormat('en-SG', { timeZone: 'Asia/Singapore',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
type DailyContent = { story: string; lesson: string; video: string; fact: string };
type ReviewedEdition = { date: string; story: DailyStory; lesson: DailyLesson; video: LessonVideo; fact: string };
const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
const dailyContent = (edition: ReviewedEdition): DailyContent => ({
  story: edition.story.url,
  lesson: normalize(edition.lesson.title),
  video: edition.video.url,
  fact: normalize(edition.fact),
});

function freshQuote(quote: Quote, now: number) {
  return Number.isSafeInteger(quote.slot) && quote.slot > 0 &&
    Number.isFinite(quote.price) && quote.price > 0 &&
    Number.isFinite(quote.timestamp) && quote.timestamp <= now && now - quote.timestamp <= maxQuoteAge;
}

export function buildNoviDaily(market: DailyMarket, articles: unknown, now = Date.now(), reviewed?: ReviewedEdition) {
  const date = reviewed?.date ?? new Date(now).toISOString().slice(0, 10);
  const story = reviewed?.story ?? selectDailyStory(articles, Date.parse(date));
  if (!story) throw new Error('Novi Daily requires a reviewed headline from the previous UTC day');
  if (!Number.isSafeInteger(market.end) || market.end > now || now - market.end >= hour ||
      ![market.btc, market.eth].every(prices => prices.length === 25 &&
        Array.from(prices).every(price => Number.isFinite(price) && price > 0))) {
    throw new Error('Novi Daily requires complete, current BTC and ETH hourly prices');
  }

  const { btc, eth, end } = market;
  const startPrice = usd.format(btc[0]);
  const endPrice = usd.format(btc.at(-1)!);
  const change = percent.format(priceChange(btc) / 100);
  const range = `${usd.format(Math.min(...btc))} to ${usd.format(Math.max(...btc))}`;
  const lesson = reviewed?.lesson ?? {
    title: 'What does a 24-hour change measure?',
    text: `Bitcoin started at ${startPrice} and ended at ${endPrice}, a change of ${change}. ` +
      `To get that percentage, subtract the starting price from the ending price, divide by the starting price, and multiply by 100. ` +
      `The hourly closes ranged from ${range}. Read the dots from left to right to see how the price moved between the two endpoints.`,
  };
  const video = reviewed?.video;
  const editionZone = reviewed ? 'SGT' : undefined;
  return {
    subject: `Novi Daily · ${date}`,
    html: renderDailyEmail({ date, market, lesson, story, video, fact: reviewed?.fact, editionZone }),
    text: [
      `Novi Daily | ${date} ${editionZone ?? 'UTC'}`, '',
      story.title, `Why it matters. ${story.whyItMatters}`, `Published ${story.publishedAt}`, story.url,
      '', `Market snapshot · ${singaporeTime.format(end)} SGT`,
      ...([['BTC', btc], ['ETH', eth]] as const).map(([symbol, prices]) =>
        `${symbol}: ${usd.format(prices.at(-1)!)} USD · ${percent.format(priceChange(prices) / 100)} over 24 hours`),
      `Source: ${marketSource} hourly closes · ${marketSourceUrl}`,
      '', `Beginner lesson: ${lesson.title}`, lesson.text,
      ...(video ? [`Watch on YouTube: ${video.title} (${video.channel}, ${video.duration})`, video.url] : []),
      ...(reviewed ? [`Crypto fact: ${reviewed.fact}`] : []),
      `Chart window: ${singaporeTime.format(end - marketWindow)} SGT to ${singaporeTime.format(end)} SGT`,
      `Bitcoin hourly closes (USD): ${btc.map(price => usd.format(price)).join(' → ')}`,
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

  async function digest(load: () => Promise<{ market: DailyMarket; articles?: unknown }>, time?: number) {
    const tick = time ?? Date.now();
    if (localClock.format(tick) !== '10:00') return;
    const date = localDate.format(tick);
    if (state.digestDay && state.digestDay >= date) return;
    if (!subscriptions().some(row => row.active.includes('daily'))) return;
    const { market, articles } = await load();
    const now = time ?? Date.now();
    if (localDate.format(now) !== date || localClock.format(now) !== '10:00' ||
        (state.digestDay && state.digestDay >= date)) return;
    const reviewed = selectReviewedEdition(articles, date, now, state.lastDaily);
    if (!reviewed || market.end !== Math.floor(now / hour) * hour) return;
    const edition = buildNoviDaily(market, articles, now, reviewed);
    // Read current consent again after fetching articles.
    const recipients = new Map(subscriptions().filter(row => row.active.includes('daily'))
      .map(row => [row.email.trim().toLowerCase(), row]));
    const deliveries: Delivery[] = Array.from(recipients, ([email, row]) => ({
      id: `digest/${date}/${createHash('sha256').update(email).digest('hex')}`,
      subscriber: row.unsubscribeToken,
      ...edition,
      queuedAt: now,
      reviewedDaily: true,
    }));
    save({ ...state, digestDay: date, lastDaily: dailyContent(reviewed), outbox: [...state.outbox, ...deliveries] });
  }

  async function flush(time?: number, includeDaily = true) {
    const now = time ?? Date.now();
    const current = state.outbox.filter(item => now < item.queuedAt + maxDeliveryAge &&
      (item.ruleId || (item.reviewedDaily && localDate.format(item.queuedAt) === localDate.format(now))));
    if (current.length !== state.outbox.length) save({ ...state, outbox: current });
    // Process a bounded batch per tick so large digests cannot block price polling.
    const batch = state.outbox.filter(item => item.ruleId || includeDaily).slice(0, 20);
    const retry: Delivery[] = [];
    for (const item of batch) {
      if (!item.ruleId && localDate.format(item.queuedAt) !== localDate.format(time ?? Date.now())) continue;
      const row = subscriptions().find(row => row.unsubscribeToken === item.subscriber);
      const eligible = item.ruleId ? row?.active.includes('sol') && row.rule?.id === item.ruleId : row?.active.includes('daily');
      if (row && eligible) {
        try {
          await send({
            to: row.email,
            subject: item.subject,
            ...(item.html ? { html: finalizeDailyEmail(item.html,
              `${origin}/email-signup/unsubscribe?token=${row.unsubscribeToken}`) } : {}),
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

function selectDailyStory(input: unknown = [], end: number): DailyStory | undefined {
  if (!Array.isArray(input)) throw new Error('Invalid news feed');
  const articles: DailyStory[] = [];
  for (const item of input) {
    if (!item || typeof item.title !== 'string' || typeof item.whyItMatters !== 'string' ||
        typeof item.url !== 'string' || typeof item.publishedAt !== 'string') continue;
    const timestamp = Date.parse(item.publishedAt);
    if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(item.publishedAt) ||
        !Number.isFinite(timestamp) || timestamp < end - day || timestamp >= end) continue;
    let url: URL;
    try { url = new URL(item.url); } catch { continue; }
    if (url.protocol !== 'https:' || url.username || url.password) continue;
    const title = item.title.replace(/\s+/g, ' ').trim();
    const whyItMatters = item.whyItMatters.replace(/\s+/g, ' ').trim();
    if (!title || title.length > 200 || !whyItMatters || whyItMatters.length > 350) continue;
    url.hash = '';
    articles.push({ title, whyItMatters, url: url.href, publishedAt: new Date(timestamp).toISOString() });
  }
  return articles.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0];
}

function selectReviewedEdition(input: unknown, date: string, now: number, previous?: DailyContent): ReviewedEdition | undefined {
  if (!Array.isArray(input)) return;
  const editions: ReviewedEdition[] = [];
  for (const item of input) {
    if (item?.editionDate !== date || item.approved !== true ||
        typeof item.reviewedAt !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(item.reviewedAt)) continue;
    const story = selectDailyStory([item], now);
    const reviewedAt = Date.parse(item.reviewedAt);
    if (!story || !Number.isFinite(reviewedAt) || reviewedAt > now ||
        reviewedAt < Date.parse(story.publishedAt)) continue;
    const { lesson, video, fact } = item;
    const fields = [lesson?.title, lesson?.text, video?.title, video?.channel, fact];
    if (!fields.every(value => typeof value === 'string' && value.trim().length > 0) ||
        fact.length > 350 || lesson.title.length > 200 || lesson.text.length > 1500 ||
        video.title.length > 200 || video.channel.length > 150 ||
        typeof video.duration !== 'string' || !/^\d{1,2}:[0-5]\d$/.test(video.duration) ||
        typeof video.url !== 'string') continue;
    let url: URL;
    try { url = new URL(video.url); } catch { continue; }
    if (url.origin !== 'https://www.youtube.com' || url.username || url.password ||
        url.pathname !== '/watch' || !/^[\w-]{11}$/.test(url.searchParams.get('v') ?? '')) continue;
    editions.push({ date, story, fact: fact.trim(), lesson: { title: lesson.title.trim(), text: lesson.text.trim() },
      video: { title: video.title.trim(), channel: video.channel.trim(), duration: video.duration,
        url: `https://www.youtube.com/watch?v=${url.searchParams.get('v')}` } });
  }
  return editions.sort((a, b) => b.story.publishedAt.localeCompare(a.story.publishedAt)).find(edition => {
    if (!previous) return true;
    const content = dailyContent(edition);
    return !Object.entries(content).some(([field, value]) => previous[field as keyof DailyContent] === value);
  });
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
  schedule('outbox', dailyEnabled ? 10_000 : minute, async () => {
    try {
      if (dailyEnabled) await delivery.digest(() => loadDailyEditionInputs(feed));
    } finally {
      await delivery.flush(undefined, dailyEnabled);
    }
  });
}

// The configured editorial feed supplies fact-checked headlines and original explanations.
export async function loadDailyEditionInputs(feed?: string) {
  if (!feed) throw new Error('Configure the reviewed news feed for Novi Daily');
  if (new URL(feed).protocol !== 'https:') throw new Error('Novi Daily requires an HTTPS news feed');
  const response = await fetch(feed, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('News feed unavailable');
  const articles: unknown = await response.json();
  return { articles, market: await loadDailyMarket() };
}

export const marketSource = 'Coinbase Exchange';
export const marketSourceUrl = 'https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles';
const hour = 3_600_000;
export const marketWindow = 24 * hour;

export type DailyMarket = { end: number; btc: number[]; eth: number[] };
export const priceChange = (prices: number[]) => (prices.at(-1)! / prices[0] - 1) * 100;
export const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export const percent = new Intl.NumberFormat('en-US', { style: 'percent', signDisplay: 'exceptZero',
  minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const singaporeTime = new Intl.DateTimeFormat('en-SG', { timeZone: 'Asia/Singapore',
  day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export async function loadDailyMarket(time = Date.now()): Promise<DailyMarket> {
  const end = Math.floor(time / hour) * hour;
  // 25 hourly closes put the first and final observations exactly 24 hours apart.
  const start = end - marketWindow - hour;
  async function closes(pair: string) {
    const url = new URL(`https://api.exchange.coinbase.com/products/${pair}/candles`);
    url.search = new URLSearchParams({ start: new Date(start).toISOString(),
      end: new Date(end).toISOString(), granularity: '3600' }).toString();
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`${pair} hourly prices unavailable`);
    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) throw new Error(`Invalid ${pair} price response`);
    const byHour = new Map(rows.filter(row => Array.isArray(row)).map(row => [row[0], row[4]]));
    const prices = Array.from({ length: 25 }, (_, index) => byHour.get((start + index * hour) / 1000));
    if (!prices.every(price => typeof price === 'number' && Number.isFinite(price) && price > 0)) {
      throw new Error(`Incomplete ${pair} hourly prices`);
    }
    return prices;
  }
  const [btc, eth] = await Promise.all([closes('BTC-USD'), closes('ETH-USD')]);
  return { end, btc, eth };
}

const find = (id) => document.getElementById(id);
if (location.pathname === '/') find('home').hidden = true;
const start = find('start');
const stop = find('stop');
const money = (amount, decimals = 2) => amount.toLocaleString(undefined, {
  minimumFractionDigits: decimals, maximumFractionDigits: decimals,
});
const date = (time) => new Date(time).toLocaleString();
const messages = {
  idle: 'Start a session with 1,000 simulated USDC.',
  running: 'Paper session running.',
  stopping: 'Stopping the paper runner…',
  stopped: 'Paper session stopped.',
  failed: 'The paper runner exited unexpectedly. Start a new session to retry.',
};
let state = null;
let busy = false;
let updating = false;

function rows(id, items, format, empty) {
  const target = find(id);
  if (!items?.length) {
    target.textContent = empty;
    return;
  }
  target.replaceChildren(...items.map((item) => {
    const row = document.createElement('p');
    row.className = 'row';
    row.textContent = format(item);
    return row;
  }));
}

function controls() {
  start.disabled = !state || busy || ['running', 'stopping'].includes(state.status);
  stop.disabled = busy || state?.status !== 'running';
}

function render() {
  controls();
  const { status, quote, decisions, fills, cash, equity } = state;
  find('status').textContent = status === 'running' && !decisions?.length
    ? 'Paper session running. Waiting for the first SOL quote.'
    : messages[status];
  const currency = quote?.source === 'Binance SOL/USDT' ? 'USDT' : 'USD';
  find('quote').textContent = quote ? `${money(quote.price, 4)} ${currency}` : '—';
  const stale = status !== 'running' || Date.now() - quote?.timestamp > 30_000 || decisions?.[0]?.action === 'SKIP';
  find('quote-details').textContent = quote
    ? `${quote.source} · Received ${date(quote.timestamp)}${stale ? ' · Last received quote' : ''}`
    : 'Waiting for a quote.';
  find('equity').textContent = equity == null ? '—' : `${money(equity)} USDC equity`;
  find('cash').textContent = cash == null ? '' : `${money(cash)} USDC available`;
  rows('decisions', decisions, (item) => `${item.action} · ${item.reason} · ${date(item.time)}`, 'No decisions yet.');
  rows('fills', fills, (item) => `${item.side} · ${item.quantity} SOL @ ${money(item.price, 4)} · ${date(item.time)}`, 'No simulated fills yet.');
}

async function request(operation, method = 'GET') {
  const response = await fetch(`/api/paper/${operation}`, { method });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

async function refresh() {
  if (busy || updating) return;
  updating = true;
  const before = state;
  try {
    const snapshot = await request('state');
    if (!busy && state === before) {
      state = snapshot;
      render();
    }
  } catch {
    if (!busy && state === before) find('status').textContent = 'Paper status unavailable. Retrying…';
  } finally {
    updating = false;
  }
}

async function change(operation) {
  if (busy) return;
  busy = true;
  controls();
  try {
    state = await request(operation, 'POST');
    render();
  } catch (error) {
    find('status').textContent = error.message || 'Paper session request failed.';
  } finally {
    busy = false;
    controls();
  }
}

start.addEventListener('click', () => change('start'));
stop.addEventListener('click', () => change('stop'));
void refresh();
setInterval(refresh, 1500);

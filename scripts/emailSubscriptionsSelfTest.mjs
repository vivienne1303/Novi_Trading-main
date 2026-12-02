import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEmailSubscriptions } from '../dist/web/emailSubscriptions.js';

const directory = mkdtempSync(join(tmpdir(), 'novi-email-'));
const file = join(directory, 'subscriptions.json');
const messages = [];
let failDelivery = false;
let handler;
const server = createServer((req, res) => {
  handler(req, res, new URL(req.url, origin)).catch(() => res.writeHead(500).end());
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const adminPassword = 'test-only-password-with-24-characters';
const restart = () => {
  handler = createEmailSubscriptions(file, origin, async message => {
    if (failDelivery) throw new Error('Mock delivery failure');
    messages.push(message);
  }, adminPassword);
};
const path = '/email-signup';
const admin = (username = 'vivienne@xcorp.sg', password = adminPassword) =>
  fetch(origin + '/admin/novi-daily', { headers: { Authorization: 'Basic ' + Buffer.from(username + ':' + password).toString('base64') } });
const post = (route, form) => fetch(new URL(route, origin), {
  method: 'POST', body: new URLSearchParams(form), headers: { Origin: origin },
});
const subscribe = (email, ...topics) => post(path, [
  ['email', email], ['target', '150.25'], ['direction', 'below'], ...topics.map(topic => ['topic', topic]),
]);
const read = () => JSON.parse(readFileSync(file, 'utf8'));
const links = () => messages.at(-1).text.match(/http:\/\/\S+/g).map(url => new URL(url));
const submitLink = link => post(link.pathname, link.searchParams);

try {
  restart();
  assert.equal((await fetch(origin + '/admin/novi-daily')).status, 401);
  assert.equal((await admin('someone@example.org')).status, 401);
  assert.equal((await admin(undefined, 'wrong')).status, 401);
  const page = await (await fetch(origin + path)).text();
  assert.match(page, /SOL price alerts/);
  assert.match(page, /Novi Daily/);
  assert.equal((await subscribe('test@example.org')).status, 400);
  assert.equal((await post(path, [['email', 'test@example.org'], ['topic', 'sol']])).status, 400);

  const attempts = await Promise.all([
    subscribe('Test@example.org', 'sol', 'daily'),
    subscribe('test@example.org', 'sol', 'daily'),
  ]);
  assert.ok(attempts.every(response => response.status === 200));
  assert.equal(messages.length, 1);
  const [confirm, unsubscribe] = links();
  assert.deepEqual(read()[0].active, []);
  assert.doesNotMatch(await (await admin()).text(), /test@example.org/);
  restart();
  assert.equal((await fetch(confirm)).status, 200);
  assert.deepEqual(read()[0].active, []);
  assert.equal((await submitLink(confirm)).status, 200);
  assert.equal((await submitLink(confirm)).status, 400);
  restart();
  assert.deepEqual(read()[0].active, ['sol', 'daily']);
  const dashboard = await admin();
  assert.equal(dashboard.headers.get('cache-control'), 'no-store');
  const dashboardHtml = await dashboard.text();
  assert.match(dashboardHtml, /Confirmed subscribers: 1/);
  assert.match(dashboardHtml, /test@example.org/);
  assert.ok(!dashboardHtml.includes(read()[0].unsubscribeToken));
  assert.equal(read()[0].rule.target, 150.25);
  assert.equal(read()[0].rule.direction, 'below');
  assert.equal((await subscribe('test@example.org', 'daily')).status, 200);
  assert.equal(messages.length, 1);
  assert.equal((await post(path, [
    ['email', 'test@example.org'], ['target', '200'], ['direction', 'above'], ['topic', 'sol'],
  ])).status, 200);
  assert.equal(messages.length, 2);
  const [changeTarget] = links();
  assert.equal(read()[0].rule.target, 150.25);
  assert.equal((await submitLink(changeTarget)).status, 200);
  assert.equal(read()[0].rule.target, 200);
  assert.equal(read()[0].rule.direction, 'above');
  assert.equal((await fetch(unsubscribe)).status, 200);
  assert.equal(read().length, 1);
  assert.equal((await submitLink(unsubscribe)).status, 200);
  restart();
  assert.deepEqual(read(), []);
  assert.doesNotMatch(await (await admin()).text(), /test@example.org/);

  failDelivery = true;
  assert.equal((await subscribe('test@example.org', 'sol')).status, 503);
  assert.deepEqual(read(), []);
  failDelivery = false;
  assert.equal((await subscribe('test@example.org', 'sol')).status, 200);
  const [confirmSol, unsubscribeSol] = links();
  assert.equal((await submitLink(confirmSol)).status, 200);
  assert.deepEqual(read()[0].active, ['sol']);
  assert.equal((await subscribe('test@example.org', 'daily')).status, 200);
  const [confirmNews, unsubscribeNews] = links();
  assert.equal(unsubscribeNews.href, unsubscribeSol.href);
  assert.deepEqual(read()[0].active, ['sol']);
  assert.equal((await submitLink(unsubscribeSol)).status, 200);
  assert.equal((await submitLink(confirmNews)).status, 400);
  assert.equal((await subscribe('test@example.org', 'daily')).status, 200);
  const [confirmNewsOnly] = links();
  assert.equal((await submitLink(confirmNewsOnly)).status, 200);
  assert.deepEqual(read()[0].active, ['daily']);
  console.log('Email subscription self-test passed');
} finally {
  await new Promise(resolve => server.close(resolve));
  rmSync(directory, { recursive: true });
}

import 'dotenv/config';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const args = process.argv.slice(2);
const recipient = args[0] === '--send-test' ? args[1] : undefined;
if (args.length && (args.length !== 2 || !/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(recipient || ''))) {
  throw new Error('Usage: node scripts/noviDailyPreview.mjs [--send-test email@example.com]');
}
const from = process.env.NOVI_EMAIL_FROM?.trim();
const apiKey = process.env.RESEND_API_KEY?.trim();
const senderAddress = from?.match(/(?:^|<)([^<>\s]+@[^<>\s]+)>?$/)?.[1];
if (recipient && (!apiKey || !senderAddress)) {
  console.error('Test not sent. Set RESEND_API_KEY and NOVI_EMAIL_FROM with a verified sender.');
  process.exit(2);
}

const { buildNoviDaily, loadDailyEditionInputs } = await import('../dist/web/emailDelivery.js');
async function loadEdition() {
  for (let attempt = 1; ; attempt++) {
    try {
      const { market, articles } = await loadDailyEditionInputs(process.env.NOVI_NEWS_FEED_URL);
      return buildNoviDaily(market, articles);
    } catch (error) {
      if (attempt === 3) throw error;
      await delay(2000);
    }
  }
}
const edition = await loadEdition();
// This one-off test does not create a subscription.
const footer = 'This is a one-off test email. No subscription was created.';
const message = `${edition.text}\n\nFor information only. This email does not provide investment advice.\n\n${footer}\n`;
console.log(`Subject: [Test] ${edition.subject}\n\n${message}`);

if (recipient) {
  const { finalizeDailyEmail } = await import('../dist/web/dailyEmailTemplate.js');
  const { resendSender } = await import('../dist/web/emailSubscriptions.js');
  const recipientKey = createHash('sha256').update(recipient.toLowerCase()).digest('hex');
  await resendSender(apiKey, from)(
    { to: recipient, subject: `[Test] ${edition.subject}`, text: message, html: finalizeDailyEmail(edition.html) },
    `novi-daily-preview-test/${edition.subject.slice(-10)}/${recipientKey}`,
  );
  console.log(`Resend accepted the single test for ${recipient}.`);
}

import 'dotenv/config';
import { createHash } from 'node:crypto';
import { buildNoviDaily, solQuote } from '../dist/web/emailDelivery.js';
import { resendSender } from '../dist/web/emailSubscriptions.js';

const args = process.argv.slice(2);
const recipient = args[0] === '--send-test' ? args[1] : undefined;
if (args.length && (args.length !== 2 || !/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(recipient || ''))) {
  throw new Error('Usage: node scripts/noviDailyPreview.mjs [--send-test email@example.com]');
}
const rpc = process.env.NOVI_SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const quote = await solQuote(rpc);
if (!quote) throw new Error('Could not verify the SOL quote timestamp');
const edition = buildNoviDaily(quote);
const from = process.env.NOVI_EMAIL_FROM;
const apiKey = process.env.RESEND_API_KEY;
const senderAddress = from?.match(/(?:^|<)([^<>\s]+@[^<>\s]+)>?$/)?.[1];
// This one-off test does not create a subscription.
const footer = senderAddress
  ? `Unsubscribe requests: mailto:${senderAddress}?subject=Unsubscribe%20from%20Novi%20Daily`
  : 'Unsubscribe: a personal link is added to each subscriber edition.';
const message = `${edition.text}\n\nFor information only. This email does not provide investment advice.\n\n${footer}\n`;
console.log(`Subject: [Test] ${edition.subject}\n\n${message}`);

if (recipient) {
  if (!apiKey || !senderAddress) {
    console.log('Test not sent. Set RESEND_API_KEY and NOVI_EMAIL_FROM with a verified sender.');
    process.exitCode = 2;
  } else {
    const recipientKey = createHash('sha256').update(recipient.toLowerCase()).digest('hex');
    await resendSender(apiKey, from)(
      { to: recipient, subject: `[Test] ${edition.subject}`, text: message },
      `novi-daily-test/${edition.subject.slice(-10)}/${recipientKey}`,
    );
    console.log(`Resend accepted the single test for ${recipient}.`);
  }
}

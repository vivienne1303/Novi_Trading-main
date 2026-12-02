import { marketSource, marketSourceUrl, marketWindow, percent, priceChange, singaporeTime, usd,
  type DailyMarket } from './dailyMarket.js';
import type { DailyLesson } from './dailyLessons.js';

export type DailyStory = { title: string; whyItMatters: string; url: string; publishedAt: string };
export type LessonVideo = { title: string; channel: string; duration: string; url: string };
type DailyEmail = { date: string; market: DailyMarket; lesson: DailyLesson; story: DailyStory; video?: LessonVideo; fact?: string; editionZone?: 'SGT' | 'UTC' };

const footerMarker = '<!--NOVI_SUBSCRIPTION_FOOTER-->';
const noviLogoUrl = 'https://novi-paper-public.onrender.com/assets/novi-logo.png';
const escape = (value: string) => value.replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);

function httpsLink(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Email links require HTTPS');
  return escape(url.href);
}

function bitcoinChart({ btc, end }: DailyMarket) {
  const low = Math.min(...btc), high = Math.max(...btc);
  const levels = 10;
  const dots = btc.map(price => high === low ? 5 : Math.round((high - price) / (high - low) * levels));
  const rows = Array.from({ length: levels + 1 }, (_, row) => {
    const axis = row === 0 ? usd.format(high) : row === levels ? usd.format(low) : '';
    const cells = dots.map(dot => '<td align="center" style="height:12px;line-height:12px;font-size:8px;color:#a62b69;border-bottom:1px solid #f1e4ed;">' +
      (dot === row ? '&#9679;' : '&nbsp;') + '</td>').join('');
    return '<tr><td style="width:76px;white-space:nowrap;padding-right:6px;font-size:10px;color:#6c5968;">' +
      (axis || '&nbsp;') + '</td>' + cells + '</tr>';
  }).join('');
  return `
    <h3 style="font-size:15px;margin:22px 0 8px;">Bitcoin over 24 hours</h3>
    <p style="font-size:12px;margin:0 0 12px;">Each dot shows one hourly close in USD. Time runs left to right.</p>
    <table role="presentation" aria-label="Bitcoin hourly price plot. Exact endpoints and range are in the lesson." width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;">${rows}</table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:11px;line-height:1.5;margin:9px 0 0;">
      <tr><td valign="top"><strong>Start ${usd.format(btc[0])}</strong><br>${singaporeTime.format(end - marketWindow)} SGT</td>
      <td valign="top" align="right"><strong>End ${usd.format(btc.at(-1)!)}</strong><br>${singaporeTime.format(end)} SGT</td></tr>
    </table>`;
}

export function renderDailyEmail({ date, market, lesson, story, video, fact, editionZone = 'UTC' }: DailyEmail) {
  const label = 'font-size:11px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;';
  const pad = 'padding:24px 20px;';
  const snapshot = ([symbol, prices]: [string, number[]]) => `<tr>
    <th scope="row" align="left" style="padding:12px 8px;">${symbol}</th>
    <td align="right" style="padding:12px 8px;">${usd.format(prices.at(-1)!)}</td>
    <td align="right" style="padding:12px 8px;">${percent.format(priceChange(prices) / 100)}</td></tr>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Novi Daily · ${escape(date)}</title></head>
<body style="margin:0;padding:0;background:#f5eff3;color:#281c27;font-family:Arial,Helvetica,sans-serif;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escape(story.title)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:20px 8px;">
<table role="presentation" width="620" cellpadding="0" cellspacing="0" style="width:100%;max-width:620px;background:#fff;border:1px solid #e8dce4;border-radius:14px;overflow:hidden;">
  <tr><td bgcolor="#171019" style="${pad}color:#fff7fc;">
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;"><tr>
      <td width="34" valign="middle"><img src="${noviLogoUrl}" width="34" height="34" alt="" style="display:block;width:34px;height:34px;border-radius:50%;background:#45253d;object-fit:contain;"></td>
      <td valign="middle" style="${label}color:#ff95ca;padding-left:10px;">Novi Daily · ${escape(date)} ${editionZone}</td>
    </tr></table>
    <h1 style="font-size:30px;line-height:1.15;margin:0 0 16px;">${escape(story.title)}</h1>
    <p style="font-size:15px;line-height:1.6;margin:0 0 14px;"><strong>Why it matters.</strong> ${escape(story.whyItMatters)}</p>
    <p style="font-size:12px;margin:0;"><a href="${httpsLink(story.url)}" style="color:#ffb7db;">Read the source</a>
      · Published ${escape(story.publishedAt.slice(0, 10))}</p>
  </td></tr>
  <tr><td style="${pad}">
    <h2 style="font-size:20px;margin:0 0 8px;">Market snapshot</h2>
    <p style="font-size:12px;color:#6c5968;margin:0 0 14px;">${singaporeTime.format(market.end)} SGT · Hourly closes from
      <a href="${marketSourceUrl}" style="color:#a62b69;">${marketSource}</a></p>
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#fcf5f9;font-size:14px;">
      <tr><th scope="col" align="left" style="padding:8px;">Asset</th>
      <th scope="col" align="right" style="padding:8px;">Price (USD)</th>
      <th scope="col" align="right" style="padding:8px;">24h change</th></tr>
      ${snapshot(['BTC', market.btc])}${snapshot(['ETH', market.eth])}
    </table>
  </td></tr>
  <tr><td bgcolor="#fff0f7" style="${pad}background:#fff0f7;">
    <p style="${label}color:#8d2e61;margin:0 0 8px;">Beginner lesson</p>
    <h2 style="font-size:22px;margin:0 0 10px;">${escape(lesson.title)}</h2>
    <p style="font-size:15px;line-height:1.6;margin:0;">${escape(lesson.text)}</p>
    ${video ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:16px;"><tr>
      <td bgcolor="#82265b" style="background:#82265b;border-radius:8px;">
        <a href="${httpsLink(video.url)}" style="display:inline-block;padding:12px 16px;color:#fff;font-size:14px;font-weight:700;text-decoration:none;">Watch on YouTube</a>
      </td></tr></table>
    <p style="font-size:12px;line-height:1.5;color:#6c5968;margin:8px 0 0;">${escape(video.title)} · ${escape(video.channel)} · ${escape(video.duration)}</p>` : ''}
    ${fact ? `<p style="font-size:15px;line-height:1.6;margin:16px 0 0;"><strong>Crypto fact.</strong> ${escape(fact)}</p>` : ''}
    ${bitcoinChart(market)}
  </td></tr>
  <tr><td style="${pad}">
    <p style="font-size:11px;color:#6c5968;margin:0 0 12px;">For information only. This email does not provide investment advice.</p>
    ${footerMarker}
  </td></tr>
</table></td></tr></table></body></html>`;
}

export function finalizeDailyEmail(html: string, unsubscribeUrl?: string) {
  const footer = unsubscribeUrl
    ? `<p style="font-size:11px;line-height:1.7;color:#8a7785;margin:0;">You subscribed to Novi Daily. <a href="${httpsLink(unsubscribeUrl)}" style="color:#a23e73;text-decoration:underline;">Unsubscribe from Novi emails</a></p>`
    : '<p style="font-size:11px;line-height:1.7;color:#8a7785;margin:0;">This is a local preview or one-off test. No subscription was created.</p>';
  return html.replace(footerMarker, () => footer);
}

// Builds sample timesheets in your Google Drive through the plugin's real review and submit code:
// a "Timesheets – Sample" folder with one file per project and an overview.
// Needs a prior sign-in (refresh token in the OS keychain). Files get a separate tag,
// so the plugin never reuses them. Run: node tools/sample-sheet.mjs
import './sample-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { updateState, writeJsonAtomic } from '../plugins/timesheet/lib/store.mjs';
import { startReview, classifierInput, saveClassification, editReview, tableFor } from '../plugins/timesheet/lib/review.mjs';
import { submitReview } from '../plugins/timesheet/lib/submit.mjs';
import { localDate } from '../plugins/timesheet/lib/time.mjs';
import { saveDaysOff, saveDayLabels } from '../plugins/timesheet/lib/days-off.mjs';

const MIN = 60000;
const at = (month, d, h, m = 0) => new Date(2026, month, d, h, m).getTime();
const nov = (d, h, m) => at(10, d, h, m);
const dec = (d, h, m) => at(11, d, h, m);

const SHOP = 'github.com/acme/shop-web';
const BILLING = 'github.com/acme/billing-api';
const MOBILE = '/Users/me/Projects/mobileApp';
const NAMES = { [SHOP]: 'shop-web', [BILLING]: 'billing-api', [MOBILE]: 'mobileApp' };

const FEATURES = {
  checkout: ['Checkout page redesign', 'Rebuilt the payment step with a single-page layout and inline address validation.'],
  lazy: ['Fix product image lazy loading', 'Images below the fold loaded eagerly on Safari; switched to native lazy loading.'],
  invoice: ['Invoice PDF export', 'PDF invoices with company branding, tax lines and totals, downloadable from the billing page.'],
  webhooks: ['Stripe webhook retries', 'Failed webhook deliveries are now retried with backoff and logged for support.'],
  push: ['Push notification setup', 'Set up push notifications for order status updates on iOS and Android.'],
  reviews: ['Product review comments', '@mentions in review comments now notify the product owner. Added moderation flags.'],
  client: ['Client call prep: Q1 roadmap', 'Prepared the agenda and talking points for the Q1 roadmap call.'],
  personal: ['Look up flight times', 'Personal errand.'],
  offline: ['Offline mode for orders', 'Orders placed without a connection are queued and synced when the app is back online.'],
  notes: ['Release notes for v2.3', 'Summarised billing changes for the customer changelog.'],
  hotfix: ['Hotfix: cart total rounding', 'Cart totals were off by one cent for some currencies; fixed the rounding.'],
};

let sessionN = 0;
const work = [];
function turn(project, start, minutes, feature, text) {
  const s = `sample-${++sessionN}`;
  work.push({ feature, text, events: [
    { v: 1, t: start, e: 'prompt', s, p: project, n: NAMES[project], c: '/', x: text },
    { v: 1, t: start + minutes * MIN, e: 'stop', s, p: project },
  ] });
}
function write(dataDir) {
  for (const w of work.splice(0)) {
    for (const ev of w.events) fs.appendFileSync(path.join(dataDir, 'events', `${localDate(ev.t)}.jsonl`), JSON.stringify(ev) + '\n');
  }
}

const promptFeature = new Map();
const track = (project, start, minutes, feature, text) => { promptFeature.set(text, feature); turn(project, start, minutes, feature, text); };

async function submitBatch(dataDir, now, edits = []) {
  write(dataDir);
  startReview(dataDir, now);
  const known = JSON.parse(fs.existsSync(path.join(dataDir, 'features.json')) ? fs.readFileSync(path.join(dataDir, 'features.json'), 'utf8') : '{"features":{}}').features;
  const byTitle = new Map(Object.values(known).map((f) => [`${f.project}|${f.title}`, f.id]));
  const input = classifierInput(dataDir, now);
  const result = { projects: input.projects.map((p) => {
    const groups = new Map();
    for (const seg of p.segments) {
      const key = promptFeature.get(seg.prompt);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(seg.id);
    }
    return { project: p.project, features: [...groups].map(([key, segments]) => ({
      feature: byTitle.get(`${p.project}|${FEATURES[key][0]}`) || 'new',
      title: FEATURES[key][0], description: FEATURES[key][1], confidence: 'high', segments,
    })) };
  }) };
  saveClassification(dataDir, result, now);
  let table = tableFor(dataDir);
  for (const e of edits) {
    if (typeof e === 'function' && e.length === 0) { e(); table = tableFor(dataDir); continue; }
    table = editReview(dataDir, typeof e === 'function' ? e(table) : e);
  }
  console.log(`\n--- review submitted ${new Date(now).toDateString()} ---\n${table}`);
  const r = await submitReview(dataDir, { now });
  if (r.failure) throw r.failure;
  return r;
}
const rowOf = (table, title) => Number(new RegExp(`\\| (\\d+)[^|]*\\| [^|]*\\| ${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\|`).exec(table)[1]);

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-sample-'));
fs.mkdirSync(path.join(dataDir, 'events'));
updateState(dataDir, (s) => { s.tracking = true; });
writeJsonAtomic(path.join(dataDir, 'google.json'), { backend: process.env.TIMESHEET_TOKEN_STORE || 'keychain', linkedAt: Date.now(), name: 'Sample' });

// Sat 28 Nov: weekend work that the user moves to Friday in the review.
track(BILLING, nov(28, 11), 50, 'invoice', 'Sketch the invoice PDF layout');
// Mon 30 Nov: one project with several features, a second project the same day, a 1-minute "thanks" that attaches to a feature.
track(SHOP, nov(30, 9), 80, 'checkout', 'Redesign the checkout payment step as one page');
track(SHOP, nov(30, 10, 25), 60, 'checkout', 'Add inline address validation to checkout');
track(SHOP, nov(30, 11, 40), 25, 'lazy', 'Images below the fold load eagerly on Safari, fix it');
track(BILLING, nov(30, 14), 110, 'invoice', 'Generate PDF invoices with our branding');
turn(BILLING, nov(30, 16, 30), 1, null, 'thanks');
// New project names confirmed in the review: shop-web becomes "Acme Storefront".
// First review: days off are asked (Saturday and Sunday), the Saturday work is moved to Friday 27 Nov.
await submitBatch(dataDir, nov(30, 19), [
  () => saveDaysOff(dataDir, [6, 0]),
  { action: 'rename_project', project: 'Shop Web', name: 'Acme Storefront' },
  (t) => ({ action: 'move_date', row: rowOf(t, FEATURES.invoice[0]), date: '2026-11-27' }),
]);

// Tue 1 Dec: a feature continues from yesterday, logged time changed by hand, a new project.
track(SHOP, dec(1, 9, 30), 100, 'checkout', 'Wire the new checkout layout to the cart API');
track(MOBILE, dec(1, 13), 125, 'push', 'Set up push notifications for order updates');
track(BILLING, dec(1, 15, 45), 45, 'webhooks', 'Retry failed Stripe webhooks with backoff');
// Wed 2 Dec: feature continues on a third day; parallel sessions; client call prep stays in its project; a personal row dropped.
// Tue 1 Dec: a client call outside Claude Code is added by hand in the review.
track(BILLING, dec(2, 9), 35, 'invoice', 'Add tax lines to the invoice PDF');
track(SHOP, dec(2, 10, 30), 30, 'client', 'Prep notes for the client call about the Q1 roadmap');
track(SHOP, dec(2, 11, 15), 15, 'personal', 'Look up flight times for Friday');
track(SHOP, dec(2, 14), 60, 'reviews', 'Notify product owners on @mentions in review comments');
track(BILLING, dec(2, 14, 15), 45, 'webhooks', 'Log failed webhook deliveries for support');
await submitBatch(dataDir, dec(2, 19), [
  (t) => ({ action: 'set_time', row: rowOf(t, FEATURES.checkout[0]), minutes: 120 }),
  { action: 'add', project: 'Billing API', date: '2026-12-01', minutes: 60, title: 'Client call: invoice requirements', description: 'Call with the client to agree the invoice layout and tax rules.' },
  (t) => ({ action: 'drop', row: rowOf(t, FEATURES.personal[0]) }),
]);

// Wed 2 Dec evening, submitted later: same feature and day as an existing row, so it becomes a second row.
track(SHOP, dec(2, 21), 40, 'reviews', 'Add moderation flags to review comments');
// Tue 1 Dec late night into Wed: split at midnight into two days.
// Thu 3 Dec: sick leave. 25 Dec: Christmas holiday (marked ahead of time).
saveDayLabels(dataDir, [{ date: '2026-12-03', kind: 'leave', note: 'sick' }, { date: '2026-12-25', kind: 'holiday', note: 'Christmas' }]);
track(MOBILE, dec(1, 23, 10), 90, 'offline', 'Queue orders placed while offline');
// Fri 4 Dec: a long session, and a tiny task rounded up to the 15-minute minimum.
track(MOBILE, dec(4, 10), 185, 'offline', 'Sync queued orders when the app comes back online');
track(BILLING, dec(4, 15), 12, 'notes', 'Write release notes for v2.3');
// The mobile project is renamed, so its tab is renamed too.
await submitBatch(dataDir, dec(4, 18), [{ action: 'rename_project', project: 'Mobile App', name: 'Acme Mobile' }]);

// Sat 5 Dec: weekend work, kept on Saturday.
track(SHOP, dec(5, 10), 45, 'hotfix', 'Cart totals are off by a cent in some currencies');
const last = await submitBatch(dataDir, dec(5, 13));

fs.rmSync(dataDir, { recursive: true, force: true });
console.log(`\nSample folder: ${last.url}`);

// Stripe helpers. Price IDs default to the live prices created on 2026-09-17; override with env vars if they change.
const Stripe = require('stripe');
const { PLANS, normalizeKey } = require('./plans.cjs');

const PRICE_BY_PLAN = {
  writer: process.env.STRIPE_PRICE_WRITER || 'price_1UGom2JQCQqMQG9fTrI1RORJ',
  writer_pro: process.env.STRIPE_PRICE_WRITER_PRO || 'price_1UGom3JQCQqMQG9fN7kPFfGo',
  professional: process.env.STRIPE_PRICE_PROFESSIONAL || 'price_1UGom3JQCQqMQG9fUy7jtv1R',
  org_solo: process.env.STRIPE_PRICE_ORG_SOLO || 'price_1UGom4JQCQqMQG9feDrpPHmh',
  small_team: process.env.STRIPE_PRICE_SMALL_TEAM || 'price_1UGom4JQCQqMQG9fz5GpSAaz',
  large_team: process.env.STRIPE_PRICE_LARGE_TEAM || 'price_1UGom5JQCQqMQG9fSHmB0b6h',
  company: process.env.STRIPE_PRICE_COMPANY || 'price_1UGom5JQCQqMQG9fBDwMf92v',
};
// One-off purchase: an extra AI reviewer run. Create this once in Stripe as a product with a
// $1.99 one-time price and put the price id in STRIPE_PRICE_EXTRA_REVIEW. Nothing is ever created
// at checkout time.
const PRICE_EXTRA_REVIEW = process.env.STRIPE_PRICE_EXTRA_REVIEW || null;

// Add-ons ride on the same subscription as a second line. Create the product and a flat monthly
// price in Stripe and put the id in the env var; null means the add-on cannot be bought, which
// is also how one stays unsellable while it is still being built.
const PRICE_BY_ADDON = {
  // Created 2026-11-30: Merge - RFP responses (add-on), $19.99 a month per workspace.
  rfp: process.env.STRIPE_PRICE_RFP || 'price_1UhbHmJQCQqMQG9fL5aWnh8G',
};

const PLAN_BY_PRICE = Object.fromEntries(Object.entries(PRICE_BY_PLAN).map(([k, v]) => [v, k]));
const ADDON_BY_PRICE = Object.fromEntries(Object.entries(PRICE_BY_ADDON).filter(([, v]) => v).map(([k, v]) => [v, k]));

// A subscription now carries a plan line and possibly add-on lines, and Stripe promises nothing
// about their order. Every read of items.data[0] was safe only while there was exactly one line;
// the plan is found by its price instead. The fallbacks matter for a subscription on a price
// that is no longer in the table, such as one bought before a price was rotated.
function planItem(sub) {
  const items = (sub && sub.items && sub.items.data) || [];
  return items.find(i => PLAN_BY_PRICE[i.price.id]) || items.find(i => !ADDON_BY_PRICE[i.price.id]) || items[0] || null;
}

function addonItemsOf(sub) {
  const items = (sub && sub.items && sub.items.data) || [];
  return items.filter(i => ADDON_BY_PRICE[i.price.id]);
}
const PORTAL_CONFIG = process.env.STRIPE_PORTAL_CONFIG || 'bpc_1UGom8JQCQqMQG9fwkJXfcwP';

let client = null;
function stripe() {
  if (!process.env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is not configured');
  if (!client) client = new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: '2024-06-20' });
  return client;
}
function configured() { return Boolean(process.env.STRIPE_SECRET_KEY); }
function perSeat(planKey) { return PLANS[planKey] && PLANS[planKey].per === 'person'; }

module.exports = { stripe, configured, PRICE_BY_PLAN, PRICE_EXTRA_REVIEW, PRICE_BY_ADDON, PLAN_BY_PRICE, ADDON_BY_PRICE, planItem, addonItemsOf, PORTAL_CONFIG, perSeat, normalizeKey };

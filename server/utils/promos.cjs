// Promo codes handed out at events and through partners.
//
// One code buys one thing: a free month of the full trial plan with no card. It is run as a
// pilot, the same machinery staff use to comp a workspace by hand, so it needs no billing of its
// own, warns the workspace a week before it lapses, and lands it on Free with nothing charged.
//
// A promo REPLACES the 14-day trial rather than stacking on it. A month is the whole offer, so a
// promo signup gets 30 days instead of 14, not 44.
//
// Adding a code is a line in this table. Retiring one early is deleting the line or moving its
// date into the past; a workspace that already redeemed it keeps the pilot it was given, because
// the offer lives on the workspace from then on and not in this file.
const prisma = require('./prisma.cjs');

const PROMOS = {
  ENTREPRENISTA26: {
    code: 'ENTREPRENISTA26',
    partner: 'Entrepreneurista',
    months: 1,
    offer: 'your first month free, no card needed',
    // Inclusive of the last day, in UTC. A code read off a slide after this date is simply not a
    // code any more: signup still works, on the ordinary trial.
    expiresAt: '2026-12-31T23:59:59.999Z',
    // How many workspaces may ever redeem it. A public code travels further than the room it was
    // given out in, and this is what stops a leaked one costing an unbounded number of free
    // months. Redemptions are counted from Company.promoCode, so the count is the truth about
    // who actually used it rather than a tally kept beside it.
    maxRedemptions: 50,
  },
};

// A pilot is measured in 30-day months everywhere else in the app (staff.cjs), so a promo month
// is the same 30 days. One definition of a month, wherever free access is granted.
const DAYS_PER_MONTH = 30;

// Returns the promo, marked expired or not, or null when the code is not one of ours. The caller
// decides what to do with an expired code: the signup page says so plainly rather than calling it
// invalid, because the difference matters to someone holding a flyer.
function findPromo(code, now = new Date()) {
  const key = String(code || '').trim().toUpperCase();
  const promo = PROMOS[key];
  if (!promo) return null;
  return { ...promo, expired: Boolean(promo.expiresAt && new Date(promo.expiresAt) <= now) };
}

// The Company fields that redeem a promo: a free pilot on the trial plan that reverts to Free.
//
// The STORED plan is 'free' and the paid access comes entirely from pilotPlan, which planFor
// reads while the pilot is live. That matters: if the stored plan were the paid one with no
// trialEndsAt, then the moment pilotEndsAt passed the workspace would read as a full paid plan
// with nothing to expire -- free Premium until the nightly cron happened to run, and free
// Premium forever if it ever stopped running. Storing 'free' makes the pilot the only thing
// granting access, so it lapses on its own date whether or not any cron fires.
//
// trialEndsAt is cleared on purpose: the pilot is the free period now, and a leftover trial date
// would have planFor report a trial that had already been superseded.
function promoGrant(promo, kind, trialPlan, now = new Date()) {
  return {
    plan: 'free',
    trialEndsAt: null,
    pilotPlan: trialPlan,
    pilotEndsAt: new Date(now.getTime() + promo.months * DAYS_PER_MONTH * 864e5),
    pilotRevertsTo: 'free',
    pilotWarnedAt: null,
    pilotEndedAt: null,
    promoCode: promo.code,
    compNote: `${promo.code} (${promo.partner})`,
  };
}

// findPromo plus the part that needs the database: how many workspaces have redeemed it, and
// whether that is all of them. `client` takes a transaction when the caller has one, so the count
// that decides a signup is read inside the same transaction that writes it.
//
// Two signups landing in the same instant can both read 49 and both go through, so the cap is
// honoured within a workspace or two rather than to the exact unit. That is the right trade here:
// the cap exists to bound a leaked code, not to meter a scarce good, and the alternative is
// locking the whole table on every signup.
async function promoStatus(code, client = prisma, now = new Date()) {
  const promo = findPromo(code, now);
  if (!promo) return null;
  const used = await client.company.count({ where: { promoCode: promo.code } });
  const full = Boolean(promo.maxRedemptions && used >= promo.maxRedemptions);
  return { ...promo, used, full, left: promo.maxRedemptions ? Math.max(0, promo.maxRedemptions - used) : null, usable: !promo.expired && !full };
}

module.exports = { PROMOS, findPromo, promoStatus, promoGrant, DAYS_PER_MONTH };

const express = require('express');
const router = express.Router();
const prisma = require('../utils/prisma.cjs');
const { sendEmail, appUrl, layout, button, unsubscribeFooter } = require('../utils/email.cjs');
const { notify } = require('../utils/notify.cjs');
const { TRIAL_PLAN_BY_KIND, PLANS, AI_LIMITS, FEATURE_LABELS, planFor, COMPANY_PLAN_SELECT } = require('../utils/plans.cjs');
const { similarity, answeredQuestions } = require('../utils/similar.cjs');
const TRIAL_PLANS = Object.values(TRIAL_PLAN_BY_KIND);

// Vercel Cron calls this daily (see server/vercel.json). Protected by CRON_SECRET.
function authorized(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return req.headers.authorization === `Bearer ${secret}` || req.query.key === secret;
}

async function adminsOf(companyId) {
  return prisma.user.findMany({ where: { companyId, role: 'admin', isApproved: true }, select: { email: true, name: true, username: true } });
}

router.get('/trial-emails', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ msg: 'Unauthorized' });
  const now = new Date();
  const soon = new Date(now.getTime() + 3 * 24 * 3600 * 1000);
  let reminders = 0; let ended = 0;
  try {
    const reminderDue = await prisma.company.findMany({ where: { plan: { in: TRIAL_PLANS }, trialEndsAt: { gt: now, lte: soon }, trialReminderSentAt: null, OR: [{ compedUntil: null }, { compedUntil: { lte: now } }] }, select: { id: true, name: true, trialEndsAt: true } });
    for (const c of reminderDue) {
      const admins = await adminsOf(c.id);
      for (const a of admins) {
        await sendEmail({
          to: a.email,
          subject: `Your Merge trial ends in 3 days`,
          html: layout('3 days left on your trial', `<p>Hi ${a.name || a.username}, your trial for <strong>${c.name}</strong> ends on ${new Date(c.trialEndsAt).toDateString()}.</p><p>After that, your workspace moves to the Free plan: one grant, no AI. Teammates, approvals, Ask Merge, and the AI reviewer pause until you choose a plan.</p>${button(appUrl('/app/settings#plan'), 'Choose a plan')}`),
          text: `Your Merge Premium trial for ${c.name} ends on ${new Date(c.trialEndsAt).toDateString()}. Choose a plan: ${appUrl('/app/settings#plan')}`,
        });
      }
      await prisma.company.update({ where: { id: c.id }, data: { trialReminderSentAt: now } });
      reminders += 1;
    }

    const endedDue = await prisma.company.findMany({ where: { plan: { in: TRIAL_PLANS }, trialEndsAt: { lte: now }, trialEndedSentAt: null, OR: [{ compedUntil: null }, { compedUntil: { lte: now } }] }, select: { id: true, name: true } });
    for (const c of endedDue) {
      const admins = await adminsOf(c.id);
      for (const a of admins) {
        await sendEmail({
          to: a.email,
          subject: `Your Merge trial has ended — you're on the Free plan`,
          html: layout('Your trial has ended', `<p>Hi ${a.name || a.username}, the trial for <strong>${c.name}</strong> is over and the workspace is now on the Free plan.</p><p>Everything you wrote is still there. You keep your one grant and can download it. To bring back AI, teammates, approvals, and unlimited grants, pick a plan any time.</p>${button(appUrl('/app/settings#plan'), 'See plans')}`),
          text: `Your Merge trial for ${c.name} has ended. The workspace is on the Free plan. See plans: ${appUrl('/app/settings#plan')}`,
        });
      }
      await prisma.company.update({ where: { id: c.id }, data: { trialEndedSentAt: now } });
      ended += 1;
    }
    res.json({ reminders, ended });
  } catch (err) {
    console.error('Cron error:', err);
    res.status(500).json({ msg: 'Cron failed' });
  }
});

// --- Deadline reminders -------------------------------------------------
// One email per person per milestone, counting down to a project's due date. Recipients are the
// owner and anyone holding an unsubmitted question, so nobody is told about work that is not theirs.
const MILESTONES = [30, 14, 7, 3, 1, 0];

// Question text and project names are user-written, so escape before they go into an email body.
function esc(str) {
  return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function daysUntil(date, now) {
  const a = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const b = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((a - b) / 86400000);
}

// The closer it gets the louder the email: color, banner and subject line all shift.
function dueWording(days, when) {
  if (days === 0) return { subject: 'is due TODAY', heading: 'Due today', tone: 'urgent', banner: 'Due today', bannerSub: when };
  if (days === 1) return { subject: 'is due tomorrow', heading: 'Due tomorrow', tone: 'urgent', banner: 'Due tomorrow', bannerSub: when };
  if (days <= 3) return { subject: `is due in ${days} days`, heading: `Due in ${days} days`, tone: 'urgent', banner: `${days} days left`, bannerSub: `Due ${when}` };
  if (days <= 7) return { subject: `is due in ${days} days`, heading: `Due in ${days} days`, tone: 'soon', banner: `${days} days left`, bannerSub: `Due ${when}` };
  return { subject: `is due in ${days} days`, heading: `Due in ${days} days — ${when}`, tone: 'normal' };
}

async function runDeadlineReminders(now) {
  const horizon = new Date(now.getTime() + (MILESTONES[0] + 1) * 86400000);
  const projects = await prisma.project.findMany({
    where: {
      deadlineDate: { not: null, lte: horizon, gte: new Date(now.getTime() - 86400000) },
      isCompleted: false,
      isArchived: false,
      companyId: { not: null },
    },
    select: {
      id: true, name: true, deadlineDate: true, deadlineReminderDay: true, companyId: true,
      owner: { select: { id: true, companyId: true, email: true, name: true, username: true, deadlineEmails: true } },
      questions: {
        select: {
          text: true, status: true, answer: true,
          assignedTo: { select: { id: true, companyId: true, email: true, name: true, username: true, deadlineEmails: true } },
        },
      },
      company: { select: { kind: true } },
    },
  });

  let sent = 0; let projectsNotified = 0;
  for (const p of projects) {
    const days = daysUntil(new Date(p.deadlineDate), now);
    if (days < 0) continue;
    // The tightest milestone we have reached and not already sent for this project. MILESTONES runs
    // high to low, so the last match is the closest one — a project 2 days out jumps straight to the
    // 3-day notice rather than working through 7 first.
    const reached = MILESTONES.filter(m => days <= m && (p.deadlineReminderDay === null || m < p.deadlineReminderDay));
    if (!reached.length) continue;
    const milestone = reached[reached.length - 1];

    const writerMode = p.company && p.company.kind === 'writer';
    const isOpen = q => (writerMode ? !(q.answer && q.answer.trim()) : q.status !== 'submitted');
    const open = p.questions.filter(isOpen);
    const total = p.questions.length;

    // The owner always hears about it; teammates only when they are holding something.
    const byUser = new Map();
    if (p.owner && p.owner.deadlineEmails !== false) byUser.set(p.owner.id, { user: p.owner, mine: [] });
    for (const q of open) {
      const u = q.assignedTo;
      if (!u || u.deadlineEmails === false) continue;
      if (!byUser.has(u.id)) byUser.set(u.id, { user: u, mine: [] });
      byUser.get(u.id).mine.push(q.text);
    }
    if (p.owner && byUser.has(p.owner.id)) {
      byUser.get(p.owner.id).mine = open.filter(q => q.assignedTo && q.assignedTo.id === p.owner.id).map(q => q.text);
    }

    const when = new Date(p.deadlineDate).toDateString();
    const words = dueWording(days, when); // wording uses the real day count, not the milestone
    const link = appUrl(`/app/projects/${p.id}`);

    for (const { user, mine } of byUser.values()) {
      const state = total === 0
        ? '<p>No questions have been added to it yet.</p>'
        : open.length === 0
          ? `<p>Good news: all ${total} answers are in.</p>`
          : `<p><strong>${open.length}</strong> of ${total} answers ${open.length === 1 ? 'is' : 'are'} still open.</p>`;
      const yours = mine.length
        ? `<p>Assigned to you:</p><ul>${mine.slice(0, 8).map(t => `<li>${esc(t.length > 120 ? `${t.slice(0, 117)}…` : t)}</li>`).join('')}</ul>${mine.length > 8 ? `<p>…and ${mine.length - 8} more.</p>` : ''}`
        : '';
      await notify({
        user, companyId: p.companyId, type: 'deadline',
        title: `${p.name} ${words.subject}`,
        body: open.length ? `${open.length} of ${total} answers still open${mine.length ? ` · ${mine.length} assigned to you` : ''}.` : 'All answers are in.',
        link: `/app/projects/${p.id}`,
        list: 'deadlines',
        email: {
        because: 'you own this grant or have a question assigned to you',
        subject: `${p.name} ${words.subject}`,
        html: layout(words.heading, `<p>Hi ${esc(user.name || user.username)},</p><p><strong>${esc(p.name)}</strong> is due ${when}.</p>${state}${yours}${button(link, words.tone === 'urgent' ? 'Finish it now' : 'Open the project', { tone: words.tone })}`, {
          tone: words.tone,
          banner: words.banner,
          bannerSub: words.bannerSub,
          preview: `${open.length ? `${open.length} of ${total} answers still open` : 'All answers are in'} · due ${when}`,
        }),
        text: `${p.name} is due ${when}. ${open.length ? `${open.length} of ${total} answers still open.` : 'All answers are in.'} ${link}`,
        },
      });
      sent += 1;
    }

    await prisma.project.update({ where: { id: p.id }, data: { deadlineReminderDay: milestone } });
    projectsNotified += 1;
  }
  return { projects: projectsNotified, emails: sent };
}

router.get('/deadline-reminders', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ msg: 'Unauthorized' });
  try {
    res.json(await runDeadlineReminders(new Date()));
  } catch (err) {
    console.error('Deadline reminder cron error:', err);
    res.status(500).json({ msg: 'Cron failed' });
  }
});


// --- Weekly deadline digest ------------------------------------------------
// Five business days before a grant is due, tell the people working on it what is still open
// and — the useful part — which of those questions the workspace has already answered
// somewhere else. Only on the plans that include it.

// Business days, so a Monday deadline warns on the Monday before rather than over a weekend.
function businessDaysUntil(date, now) {
  const a = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const b = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  if (b <= a) return 0;
  let days = 0;
  for (let t = a + 86400000; t <= b; t += 86400000) {
    const d = new Date(t).getUTCDay();
    if (d !== 0 && d !== 6) days += 1;
  }
  return days;
}

const DIGEST_AT = 5; // business days out

async function runDeadlineDigests(now) {
  const projects = await prisma.project.findMany({
    where: {
      deadlineDate: { not: null, gte: new Date(now.getTime() - 86400000) },
      isCompleted: false,
      isArchived: false,
      companyId: { not: null },
    },
    select: {
      id: true, name: true, deadlineDate: true, companyId: true, details: true,
      owner: { select: { id: true, companyId: true, email: true, name: true, username: true, deadlineEmails: true } },
      questions: { select: { id: true, text: true, status: true, answer: true, section: true } },
      company: { select: { id: true, kind: true, ...COMPANY_PLAN_SELECT } },
    },
  });

  let sent = 0; let digests = 0;
  for (const p of projects) {
    if (businessDaysUntil(new Date(p.deadlineDate), now) !== DIGEST_AT) continue;
    if (!p.company || !planFor(p.company).features.includes('deadline_digest')) continue;
    // Once per project. A grant re-dated into the window gets a fresh one.
    const marker = `digest:${new Date(p.deadlineDate).toISOString().slice(0, 10)}`;
    if (p.details && p.details.deadlineDigestSentFor === marker) continue;

    const writerMode = p.company.kind === 'writer';
    const open = p.questions.filter(q => (writerMode ? !(q.answer && q.answer.trim()) : q.status !== 'submitted'));
    if (!open.length) continue;

    // What the workspace has already written, scored against each open question. The same
    // matching the answer bank uses, so the suggestions here are the ones they would find.
    const pool = await answeredQuestions(p.companyId).catch(() => []);
    const reusable = [];
    for (const q of open) {
      let best = null;
      for (const r of pool) {
        if (r.id === q.id) continue;
        const score = similarity(q.text, r.text);
        if (score >= 0.45 && (!best || score > best.score)) best = { score, from: r };
      }
      if (best) reusable.push({ q, ...best });
    }

    const when = new Date(p.deadlineDate).toDateString();
    const link = appUrl(`/app/projects/${p.id}`);
    const people = [p.owner, ...(await adminsWithIds(p.companyId))]
      .filter(Boolean)
      .filter((u, i, a) => a.findIndex(x => x.id === u.id) === i)
      .filter(u => u.deadlineEmails !== false);

    const openList = `<ul>${open.slice(0, 12).map(q => `<li>${esc(q.text.length > 110 ? `${q.text.slice(0, 107)}…` : q.text)}</li>`).join('')}</ul>${open.length > 12 ? `<p>…and ${open.length - 12} more.</p>` : ''}`;
    const reuseBlock = reusable.length
      ? `<p><strong>${reusable.length} of these you have answered before.</strong> Merge found a close match in your answer bank for each — open the question and the suggestion is right there.</p><ul>${reusable.slice(0, 8).map(r => `<li>${esc(r.q.text.length > 80 ? `${r.q.text.slice(0, 77)}…` : r.q.text)}<br><span style="color:#6b6b6b">matches “${esc(r.from.text.length > 70 ? `${r.from.text.slice(0, 67)}…` : r.from.text)}” from ${esc(r.from.project ? r.from.project.name : 'an earlier grant')}</span></li>`).join('')}</ul>`
      : '<p>None of the open questions closely match anything in your answer bank yet.</p>';

    for (const user of people) {
      await notify({
        user, companyId: p.companyId, type: 'deadline',
        title: `${p.name} is due in a week`,
        body: `${open.length} question${open.length === 1 ? '' : 's'} still open${reusable.length ? ` · ${reusable.length} can reuse a past answer` : ''}.`,
        link: `/app/projects/${p.id}`,
        list: 'deadlines',
        email: {
          because: 'you own this grant or administer this workspace',
          subject: `${p.name}: ${open.length} question${open.length === 1 ? '' : 's'} left, due ${when}`,
          html: layout('Five working days to go', `<p>Hi ${esc(user.name || user.username)},</p><p><strong>${esc(p.name)}</strong> is due ${when} — five working days away.</p><p><strong>${open.length}</strong> question${open.length === 1 ? ' is' : 's are'} still open:</p>${openList}${reuseBlock}${button(link, 'Open the project', { tone: 'soon' })}`, {
            tone: 'soon',
            banner: '5 working days left',
            bannerSub: `Due ${when}`,
            preview: `${open.length} still open${reusable.length ? `, ${reusable.length} can reuse a past answer` : ''}`,
          }),
          text: `${p.name} is due ${when}. ${open.length} question(s) still open${reusable.length ? `, ${reusable.length} of which match an answer you already have` : ''}. ${link}`,
        },
      });
      sent += 1;
    }

    await prisma.project.update({ where: { id: p.id }, data: { details: { ...(p.details || {}), deadlineDigestSentFor: marker } } });
    digests += 1;
  }
  return { digests, emails: sent };
}

async function adminsWithIds(companyId) {
  return prisma.user.findMany({
    where: { companyId, role: 'admin', isApproved: true },
    select: { id: true, companyId: true, email: true, name: true, username: true, deadlineEmails: true },
  });
}

router.get('/deadline-digests', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ msg: 'Unauthorized' });
  try {
    res.json(await runDeadlineDigests(new Date()));
  } catch (err) {
    console.error('Deadline digest cron error:', err);
    res.status(500).json({ msg: 'Cron failed' });
  }
});

// --- Did you send it? -----------------------------------------------------
// Two days after a grant's submission date, and again at five, the person who created it is
// asked to mark it complete. Nobody remembers to close a grant the week they send it, and an
// open one costs them twice: it sits in the active list looking like work, and its answers never
// reach the answer bank, where the next application would have found them.
//
// Only the creator is asked. Marking it complete is their call, and a reminder sent to the whole
// team is a reminder everyone assumes somebody else will act on.
const COMPLETION_NUDGES = [2, 5];
// Switching this on should not mail somebody about every grant they have ever left open, so only
// recently-due ones are in scope. A grant older than this is history, not a loose end.
const COMPLETION_WINDOW_DAYS = 14;

// The marker carries the due date, so a grant re-dated to a new deadline is asked about again
// rather than staying silent on the strength of a nudge sent for the old one.
const completionMark = (deadline, day) => `${new Date(deadline).toISOString().slice(0, 10)}:${day}`;

async function runCompletionNudges(now) {
  const oldest = new Date(now.getTime() - COMPLETION_WINDOW_DAYS * 86400000);
  const projects = await prisma.project.findMany({
    where: {
      deadlineDate: { not: null, lt: now, gte: oldest },
      isCompleted: false,
      isArchived: false,
      companyId: { not: null },
    },
    select: {
      id: true, name: true, deadlineDate: true, companyId: true, details: true,
      owner: { select: { id: true, companyId: true, email: true, name: true, username: true, deadlineEmails: true } },
      questions: { select: { status: true, answer: true } },
      company: { select: { kind: true } },
    },
  });

  let sent = 0;
  for (const p of projects) {
    if (!p.owner) continue;
    const since = -daysUntil(new Date(p.deadlineDate), now);
    const prev = (p.details || {}).completionNudge || '';
    const [prevDate, prevDay] = String(prev).split(':');
    const last = prevDate === new Date(p.deadlineDate).toISOString().slice(0, 10) ? Number(prevDay) : 0;
    // The furthest milestone reached that has not been sent for this due date. A day the cron
    // missed does not swallow the nudge: the five-day one still goes out on day six.
    const due = COMPLETION_NUDGES.filter(m => since >= m && m > last);
    if (!due.length) continue;
    const day = due[due.length - 1];

    const writerMode = p.company && p.company.kind === 'writer';
    const open = p.questions.filter(q => (writerMode ? !(q.answer && q.answer.trim()) : q.status !== 'submitted'));
    const when = new Date(p.deadlineDate).toDateString();
    const link = appUrl(`/app/projects/${p.id}`);
    const second = day >= 5;

    // What is actually true about the grant decides the wording. Telling somebody to close a
    // grant that still has four questions open would be telling them the wrong thing.
    const state = open.length
      ? `<p>It still has <strong>${open.length}</strong> unanswered question${open.length === 1 ? '' : 's'}, so if it did not go out, that is the place to pick it back up.</p>`
      : '<p>Every answer in it is in, so if you sent it, it is ready to close.</p>';

    await notify({
      user: p.owner, companyId: p.companyId, type: 'deadline',
      title: second ? `Still open: ${p.name}` : `Did you send ${p.name}?`,
      body: `Due ${when}. Mark it complete and it moves to Past proposals, and its answers join your answer bank.`,
      link: `/app/projects/${p.id}`,
      list: 'deadlines',
      email: {
        because: 'you created this grant',
        subject: second ? `${p.name} is still open — did you send it?` : `Did you send ${p.name}?`,
        html: layout(second ? 'Still waiting to be closed' : 'Did this one go out?', `<p>Hi ${esc(p.owner.name || p.owner.username)},</p>
<p><strong>${esc(p.name)}</strong> was due ${when}, ${second ? 'five days ago, and it is still sitting in your active list' : 'two days ago'}.</p>
${state}
<p>If you submitted it, mark it complete. It moves to Past proposals, and every answer in it joins your answer bank, where the next application can reuse them.</p>
${button(link, 'Open it and mark it complete', { tone: second ? 'soon' : 'normal' })}
<p style="font-size:13px;color:#6b6b6e">Still waiting to hear back from the funder? Leave it open — this is the last time we will ask about this one.</p>`, {
          tone: second ? 'soon' : 'normal',
          preview: `Due ${when} · ${open.length ? `${open.length} question${open.length === 1 ? '' : 's'} still open` : 'all answers in'}`,
        }),
        text: `${p.name} was due ${when}. If you sent it, mark it complete and it moves to Past proposals with its answers in your answer bank: ${link}`,
      },
    });

    await prisma.project.update({
      where: { id: p.id },
      data: { details: { ...(p.details || {}), completionNudge: completionMark(p.deadlineDate, day) } },
    });
    sent += 1;
  }
  return { nudged: sent };
}

router.get('/completion-nudges', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ msg: 'Unauthorized' });
  try { res.json(await runCompletionNudges(new Date())); }
  catch (err) { console.error('Completion nudge cron error:', err); res.status(500).json({ msg: 'Cron failed' }); }
});

// --- Pilots ---------------------------------------------------------------
// Warn a week out, then land the workspace on the plan the pilot was set to revert to. A workspace
// with a live subscription keeps that plan; one without is moved to Free and asked to pick, since
// we cannot charge a card we do not have.
async function runPilots(now) {
  const soon = new Date(now.getTime() + 7 * 864e5);
  let warned = 0, ended = 0;

  const warnDue = await prisma.company.findMany({
    where: { pilotEndsAt: { gt: now, lte: soon }, pilotWarnedAt: null },
    select: { id: true, name: true, pilotEndsAt: true, pilotPlan: true, pilotRevertsTo: true },
  });
  for (const c of warnDue) {
    const next = PLANS[c.pilotRevertsTo || 'free'] || PLANS.free;
    for (const a of await adminsOf(c.id)) {
      await sendEmail({
        to: a.email,
        subject: `Your Merge pilot ends ${new Date(c.pilotEndsAt).toDateString()}`,
        html: layout('Your pilot is nearly up', `<p>Hi ${a.name || a.username}, the free pilot for <strong>${c.name}</strong> ends on ${new Date(c.pilotEndsAt).toDateString()}.</p><p>After that the workspace moves to <strong>${next.name}</strong>${next.price ? ` at $${next.price}${next.per === 'person' ? ' per person' : ''} a month` : ''}. Everything you have written stays exactly where it is.</p><p>Add a card before then and nothing changes for your team.</p>${button(appUrl('/app/settings#plan'), 'Set up billing')}`),
        text: `The free pilot for ${c.name} ends ${new Date(c.pilotEndsAt).toDateString()}. It then moves to ${next.name}. Set up billing: ${appUrl('/app/settings#plan')}`,
      });
    }
    await prisma.company.update({ where: { id: c.id }, data: { pilotWarnedAt: now } });
    warned += 1;
  }

  const endDue = await prisma.company.findMany({
    where: { pilotEndsAt: { lte: now }, pilotEndedAt: null },
    select: { id: true, name: true, pilotRevertsTo: true, stripeSubscriptionId: true, subscriptionStatus: true },
  });
  for (const c of endDue) {
    const hasSub = c.stripeSubscriptionId && ['active', 'trialing', 'past_due'].includes(c.subscriptionStatus);
    const target = hasSub && PLANS[c.pilotRevertsTo] ? c.pilotRevertsTo : 'free';
    const next = PLANS[target];
    await prisma.company.update({ where: { id: c.id }, data: { plan: target, pilotEndsAt: null, pilotPlan: null, pilotRevertsTo: null, pilotEndedAt: now, compedUntil: null } });
    for (const a of await adminsOf(c.id)) {
      await sendEmail({
        to: a.email,
        subject: hasSub ? `Your Merge pilot has ended — you're on ${next.name}` : 'Your Merge pilot has ended',
        html: layout('Your pilot has ended', hasSub
          ? `<p>Hi ${a.name || a.username}, the pilot for <strong>${c.name}</strong> is over and the workspace is now on <strong>${next.name}</strong>. Billing picks up from here.</p><p>Nothing you wrote has changed.</p>${button(appUrl('/app/settings#plan'), 'See your plan')}`
          : `<p>Hi ${a.name || a.username}, the pilot for <strong>${c.name}</strong> is over. There is no card on the account, so the workspace is on the Free plan for now.</p><p>Everything you wrote is still there. Pick a plan whenever you are ready and your team picks up exactly where it left off.</p>${button(appUrl('/app/settings#plan'), 'Choose a plan')}`),
        text: hasSub ? `The pilot for ${c.name} has ended. The workspace is now on ${next.name}.` : `The pilot for ${c.name} has ended and the workspace is on the Free plan. Choose a plan: ${appUrl('/app/settings#plan')}`,
      });
    }
    ended += 1;
  }
  return { warned, ended };
}

router.get('/pilots', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ msg: 'Unauthorized' });
  try { res.json(await runPilots(new Date())); }
  catch (err) { console.error('Pilot cron error:', err); res.status(500).json({ msg: 'Cron failed' }); }
});

// --- Paying for more than they use ---------------------------------------
// A workspace on a big per-seat plan that has shrunk below the next plan down is quietly
// overpaying. Tell them, with the numbers and what they would lose, rather than banking it.
const CHEAPER = { large_team: 'small_team', company: 'large_team' };
const NUDGE_EVERY_DAYS = 60;

function planDifferences(fromKey, toKey) {
  const from = PLANS[fromKey], to = PLANS[toKey];
  const lostFeatures = from.features.filter(f => !to.features.includes(f)).map(f => FEATURE_LABELS[f]).filter(Boolean);
  const rows = [];
  const a = AI_LIMITS[fromKey] || {}, b = AI_LIMITS[toKey] || {};
  const seatRate = (r) => (r && (r.monthPerSeat || r.month)) || 0;
  for (const [key, label] of [['chat', 'Ask Merge messages'], ['draft', 'Drafted answers'], ['review', 'AI reviewer runs']]) {
    const x = seatRate(a[key]), y = seatRate(b[key]);
    if (x !== y) rows.push(`${label}: ${x} → ${y} per person a month`);
  }
  const seats = `People: up to ${from.limits.seats ?? 'unlimited'} → up to ${to.limits.seats ?? 'unlimited'}`;
  return { lostFeatures, rows, seats };
}

async function runPlanFitChecks(now) {
  const cutoff = new Date(now.getTime() - NUDGE_EVERY_DAYS * 864e5);
  const companies = await prisma.company.findMany({
    where: {
      plan: { in: Object.keys(CHEAPER) },
      stripeSubscriptionId: { not: null },
      subscriptionStatus: { in: ['active', 'past_due'] },
      OR: [{ downgradeNudgeAt: null }, { downgradeNudgeAt: { lt: cutoff } }],
    },
    select: { id: true, name: true, plan: true, pilotEndsAt: true, compedUntil: true },
  });
  let sent = 0;
  for (const c of companies) {
    if (c.pilotEndsAt && new Date(c.pilotEndsAt) > now) continue;   // on a pilot, not paying per seat
    if (c.compedUntil && new Date(c.compedUntil) > now) continue;
    const toKey = CHEAPER[c.plan];
    const seats = await prisma.user.count({ where: { companyId: c.id, isApproved: true } });
    const fits = PLANS[toKey].limits.seats;
    if (seats >= fits) continue;                                     // still too big for the cheaper plan

    const from = PLANS[c.plan], to = PLANS[toKey];
    const now$ = from.price * seats, new$ = to.price * seats;
    const saving = now$ - new$;
    if (saving <= 0) continue;
    const d = planDifferences(c.plan, toKey);

    for (const a of await adminsOf(c.id)) {
      await sendEmail({
        to: a.email,
        subject: `${c.name} could save $${saving.toFixed(2)} a month on Merge`,
        html: layout('You may be on a bigger plan than you need', `<p>Hi ${a.name || a.username},</p>
<p><strong>${c.name}</strong> has ${seats} ${seats === 1 ? 'person' : 'people'} on <strong>${from.name}</strong>, which is built for up to ${from.limits.seats}. <strong>${to.name}</strong> covers up to ${to.limits.seats} and would cost you <strong>$${new$.toFixed(2)}</strong> a month instead of $${now$.toFixed(2)} — a saving of <strong>$${saving.toFixed(2)} a month</strong>, or $${(saving * 12).toFixed(2)} a year.</p>
<p><strong>What changes if you switch</strong></p>
<ul>${[d.seats, ...d.rows].map(r => `<li>${r}</li>`).join('')}${d.lostFeatures.map(f => `<li>You would lose ${f}</li>`).join('')}</ul>
<p>Nothing you have written is affected either way, and you can move back up whenever you add people.</p>
${button(appUrl('/app/settings#plan'), `Switch to ${to.name}`)}
<p style="font-size:13px;color:#6b6b6e">Happy where you are? Ignore this — we will not ask again for a couple of months.</p>`),
        text: `${c.name} has ${seats} people on ${from.name}. ${to.name} covers up to ${to.limits.seats} and would cost $${new$.toFixed(2)} a month instead of $${now$.toFixed(2)}, saving $${saving.toFixed(2)}. ${appUrl('/app/settings#plan')}`,
      });
    }
    await prisma.company.update({ where: { id: c.id }, data: { downgradeNudgeAt: now } });
    sent += 1;
  }
  return { nudged: sent };
}

router.get('/plan-fit', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ msg: 'Unauthorized' });
  try { res.json(await runPlanFitChecks(new Date())); }
  catch (err) { console.error('Plan fit cron error:', err); res.status(500).json({ msg: 'Cron failed' }); }
});

// --- Monthly owner report ------------------------------------------------
// Runs on the 1st and reports the month that just finished.
const { monthlySummary } = require('../utils/monthlyReport.cjs');
const FEATURE = { chat: 'Ask Merge', draft: 'Help me answer this', review: 'AI reviewer', profile: 'Profile import' };
const money = (n) => `$${(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function reportHtml(s, label) {
  const row = (k, v, note) => `<tr><td style="padding:6px 16px 6px 0;color:#6b6b6e;white-space:nowrap">${k}</td><td style="padding:6px 0;font-weight:600;color:#0b2d65">${v}</td><td style="padding:6px 0 6px 12px;color:#9a9a9e;font-size:13px">${note || ''}</td></tr>`;
  const feats = Object.entries(s.byFeature).sort((a, b) => b[1].spend - a[1].spend)
    .map(([k, v]) => `<li>${FEATURE[k] || k}: ${v.actions.toLocaleString()} actions, ${money(v.spend)}</li>`).join('') || '<li>No AI used this month.</li>';
  const spenders = s.topSpenders.length
    ? `<p style="margin-top:18px"><strong>Costliest workspaces</strong></p><ul>${s.topSpenders.map(w => `<li>${w.name}: ${money(w.spend)}</li>`).join('')}</ul>`
    : '';
  return `<p>Here is how ${label} went.</p>
<table style="font-size:14px;border-collapse:collapse">
${row('Monthly recurring', money(s.mrr), `${s.paying} paying`)}
${row('AI spend', money(s.aiSpend), `${s.aiActions.toLocaleString()} actions`)}
${row('Margin after AI', money(s.marginAfterAi), s.mrr > 0 ? `${Math.round((s.aiSpend / s.mrr) * 1000) / 10}% of MRR went to AI` : '')}
${row('New workspaces', s.newWorkspaces, `${s.newWriter} writer · ${s.newTeam} organization${s.referred ? ` · ${s.referred} referred` : ''}`)}
${row('Trials ended', s.endedTrials, s.conversionRate === null ? 'none' : `${s.converted} converted (${s.conversionRate}%)`)}
${row('Workspaces total', s.totalWorkspaces, `${s.trialing} on trial · ${s.free} free · ${s.comped} comped`)}
${row('Grants started', s.projects, `${s.answers.toLocaleString()} answers submitted`)}
${row('Support tickets', s.tickets, '')}
</table>
<p style="margin-top:18px"><strong>AI by feature</strong></p><ul>${feats}</ul>${spenders}
<p style="font-size:12px;color:#9a9a9e">AI spend is priced from measured token counts at Gemini rates — our estimate, not a Google invoice.</p>`;
}

async function runMonthlyReport(now) {
  const monthEnd = new Date(now.getFullYear(), now.getMonth(), 1);          // start of the current month
  const monthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);    // start of the one that just ended
  const label = monthStart.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const s = await monthlySummary(monthStart, monthEnd);
  const to = process.env.OWNER_NOTIFY || process.env.SIGNUP_NOTIFY || 'dakotah@badjrtech.com';
  await sendEmail({
    to,
    subject: `Merge in ${label}: ${money(s.mrr)} MRR, ${s.newWorkspaces} new workspace${s.newWorkspaces === 1 ? '' : 's'}`,
    html: layout(`Merge · ${label}`, reportHtml(s, label) + button(appUrl('/app/staff/overview'), 'Open the overview')),
    text: `Merge in ${label}\nMRR ${money(s.mrr)} (${s.paying} paying)\nAI spend ${money(s.aiSpend)} over ${s.aiActions} actions\nMargin after AI ${money(s.marginAfterAi)}\nNew workspaces ${s.newWorkspaces}\nTrials ended ${s.endedTrials}, converted ${s.converted}\nGrants started ${s.projects}, answers ${s.answers}`,
  });
  return { month: label, ...s };
}

router.get('/monthly-report', async (req, res) => {
  if (!authorized(req)) return res.status(401).json({ msg: 'Unauthorized' });
  try {
    res.json(await runMonthlyReport(new Date()));
  } catch (err) {
    console.error('Monthly report error:', err);
    res.status(500).json({ msg: 'Cron failed' });
  }
});

module.exports = router;

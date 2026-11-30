const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const prisma = require('../utils/prisma.cjs');
const { publicPlan, PLANS, catalogue, normalizeKey, requireFeature } = require('../utils/plans.cjs');

// GET /api/companies/mine — the caller's workspace with a few stats
router.get('/mine', auth, async (req, res) => {
  try {
    if (!req.user.companyId) return res.status(400).json({ msg: 'You are not attached to a workspace.' });
    const company = await prisma.company.findUnique({
      where: { id: req.user.companyId },
      select: {
        id: true, name: true, createdAt: true, profile: true, plan: true, kind: true, trialEndsAt: true, compedUntil: true, pilotEndsAt: true, pilotPlan: true, pilotRevertsTo: true, isStaff: true, addons: true, compNote: true, logoKey: true, brand: true,
        _count: { select: { users: true, projects: true, files: true } },
      },
    });
    const totalProjects = await prisma.project.count({ where: { companyId: req.user.companyId } });
    const { logoKey, ...rest } = company;
    res.json({ ...rest, hasLogo: Boolean(logoKey), brand: cleanBrand(company.brand), _count: { ...company._count, projects: totalProjects }, planInfo: publicPlan(company), usage: { totalProjects, seats: company._count.users } });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ msg: 'Server error' });
  }
});

// GET /api/companies — kept for compatibility; only returns the caller's own workspace
router.get('/', auth, async (req, res) => {
  try {
    if (!req.user.companyId) return res.json([]);
    const company = await prisma.company.findUnique({ where: { id: req.user.companyId }, select: { id: true, name: true, isArchived: true } });
    res.json(company ? [company] : []);
  } catch (err) {
    res.status(500).json({ msg: 'Server error' });
  }
});

// PUT /api/companies/mine — rename the workspace (admin)
router.put('/mine', auth, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ msg: 'Admins only.' });
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ msg: 'Workspace name is required.' });
  try {
    const company = await prisma.company.update({ where: { id: req.user.companyId }, data: { name }, select: { id: true, name: true } });
    res.json(company);
  } catch (err) {
    res.status(500).json({ msg: 'Server error' });
  }
});

const PROFILE_FIELDS = ['mission', 'philosophy', 'programs', 'audience', 'impact', 'website', 'tone', 'notes'];
// Background is the long-form dumping ground — history, theory of change, staff and board,
// evaluation approach — so it gets far more room than a profile field.
const BACKGROUND_MAX = 40000;
// Facts are the numbers a draft would otherwise leave as "[number of families served]".
const MAX_FACTS = 60;

function cleanFacts(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter(f => f && typeof f.label === 'string' && typeof f.value === 'string')
    .map(f => ({ label: f.label.trim().slice(0, 120), value: f.value.trim().slice(0, 300) }))
    .filter(f => f.label && f.value)
    .slice(0, MAX_FACTS);
}

function cleanProfile(input) {
  const out = {};
  PROFILE_FIELDS.forEach(k => { if (input && typeof input[k] === 'string') out[k] = input[k].trim().slice(0, 4000); });
  if (input && typeof input.background === 'string') out.background = input.background.trim().slice(0, BACKGROUND_MAX);
  out.facts = cleanFacts(input && input.facts);
  // Past answers the organization has picked as representative. These go into every draft,
  // rather than only when the question happens to share words with them.
  out.exemplarIds = Array.isArray(input && input.exemplarIds)
    ? input.exemplarIds.filter(id => typeof id === 'string' && id).slice(0, 12)
    : [];
  return out;
}

// ---------- Branding ----------
// A logo and two colors, applied to the documents a funder actually sees. Kept in their own
// columns rather than in `profile`, because the profile is replaced wholesale on every save
// and a logo uploaded separately would be wiped by the next one.

const multer = require('multer');
const blob = require('../utils/blob.cjs');
// A logo is a logo. Anything larger is a photograph, and the serverless body limit is 4.5 MB.
const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
const logoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: LOGO_MAX_BYTES, files: 1 } });

const HEX = /^#[0-9a-f]{6}$/i;

function cleanBrand(input) {
  const out = {};
  ['primary', 'accent'].forEach(k => {
    const v = input && typeof input[k] === 'string' ? input[k].trim() : '';
    if (HEX.test(v)) out[k] = v.toLowerCase();
  });
  return out;
}

// GET /api/companies/mine/logo — the bytes, since the Blob store is private
router.get('/mine/logo', auth, async (req, res) => {
  try {
    const company = await prisma.company.findUnique({ where: { id: req.user.companyId }, select: { logoKey: true } });
    if (!company || !company.logoKey) return res.status(404).json({ msg: 'No logo uploaded.' });
    const file = await blob.getBytes(company.logoKey);
    if (!file) return res.status(404).json({ msg: 'No logo uploaded.' });
    res.set('Content-Type', file.contentType || 'image/png');
    res.set('Cache-Control', 'private, max-age=300');
    return res.send(file.buffer);
  } catch (err) {
    console.error('Logo read error:', err.message);
    res.status(500).json({ msg: 'Could not load the logo.' });
  }
});

// POST /api/companies/mine/logo (admin, Companies plan)
router.post('/mine/logo', auth, requireFeature(prisma, 'custom_branding'), logoUpload.single('logo'), async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ msg: 'Only admins can change the logo.' });
  try {
    if (!req.file) return res.status(400).json({ msg: 'Choose an image first.' });
    if (!LOGO_TYPES.includes(req.file.mimetype)) return res.status(400).json({ msg: 'A logo has to be a PNG, JPEG, WebP or SVG.' });
    if (!blob.configured()) return res.status(503).json({ msg: 'File storage is not configured on the server.' });
    const company = await prisma.company.findUnique({ where: { id: req.user.companyId }, select: { logoKey: true } });
    const key = await blob.putPrivate(`logos/${req.user.companyId}/logo`, req.file.buffer, req.file.mimetype);
    await prisma.company.update({ where: { id: req.user.companyId }, data: { logoKey: key } });
    // Replacing a logo leaves the old blob behind; remove it once the new one is recorded.
    if (company && company.logoKey && company.logoKey !== key) blob.remove(company.logoKey).catch(() => {});
    res.json({ hasLogo: true });
  } catch (err) {
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ msg: 'That image is over 2 MB. A logo should be well under that.' });
    console.error('Logo upload error:', err.message);
    res.status(500).json({ msg: 'Could not save that logo.' });
  }
});

// DELETE /api/companies/mine/logo (admin)
router.delete('/mine/logo', auth, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ msg: 'Only admins can change the logo.' });
  try {
    const company = await prisma.company.findUnique({ where: { id: req.user.companyId }, select: { logoKey: true } });
    if (company && company.logoKey) {
      await prisma.company.update({ where: { id: req.user.companyId }, data: { logoKey: null } });
      blob.remove(company.logoKey).catch(() => {});
    }
    res.json({ hasLogo: false });
  } catch (err) {
    res.status(500).json({ msg: 'Could not remove the logo.' });
  }
});

// PUT /api/companies/mine/brand — the two colors (admin, Companies plan)
router.put('/mine/brand', auth, requireFeature(prisma, 'custom_branding'), async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ msg: 'Only admins can change branding.' });
  try {
    const brand = cleanBrand(req.body);
    await prisma.company.update({ where: { id: req.user.companyId }, data: { brand } });
    res.json({ brand });
  } catch (err) {
    console.error('Brand save error:', err.message);
    res.status(500).json({ msg: 'Server error' });
  }
});

// PUT /api/companies/mine/profile — organization profile used by the assistant (admin or editor)
router.put('/mine/profile', auth, async (req, res) => {
  if (!['admin', 'editor'].includes(req.user.role)) return res.status(403).json({ msg: 'Only admins and editors can edit the organization profile.' });
  try {
    const company = await prisma.company.update({ where: { id: req.user.companyId }, data: { profile: cleanProfile(req.body) }, select: { id: true, profile: true } });
    res.json(company);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ msg: 'Server error' });
  }
});

// POST /api/companies/mine/profile/import — read the organization's website and draft profile fields
router.post('/mine/profile/import', auth, async (req, res) => {
  if (!['admin', 'editor'].includes(req.user.role)) return res.status(403).json({ msg: 'Only admins and editors can import a profile.' });
  let url = String(req.body.url || '').trim();
  if (!url) return res.status(400).json({ msg: 'Enter your website address.' });
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  if (!process.env.GEMINI_API_KEY) return res.status(500).json({ msg: 'AI is not configured on the server.' });
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const pageRes = await fetch(url, { signal: controller.signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MergeBot/1.0)' }, redirect: 'follow' });
    clearTimeout(timer);
    if (!pageRes.ok) return res.status(400).json({ msg: `Could not load that page (status ${pageRes.status}).` });
    const html = await pageRes.text();
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"')
      .replace(/\s+/g, ' ').trim().slice(0, 20000);
    if (text.length < 200) return res.status(400).json({ msg: 'That page has very little readable text. Try the About page.' });

    const { checkAi, recordAi } = require('./ai.cjs');
    const gate = await checkAi(req, 'profile');
    if (!gate.ok) return res.status(gate.status).json(gate.body);

    const { generateText } = require('../utils/gemini.cjs');
    const prompt = `You are helping a nonprofit set up its grant-writing profile. Read this text from their website and fill in the JSON fields below using only information that is actually present. Leave a field as an empty string if the site does not say. Write in plain, specific sentences (2-5 each), in the organization's own voice.\n\nFields:\n- mission: what the organization exists to do\n- philosophy: values, beliefs, or approach that guide the work\n- programs: the main programs or services offered\n- audience: who they serve and where\n- impact: concrete results, numbers, history, or milestones mentioned\n- tone: 3-6 adjectives describing how the site is written\n\nReturn JSON with exactly those keys.\n\nWEBSITE TEXT:\n${text}`;
    const raw = await generateText(prompt, { generationConfig: { responseMimeType: 'application/json' } });
    let draft = {};
    try { draft = JSON.parse(raw); } catch { return res.status(500).json({ msg: 'The AI returned an unexpected format. Try again.' }); }
    await recordAi(req.user.companyId, req.user.id, 'profile');
    res.json({ profile: { ...cleanProfile(draft), website: url } });
  } catch (err) {
    console.error('Profile import error:', err.message);
    res.status(500).json({ msg: err.name === 'AbortError' ? 'That site took too long to respond.' : 'Could not import from that website.' });
  }
});

// PUT /api/companies/mine/plan — change plan (admin). Billing is not wired yet; this is the switch Stripe will flip later.
router.put('/mine/plan', auth, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ msg: 'Admins only.' });
  const plan = normalizeKey(String(req.body.plan || ''));
  if (!PLANS[plan]) return res.status(400).json({ msg: 'Pick one of the listed plans.' });
  const billing = require('../utils/stripe.cjs');
  if (billing.configured() && plan !== 'free') return res.status(400).json({ msg: 'Paid plans are set up through checkout.', checkout: true });
  try {
    const current = await prisma.company.findUnique({ where: { id: req.user.companyId }, select: { kind: true } });
    const kind = current.kind === 'writer' ? 'writer' : 'team';
    if (plan !== 'free' && PLANS[plan].track !== kind) return res.status(400).json({ msg: `${PLANS[plan].name} is a ${PLANS[plan].track} plan. Switch your workspace type first.` });
    const before = await prisma.company.findUnique({ where: { id: req.user.companyId }, select: { stripeSubscriptionId: true } });
    if (plan === 'free' && before.stripeSubscriptionId && billing.configured()) {
      try { await billing.stripe().subscriptions.update(before.stripeSubscriptionId, { cancel_at_period_end: true }); } catch (e) { console.error('Cancel error:', e.message); }
      const company = await prisma.company.update({ where: { id: req.user.companyId }, data: { cancelAtPeriodEnd: true }, select: { id: true, plan: true, trialEndsAt: true, kind: true } });
      return res.json({ ...company, planInfo: publicPlan(company), msg: 'Your plan will end at the close of the current billing period.' });
    }
    // Picking a plan ends the trial; the chosen plan applies immediately.
    const company = await prisma.company.update({ where: { id: req.user.companyId }, data: { plan, trialEndsAt: null }, select: { id: true, plan: true, trialEndsAt: true, kind: true } });
    res.json({ ...company, planInfo: publicPlan(company) });
  } catch (err) { res.status(500).json({ msg: 'Server error' }); }
});

// GET /api/companies/plans — public catalogue for the pricing page and upgrade prompts
router.get('/plans', (req, res) => {
  res.json(catalogue());
});

// PUT /api/companies/mine/kind — switch between a writer workspace and a team workspace (admin)
router.put('/mine/kind', auth, async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ msg: 'Admins only.' });
  const kind = req.body.kind === 'writer' ? 'writer' : 'team';
  try {
    const current = await prisma.company.findUnique({ where: { id: req.user.companyId }, select: { kind: true, plan: true, trialEndsAt: true, _count: { select: { users: true } } } });
    if (kind === 'writer' && current._count.users > 1) return res.status(400).json({ msg: 'A writer workspace is for one person. Remove other members on the Team page first.' });
    // Keep a paid plan only if it belongs to the new track; otherwise fall back to Free (trial ends).
    const keep = current.plan && PLANS[normalizeKey(current.plan)] && PLANS[normalizeKey(current.plan)].track === kind && normalizeKey(current.plan) !== 'free';
    const data = { kind };
    if (!keep) { data.plan = 'free'; data.trialEndsAt = null; }
    const company = await prisma.company.update({ where: { id: req.user.companyId }, data, select: { id: true, kind: true, plan: true, trialEndsAt: true } });
    res.json({ ...company, planInfo: publicPlan(company) });
  } catch (err) { console.error(err); res.status(500).json({ msg: 'Server error' }); }
});

module.exports = router;


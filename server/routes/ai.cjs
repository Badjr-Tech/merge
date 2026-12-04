const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const prisma = require('../utils/prisma.cjs');
const { requireFeature, planFor, aiLimit, AI_FEATURE_LABELS } = require('../utils/plans.cjs');
const { notify } = require('../utils/notify.cjs');
const { layout, button, appUrl } = require('../utils/email.cjs');
const gemini = require('../utils/gemini.cjs');
const { generateText } = gemini;


// @route   POST api/ai/review
// @desc    Send a project for AI review
// @access  Private
router.post('/review', auth, requireFeature(prisma, 'ai_reviewer'), async (req, res) => {
  const { projectId, grantWebsite, grantPurposeStatement } = req.body;

  try {
    const gate = await checkAi(req, 'review', { projectId });
    if (!gate.ok) return res.status(gate.status).json(gate.body);
    // Ensure GEMINI_API_KEY is set
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ msg: 'Google Gemini API Key not configured on server.' });
    }

    // Fetch project details from the database
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: { owner: { select: { username: true } } },
    });

    if (!project) {
      return res.status(404).json({ msg: 'Project not found' });
    }

    // Basic authorization
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || user.companyId !== project.companyId) {
      return res.status(401).json({ msg: 'User not authorized to review this project' });
    }

    // Build the prompt and ask Gemini (model chosen with fallback)
    const prompt = `You are an expert grant reviewer. Review the following project proposal in the context of a grant application.\nProject Name: ${project.name}\nProject Description: ${project.description || 'No description provided.'}\nProject Details: ${JSON.stringify(project.details || {})}\n\nGrant Website: ${grantWebsite}\nGrant Purpose Statement: ${grantPurposeStatement}\n\nPlease review the grant website and information about previous winners (if available) to understand the grant's priorities. Based on this information, review the provided project proposal.\nno extra attachements will be viewable, so please do not critique lack of attachments. if the grant notes a special attachment needed, please reference it in the reccomendation list\nFormat your response as a markdown document with the following sections: 5 Highlights, 5 Critiques, Strengths, Weaknesses, and a Recommendation List with a short summary beneath. Keep your commentary under 500 words. Prioritize the recommendations and include a section on how to make the application stand out.`;

    const text = await generateText(prompt);

    // Save the AI review to the database
    await recordAi(req.user.companyId, req.user.id, 'review', projectId, gate.spendCredit);
    await prisma.aIReviewLog.create({
      data: {
        projectId: project.id,
        reviewedById: req.user.id,
        aiResponse: text,
        grantWebsite: grantWebsite,
        grantPurposeStatement: grantPurposeStatement,
      },
    });

    res.json({ review: text });
  } catch (err) {
    console.error('AI Review Error:', err);
    res.status(500).json({ msg: err.message || 'Server Error during AI review.' });
  }
});

// @route   GET api/ai/reviews
// @desc    Get all AI review logs for the logged-in user's company
// @access  Private
router.get('/reviews', auth, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || !user.companyId) {
      return res.status(400).json({ msg: 'User not associated with a company' });
    }

    const { projectId, reviewedById, sortBy } = req.query;
    const where = {
      project: { // Filter by project's companyId
        companyId: user.companyId,
      },
    };

    if (projectId) {
      where.projectId = projectId;
    }

    if (reviewedById) {
      where.reviewedById = reviewedById;
    }

    const orderBy = {};
    if (sortBy === 'oldest') {
      orderBy.reviewedAt = 'asc';
    } else if (sortBy === 'dueDate_asc') {
      orderBy.project = { deadlineDate: 'asc' };
    } else if (sortBy === 'dueDate_desc') {
      orderBy.project = { deadlineDate: 'desc' };
    } else {
      orderBy.reviewedAt = 'desc';
    }

    const reviews = await prisma.aIReviewLog.findMany({
      where: {
        ...where,
        isArchived: false, // Only fetch non-archived reviews by default
      },
      include: {
        project: {
          select: { name: true, deadlineDate: true },
        },
        reviewedBy: {
          select: { username: true },
        },
      },
      orderBy,
    });

    res.json(reviews);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   PUT api/ai/reviews/:id/archive
// @desc    Archive an AI review
// @access  Private (admin only)
router.put('/reviews/:id/archive', auth, async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ msg: 'Authorization denied. Not an admin.' });
  }

  try {
    const review = await prisma.aIReviewLog.update({
      where: { id: req.params.id },
      data: { isArchived: true },
    });

    if (!review) {
      return res.status(404).json({ msg: 'Review not found' });
    }

    res.json({ msg: 'Review archived successfully', review });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET api/ai/reviews/:id
// @desc    Get a single AI review by ID
// @access  Private
router.get('/reviews/:id', auth, async (req, res) => {
  try {
    const review = await prisma.aIReviewLog.findUnique({
      where: { id: req.params.id },
      include: {
        project: { select: { name: true } },
        reviewedBy: { select: { id: true, username: true, name: true } },
      },
    });

    if (!review) {
      return res.status(404).json({ msg: 'Review not found' });
    }

    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    const project = await prisma.project.findUnique({ where: { id: review.projectId } });

    if (!user || user.companyId !== project.companyId) {
      return res.status(401).json({ msg: 'User not authorized to view this review' });
    }

    res.json(review);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET api/ai/archived-reviews
// @desc    Get all archived AI review logs for the logged-in user's company
// @access  Private (admin only)
router.get('/archived-reviews', auth, async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ msg: 'Authorization denied. Not an admin.' });
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || !user.companyId) {
      return res.status(400).json({ msg: 'User not associated with a company' });
    }

    const reviews = await prisma.aIReviewLog.findMany({
      where: {
        project: {
          companyId: user.companyId,
        },
        isArchived: true, // Only fetch archived reviews
      },
      include: {
        project: {
          select: { name: true, deadlineDate: true },
        },
        reviewedBy: {
          select: { username: true },
        },
      },
      orderBy: {
        reviewedAt: 'desc',
      },
    });

    res.json(reviews);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// ---------- Writing assistant (workspace chat) ----------

const CHAT_HISTORY = 10; // turns of context sent back to Gemini — the older ones rarely change an answer

function profileBlock(company) {
  const p = company.profile || {};
  const lines = [];
  const label = { mission: 'Mission', philosophy: 'Philosophy and values', programs: 'Programs and services', audience: 'Who we serve', impact: 'Impact, results, and history', website: 'Website', tone: 'Preferred writing tone', notes: 'Other notes' };
  Object.keys(label).forEach(k => { if (p[k]) lines.push(`${label[k]}: ${p[k]}`); });

  // Known figures come first and are called out hard: these are the values a draft would
  // otherwise leave in brackets for the writer to chase, which is the single biggest
  // complaint about drafted answers.
  const facts = Array.isArray(p.facts) ? p.facts.filter(f => f && f.label && f.value) : [];
  const factBlock = facts.length
    ? `KNOWN FIGURES — use these exact values wherever the answer calls for them, and never put one of these in brackets:\n${facts.map(f => `- ${f.label}: ${f.value}`).join('\n')}\n\n`
    : '';

  const background = typeof p.background === 'string' && p.background.trim()
    ? `\n\nBACKGROUND MATERIAL (everything the organization has written about itself — draw facts from here):\n${p.background.trim()}`
    : '';

  if (!lines.length && !factBlock && !background) {
    return '(Nothing has been filled in on the Organization page. Suggest the user add their context there so answers can be specific.)';
  }
  return `${factBlock}${lines.join('\n')}${background}`;
}

// Documents the organization has filed as qualifications: the 501(c)(3) letter, audited
// financials, accreditations, capability statements. Their text is pulled out on upload, so
// the assistant can cite what is in them instead of leaving a bracket for the writer.
// Kickoff notes from the team. Several people writing a few paragraphs each adds up, so the
// same per-item and total caps apply as for documents.
const KICKOFF_NOTES = 12;
const KICKOFF_CHARS_EACH = 2500;
const KICKOFF_CHARS_TOTAL = 8000;

const QUAL_DOCS = 6;
const QUAL_CHARS_EACH = 4000;
const QUAL_CHARS_TOTAL = 12000;

async function qualificationsBlock(companyId) {
  try {
    const rows = await prisma.file.findMany({
      where: { companyId, category: 'qualification', extractedText: { not: null } },
      orderBy: { createdAt: 'desc' },
      take: QUAL_DOCS,
      select: { filename: true, notes: true, extractedText: true },
    });
    if (!rows.length) return '';
    let budget = QUAL_CHARS_TOTAL;
    const parts = [];
    for (const r of rows) {
      if (budget <= 0) break;
      const text = String(r.extractedText).slice(0, Math.min(QUAL_CHARS_EACH, budget));
      budget -= text.length;
      parts.push(`--- ${r.filename}${r.notes ? ` (${r.notes})` : ''} ---\n${text}`);
    }
    return `\nQUALIFICATION DOCUMENTS (filed on the Organization page — these are the organization's own records, so facts and figures in them are real and can be used directly):\n${parts.join('\n\n')}\n`;
  } catch (err) {
    console.error('Could not load qualification documents:', err.message);
    return '';
  }
}

function projectBlock(project) {
  if (!project) return '';
  const d = project.details || {};
  const qs = (project.questions || []).map((q, i) => {
    const lim = q.maxLimit ? ` [limit: ${q.maxLimit} ${(q.limitUnit || 'words').startsWith('char') ? 'characters' : 'words'}]` : '';
    const ans = q.answer ? `\n   Current draft: ${q.answer.slice(0, 1500)}` : '\n   Current draft: (none yet)';
    return `${i + 1}. ${q.text}${lim} — status: ${q.status}${ans}`;
  }).join('\n');
  return `\nCURRENT PROJECT: ${project.name}\nDescription: ${project.description || '(none)'}\nTheme or angle: ${d.themeAngle || '(none)'}\nPossible partnership: ${d.possiblePartnership || '(none)'}\nDeadline: ${project.deadlineDate ? new Date(project.deadlineDate).toDateString() : '(none)'}\nQuestions:\n${qs || '(no questions yet)'}\n`;
}

// POST /api/ai/draft — stream a first-draft answer for one question
// Grounded in the organization profile, the rest of the project, the question's limit, and the
// workspace's own past answers, so the draft sounds like them rather than like a chatbot.
// @route   POST api/ai/tidy
// @desc    Smooth the wording after placeholders have been filled in by hand.
// Deliberately narrow: the values are already in the text, so this only fixes the grammar
// around them. A full rewrite would undo edits the writer has already made, and would cost a
// drafting call for what is usually a handful of words.
router.post('/tidy', auth, requireFeature(prisma, 'assistant'), async (req, res) => {
  const text = String(req.body.text || '').trim();
  if (!text) return res.status(400).json({ msg: 'There is nothing to tidy.' });
  if (text.length > 20000) return res.status(400).json({ msg: 'That answer is too long to tidy.' });
  const gate = await checkAi(req, 'draft');
  if (!gate.ok) return res.status(402).json(gate.body);
  try {
    const system = `You are tidying a grant answer in which the writer has just replaced bracketed placeholders with real values.

Rules:
- Change as little as possible. Fix only what reads wrong because a value was dropped in: agreement, articles, number formatting, duplicated or missing words.
- Do not rewrite sentences that already read correctly. Do not restructure, reorder or re-argue anything.
- Never change a number, name, date or percentage the writer supplied.
- Do not add new facts, and do not introduce new square brackets.
- Return only the corrected answer, with no preamble and no commentary.`;
    // Room for the whole answer back plus slack. The floor matters: a short answer scaled by
    // word count alone produced a cap of a few dozen tokens, which cut the reply off after one
    // word.
    const words = text.split(/\s+/).filter(Boolean).length;
    const cap = Math.min(8000, Math.max(800, Math.ceil(words * 3)));
    const tidied = await gemini.chatReply({
      systemInstruction: system,
      history: [],
      message: text,
      generationConfig: { maxOutputTokens: cap, temperature: 0.1 },
    });
    const out = (tidied || '').trim();
    // A tidy only ever adjusts wording, so a much shorter reply means it was cut off or the
    // model misbehaved. Never hand back something shorter than what the writer already had.
    const outWords = out.split(/\s+/).filter(Boolean).length;
    if (!out || outWords < words * 0.8) {
      console.error(`Tidy returned ${outWords} words for an answer of ${words}; keeping the original.`);
      return res.json({ text, unchanged: true, msg: 'The answer was left as it was.' });
    }
    await recordAi(req.user.companyId, req.user.id, 'draft', req.body.projectId || null);
    res.json({ text: out });
  } catch (err) {
    console.error('Tidy error:', err.message);
    res.status(500).json({ msg: 'Could not tidy that answer.' });
  }
});

router.post('/draft', auth, requireFeature(prisma, 'assistant'), async (req, res) => {
  const questionId = String(req.body.questionId || '');
  const instruction = String(req.body.instruction || '').trim().slice(0, 500);
  if (!questionId) return res.status(400).json({ msg: 'Which question?' });
  if (!process.env.GEMINI_API_KEY) return res.status(500).json({ msg: 'AI is not configured on the server.' });

  const gate = await checkAi(req, 'draft');
  if (!gate.ok) return res.status(gate.status).json(gate.body);

  try {
    const question = await prisma.question.findUnique({
      where: { id: questionId },
      include: { project: { select: { id: true, companyId: true, name: true, description: true, details: true, questions: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { text: true, answer: true, section: true, maxLimit: true, limitUnit: true } } } } },
    });
    if (!question || question.project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Question not found' });
    if (question.type === 'upload') return res.status(400).json({ msg: 'This question asks for a file, not a written answer.' });
    // A figure is not something to draft. The model would produce a plausible one, and a made-up
    // budget number in a funding application is the worst kind of invention there is.
    if (question.type === 'number') return res.status(400).json({ msg: 'This question asks for a number. Merge does not make figures up -- enter it yourself.' });

    const [company, partners, qualBlock, kickoff] = await Promise.all([
      prisma.company.findUnique({ where: { id: req.user.companyId }, select: { name: true, profile: true } }),
      prisma.partner.findMany({ where: { companyId: req.user.companyId }, orderBy: { name: 'asc' }, take: 40 }),
      qualificationsBlock(req.user.companyId),
      prisma.kickoffNote.findMany({
        where: { projectId: question.project.id },
        orderBy: { createdAt: 'asc' },
        take: KICKOFF_NOTES,
        select: { body: true, author: { select: { name: true, username: true } } },
      }).catch(() => []),
    ]);

    // Answers the organization has marked as representative of how it writes about itself.
    // Always included, unlike the matched ones below, which depend on wording overlap.
    let exemplarBlock = '';
    const exemplarIds = Array.isArray((company.profile || {}).exemplarIds) ? company.profile.exemplarIds : [];
    const exemplarSet = new Set(exemplarIds);
    if (exemplarIds.length) {
      const rows = await prisma.question.findMany({
        where: { id: { in: exemplarIds }, project: { companyId: req.user.companyId }, answer: { not: null } },
        select: { text: true, answer: true, project: { select: { name: true } } },
      }).catch(() => []);
      if (rows.length) {
        exemplarBlock = `\nANSWERS THIS ORGANIZATION CHOSE AS REPRESENTATIVE (its voice and its real facts — follow these closely):\n${rows.map(r => `Q: ${r.text}\nA: ${String(r.answer).slice(0, 2000)}`).join('\n\n')}\n`;
      }
    }

    // Past answers to similar questions, as voice and fact reference.
    let priorBlock = '';
    try {
      const { answeredQuestions, similarity } = require('./projects.cjs');
      const rows = await answeredQuestions(req.user.companyId, question.id);
      const close = rows
        .filter(r => !exemplarSet.has(r.id))
        .map(r => ({ ...r, score: similarity(question.text, r.text) }))
        .filter(r => r.score >= 0.25)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);
      if (close.length) {
        priorBlock = `\nHOW THIS ORGANIZATION HAS ANSWERED SIMILAR QUESTIONS BEFORE (reuse the facts and the voice; do not copy word for word):\n${close.map(r => `Q: ${r.text} [from ${r.project ? r.project.name : 'an earlier grant'}]\nA: ${String(r.answer).slice(0, 1200)}`).join('\n\n')}\n`;
      }
    } catch (err) { /* the draft is still useful without the answer bank */ }

    const unit = (question.limitUnit || 'words').startsWith('char') ? 'characters' : 'words';
    // With no stated limit, the length of what the writer already has is the best signal we
    // have of how long the answer should be — a rewrite should not shrink a 900-word answer
    // to a default. Only fall back to a house length when the box is empty.
    const existingWords = (question.answer || '').trim() ? question.answer.trim().split(/\s+/).length : 0;
    // House length for an unlimited question is 600-900 words. The one exception is a draft
    // that is already longer than that: match it rather than cutting the writer's work down.
    const longExisting = existingWords > 900;
    const limitLine = question.maxLimit
      ? `Hard limit: ${question.maxLimit} ${unit}. Stay comfortably under it — aim for about ${Math.floor(question.maxLimit * 0.9)} ${unit}.`
      : longExisting
        ? `No stated limit. The draft you are rewriting is about ${existingWords} words; return something close to that length. Do not cut it down to a summary.`
        : 'No stated limit. Write between 600 and 900 words. This is a full narrative answer, not a summary — if you are near 600 you have more to say, so develop the specifics rather than restating what you already wrote.';
    const siblings = (question.project.questions || [])
      .filter(q => q.text !== question.text)
      .slice(0, 25)
      .map(q => `- ${q.section ? `[${q.section}] ` : ''}${q.text}${q.answer ? ' (already answered)' : ''}`)
      .join('\n');

    const partnerLine = partners.length ? `\nPARTNERS (only name one if the question calls for it):\n${partners.map(p => `- ${p.name}${p.location ? ` (${p.location})` : ''}: ${p.description || ''}`).join('\n')}\n` : '';

    // The writer's own thinking for this grant. Without it every answer was drafted in
    // isolation and the application read as a set of unrelated replies rather than one
    // argument, which is the whole reason this field exists.
    const angle = String((question.project.details || {}).themeAngle || '').trim().slice(0, 6000);
    // What the team said at kickoff answers the same question as the angle does, so the two
    // are given together as the one line the whole application has to follow.
    let kickoffText = '';
    let budget = KICKOFF_CHARS_TOTAL;
    for (const n of kickoff || []) {
      if (budget <= 0) break;
      const body = String(n.body).trim().slice(0, Math.min(KICKOFF_CHARS_EACH, budget));
      if (!body) continue;
      budget -= body.length;
      kickoffText += `\n${n.author ? (n.author.name || n.author.username) : 'A teammate'} said at kickoff:\n${body}\n`;
    }
    const thread = [angle, kickoffText.trim()].filter(Boolean).join('\n\n');
    const angleBlock = thread
      ? `\nTHE THREAD FOR THIS APPLICATION (what the team thinks this proposal is arguing — written for this grant, not about the organization in general):\n${thread}\n`
      : '';

    const system = `You are drafting a grant application answer for ${company.name}. Write the answer itself — no preamble, no "Here's a draft", no headings unless the question asks for sections.

Rules:
- Write in the organization's voice, using the profile below. ${(company.profile || {}).tone ? `Preferred tone: ${(company.profile || {}).tone}.` : ''}
- ${limitLine}
- Never invent numbers, dates, names, partners, or outcomes. Where a specific fact is needed and you do not have it, write a placeholder in square brackets like [number of families served in 2025] so the writer can fill it in. Use square brackets for nothing else, so every bracket in the answer is something that still needs a real value.
- Answer only the question asked. Other questions in this application are listed so you do not repeat their content.${thread ? `
- Every answer in this application has to read as part of one argument, the one set out under THE THREAD below. Let it decide which facts you reach for and how you frame them. Work it in as part of answering the question — do not quote it, announce it, or open with it as a thesis sentence.` : ''}
- Say each thing once. The mission, the founder, a partner's description, a statistic, a programme name: each belongs in exactly one paragraph. Do not open by announcing what the answer will cover and do not close by summarising what you just wrote — both are repetition.
- Be concrete and direct. Prefer a specific fact over a general claim, name the thing rather than gesturing at it, and cut any sentence that would still be true for a different organization.
- Write plainly, the way you would explain the work to a neighbour. Short sentences. Ordinary words. Say who does what for whom, rather than describing it in the abstract.
- Avoid grant jargon and inflated register: leverage, robust, holistic, ecosystem, catalyst, synergy, transformative, innovative, cutting-edge, empower, uplift, amplify, foster, spearhead, stakeholder, utilize, impactful, paradigm, landscape, journey, passionate, dedicated to excellence, committed to. Use the plain word instead — "use" not "utilize", "work with" not "engage with", "help" not "empower". Keep a term like this only if it is the organization's own name for something, or the question asks for it.
- Plain prose. No markdown bold or bullet lists unless the question asks for a list.

ORGANIZATION PROFILE (kept on the Organization page — this is what the workspace has told you about itself):
${profileBlock(company)}
${qualBlock}${exemplarBlock}${partnerLine}
THIS APPLICATION: ${question.project.name}${question.project.description ? `\n${question.project.description}` : ''}${(question.project.details || {}).grantUrl ? `\nFunder page: ${(question.project.details || {}).grantUrl}` : ''}${(question.project.details || {}).funderName ? `\nFunder: ${(question.project.details || {}).funderName}` : ''}
${angleBlock}${siblings ? `\nOTHER QUESTIONS IN THIS APPLICATION:\n${siblings}\n` : ''}${priorBlock}`;

    const prompt = `Question to answer${question.section ? ` (section: ${question.section})` : ''}:\n${question.text}${question.answer && question.answer.trim() ? `\n\nThe writer already has this draft. Rewrite it in full, keeping every fact in it, and return the complete rewritten answer — not a continuation, not a comment on it:\n${question.answer.slice(0, 12000)}` : ''}${instruction ? `\n\nExtra instruction from the writer: ${instruction}` : ''}`;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const emit = (event, data) => { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); if (typeof res.flush === 'function') res.flush(); };

    let draft = '';
    let truncated = false;
    try {
      // Allow the question's limit plus room to finish the sentence; ~1.5 tokens a word, 1.4 for slack.
      // With no stated limit the target is the existing answer's length (or 650 words when the
      // box is empty), so the ceiling has to follow it rather than sit at a fixed number.
      const targetWords = longExisting ? Math.ceil(existingWords * 1.15) : 900;
      const cap = question.maxLimit
        ? Math.min(4000, Math.ceil((unit === 'characters' ? question.maxLimit / 4 : question.maxLimit * 1.5) * 1.4))
        : Math.min(6000, Math.ceil(targetWords * 1.5 * 1.4));
      draft = await gemini.chatReplyStream({
        systemInstruction: system, history: [], message: prompt,
        onChunk: t => emit('chunk', t),
        onFinish: ({ finishReason }) => { truncated = finishReason === 'MAX_TOKENS'; },
        generationConfig: { maxOutputTokens: cap, temperature: 0.7 },
      });
    } catch (err) {
      console.error('Draft error:', err);
      emit('error', { msg: err.status === 429 ? err.message : 'The assistant could not write a draft. Try again.' });
      return res.end();
    }
    // Counts against the monthly cap like a chat message does.
    await recordAi(req.user.companyId, req.user.id, 'draft', question.project.id);
    emit('done', { length: draft.length, truncated });
    res.end();
  } catch (err) {
    console.error('Draft error:', err);
    if (res.headersSent) return res.end();
    res.status(500).json({ msg: 'The assistant could not write a draft. Try again.' });
  }
});

// --- AI metering ---------------------------------------------------------
// Each feature is limited on its own window (see AI_LIMITS in utils/plans.cjs). Staff and comped
// workspaces are unmetered. AI_MONTHLY_CAP, if set, overrides every monthly limit.
const AI_CAP_OVERRIDE = process.env.AI_MONTHLY_CAP ? Number(process.env.AI_MONTHLY_CAP) : null;

function startOfMonth() { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1); }
function startOfDay() { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); }
function startOfWeek() { const d = startOfDay(); const back = (d.getDay() + 6) % 7; return new Date(d.getTime() - back * 86400000); } // Monday

// Returns { ok } or { ok: false, status, body } ready to send.
// Extra AI reviewer runs are purchasable; say the price wherever the limit is reported.
function extra(rule) { return rule.extraPrice ? ` Extra runs are $${rule.extraPrice.toFixed(2)} each.` : ''; }

// Purchased extra runs. One 'credit:review' row per run bought, one 'credit_spent:review' per run
// used, so unspent = the difference. They never expire with the billing window.
async function unspentCredits(companyId, feature) {
  const [bought, spent] = await Promise.all([
    prisma.aiUsage.count({ where: { companyId, feature: `credit:${feature}` } }),
    prisma.aiUsage.count({ where: { companyId, feature: `credit_spent:${feature}` } }),
  ]);
  return Math.max(0, bought - spent);
}

// Called when a limit is hit: spend a credit if one is going spare, otherwise report the block.
async function allowOnCredit(companyId, feature, body) {
  if (!body.extraPrice) return { ok: false, status: 429, body };
  let left = await unspentCredits(companyId, feature);
  if (left <= 0 && feature === 'review') {
    // Opted into auto-reload: buy another batch on the card on file rather than stopping them.
    const reload = await require('./billing.cjs').autoReloadReviews(companyId);
    if (reload.ok) left = await unspentCredits(companyId, feature);
    else if (reload.reason === 'cap_reached') return { ok: false, status: 429, body: { ...body, canBuy: true, msg: `${body.msg} Auto-reload has already run ${reload.cap} times this month, so nothing was charged.` } };
  }
  if (left <= 0) return { ok: false, status: 429, body: { ...body, canBuy: true } };
  return { ok: true, spendCredit: true, creditsLeft: left - 1 };
}

async function checkAi(req, feature, opts = {}) {
  const companyId = req.user.companyId;
  if (!companyId) return { ok: false, status: 400, body: { msg: 'You are not attached to a workspace.' } };
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { plan: true, kind: true, trialEndsAt: true, compedUntil: true, pilotEndsAt: true, pilotPlan: true, pilotRevertsTo: true, isStaff: true, addons: true } });
  const plan = planFor(company);
  if (plan.comped || plan.staff) return { ok: true, plan, unmetered: true };

  const seats = await prisma.user.count({ where: { companyId, isApproved: true } });
  const rule = aiLimit(plan.key, feature, seats);
  const label = AI_FEATURE_LABELS[feature] || feature;
  if (!rule.allowed) {
    return { ok: false, status: 402, body: { msg: `${label} is not included in ${plan.name}.`, feature, upgrade: true } };
  }

  const where = { companyId, feature };
  // Lifetime
  if (rule.once) {
    const used = await prisma.aiUsage.count({ where });
    if (used >= 1) return { ok: false, status: 429, body: { msg: `${label} is available once on ${plan.name}, and this workspace has used it. Upgrade to run it again.`, feature, upgrade: true } };
  }
  // Cooldown
  if (rule.everyDays) {
    const last = await prisma.aiUsage.findFirst({ where, orderBy: { createdAt: 'desc' } });
    if (last) {
      const next = new Date(new Date(last.createdAt).getTime() + rule.everyDays * 86400000);
      if (next > new Date()) {
        return { ok: false, status: 429, body: { msg: `${label} can run once every ${rule.everyDays} days on ${plan.name}. You can run it again on ${next.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}.`, feature, retryAt: next } };
      }
    }
  }
  // Monthly
  const monthCap = AI_CAP_OVERRIDE !== null && rule.month ? AI_CAP_OVERRIDE : rule.month;
  if (monthCap) {
    const used = await prisma.aiUsage.count({ where: { ...where, createdAt: { gte: startOfMonth() } } });
    if (used >= monthCap) return allowOnCredit(companyId, feature, { msg: `Your workspace has used its ${monthCap.toLocaleString()} ${label} actions for this month on ${plan.name}. It resets on the 1st.${extra(rule)}`, feature, used, cap: monthCap, upgrade: true, extraPrice: rule.extraPrice });
  }
  // Burst guard — one account cannot drain the shared pool in an afternoon
  if (rule.perDayPerUser) {
    const used = await prisma.aiUsage.count({ where: { ...where, userId: req.user.id, createdAt: { gte: startOfDay() } } });
    if (used >= rule.perDayPerUser) return { ok: false, status: 429, body: { msg: `You have used ${rule.perDayPerUser} ${label} actions today. This resets at midnight — the workspace's monthly pool is untouched.`, feature, used, cap: rule.perDayPerUser, perUser: true } };
  }
  // Per person per month — a heavy writer is bounded without penalising them for having teammates
  if (rule.monthPerUser) {
    const used = await prisma.aiUsage.count({ where: { ...where, userId: req.user.id, createdAt: { gte: startOfMonth() } } });
    if (used >= rule.monthPerUser) {
      return { ok: false, status: 429, body: { msg: `You have used your ${rule.monthPerUser.toLocaleString()} ${label} actions for this month on ${plan.name}. It resets on the 1st.${extra(rule)}`, feature, used, cap: rule.monthPerUser, perUser: true, extraPrice: rule.extraPrice } };
    }
  }
  // Per day, whole workspace
  if (rule.perDay) {
    const used = await prisma.aiUsage.count({ where: { ...where, createdAt: { gte: startOfDay() } } });
    if (used >= rule.perDay) return allowOnCredit(companyId, feature, { msg: `${label} can run ${rule.perDay} times a day on ${plan.name}, and today's runs are used. It resets at midnight.${extra(rule)}`, feature, used, cap: rule.perDay, extraPrice: rule.extraPrice });
  }
  // Per calendar week
  if (rule.perWeek) {
    const used = await prisma.aiUsage.count({ where: { ...where, createdAt: { gte: startOfWeek() } } });
    if (used >= rule.perWeek) return allowOnCredit(companyId, feature, { msg: `${label} runs ${rule.perWeek} times a week on ${plan.name}, and this week's runs are used. It resets Monday.${extra(rule)}`, feature, used, cap: rule.perWeek, extraPrice: rule.extraPrice });
  }
  // Per day, per grant
  if (rule.perDayPerProject && opts.projectId) {
    const used = await prisma.aiUsage.count({ where: { ...where, projectId: opts.projectId, createdAt: { gte: startOfDay() } } });
    if (used >= rule.perDayPerProject) {
      const times = rule.perDayPerProject === 1 ? 'once' : `${rule.perDayPerProject} times`;
      return allowOnCredit(companyId, feature, { msg: `${label} runs ${times} a day per grant on ${plan.name}. This grant's run is used — it resets at midnight.${extra(rule)}`, feature, used, cap: rule.perDayPerProject, extraPrice: rule.extraPrice });
    }
  }
  return { ok: true, plan, rule };
}

async function recordAi(companyId, userId, feature, projectId, spendCredit) {
  try {
    await prisma.aiUsage.create({ data: { companyId, userId: userId || null, feature, projectId: projectId || null } });
    if (spendCredit) await prisma.aiUsage.create({ data: { companyId, userId: userId || null, feature: `credit_spent:${feature}` } });
  }
  catch (err) { console.error('AI usage log failed:', err.message); }
  warnIfNearLimit(companyId, feature).catch(err => console.error('Limit warning failed:', err.message));
}

// At 90% of a monthly or weekly allowance, tell the workspace admins once — running out mid-grant
// with no warning is the thing that makes a limit feel unfair. Daily and per-grant caps are not
// warned on: they are small and reset within hours.
const WARN_AT = 0.9;
async function warnIfNearLimit(companyId, feature) {
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { id: true, name: true, plan: true, kind: true, trialEndsAt: true, compedUntil: true, pilotEndsAt: true, pilotPlan: true, pilotRevertsTo: true, isStaff: true, addons: true } });
  const plan = planFor(company);
  if (plan.staff || plan.comped) return;
  const seats = await prisma.user.count({ where: { companyId, isApproved: true } });
  const rule = aiLimit(plan.key, feature, seats);
  if (!rule.allowed) return;

  const window = rule.month ? 'month' : rule.perWeek ? 'week' : null;
  const cap = rule.month || rule.perWeek;
  if (!window || !cap || cap < 10) return;                 // nothing useful to warn about

  const since = window === 'month' ? startOfMonth() : startOfWeek();
  const used = await prisma.aiUsage.count({ where: { companyId, feature, createdAt: { gte: since } } });
  if (used < Math.ceil(cap * WARN_AT)) return;

  // One warning per feature per window. The marker's id is deterministic, so two requests landing
  // at the same moment cannot both create it — the loser hits a duplicate key and stops.
  const period = window === 'month' ? `${since.getFullYear()}-${since.getMonth() + 1}` : since.toISOString().slice(0, 10);
  try {
    await prisma.aiUsage.create({ data: { id: `warn-${companyId}-${feature}-${period}`, companyId, feature: `warn:${feature}` } });
  } catch (err) {
    return; // already warned this window
  }

  const label = AI_FEATURE_LABELS[feature] || feature;
  const admins = await prisma.user.findMany({ where: { companyId, role: 'admin', isApproved: true }, select: { id: true, companyId: true, email: true, name: true, username: true } });
  const resets = window === 'month' ? 'on the 1st' : 'on Monday';
  const left = Math.max(0, cap - used);
  for (const admin of admins) {
    await notify({
      user: admin, companyId, type: 'ai_limit',
      title: `${label} is at ${Math.round((used / cap) * 100)}% for this ${window}`,
      body: `${used.toLocaleString()} of ${cap.toLocaleString()} used · ${left.toLocaleString()} left · resets ${resets}`,
      link: '/app/settings#ai-usage',
      email: {
        subject: `${company.name} has used ${Math.round((used / cap) * 100)}% of its ${label} allowance`,
        html: layout(`${label}: ${left.toLocaleString()} left`, `<p>Hi ${(admin.name || admin.username)},</p><p><strong>${company.name}</strong> has used <strong>${used.toLocaleString()} of ${cap.toLocaleString()}</strong> ${label} actions for this ${window} on ${plan.name}. It resets ${resets}.</p><p>When it runs out that feature pauses until the reset — everything else keeps working, and nothing you have written is affected.</p>${button(appUrl('/app/settings#ai-usage'), 'See your usage')}`),
        text: `${company.name} has used ${used} of ${cap} ${label} actions for this ${window} on ${plan.name}. Resets ${resets}. ${appUrl('/app/settings#ai-usage')}`,
      },
    });
  }
}

// GET /api/ai/usage — what's left this month, per feature
router.get('/usage', auth, async (req, res) => {
  try {
    const companyId = req.user.companyId;
    const company = await prisma.company.findUnique({ where: { id: companyId }, select: { plan: true, kind: true, trialEndsAt: true, compedUntil: true, pilotEndsAt: true, pilotPlan: true, pilotRevertsTo: true, isStaff: true, addons: true } });
    const plan = planFor(company);
    const seats = await prisma.user.count({ where: { companyId, isApproved: true } });
    const out = {};
    for (const feature of Object.keys(AI_FEATURE_LABELS)) {
      const rule = aiLimit(plan.key, feature, seats);
      if (!rule.allowed) { out[feature] = { allowed: false }; continue; }
      const row = { allowed: true, label: AI_FEATURE_LABELS[feature], ...rule };
      if (rule.month) row.usedThisMonth = await prisma.aiUsage.count({ where: { companyId, feature, createdAt: { gte: startOfMonth() } } });
      if (rule.perDayPerUser) row.usedByYouToday = await prisma.aiUsage.count({ where: { companyId, feature, userId: req.user.id, createdAt: { gte: startOfDay() } } });
      if (rule.monthPerUser) row.usedByYouThisMonth = await prisma.aiUsage.count({ where: { companyId, feature, userId: req.user.id, createdAt: { gte: startOfMonth() } } });
      if (rule.perDay) row.usedToday = await prisma.aiUsage.count({ where: { companyId, feature, createdAt: { gte: startOfDay() } } });
      if (rule.perWeek) row.usedThisWeek = await prisma.aiUsage.count({ where: { companyId, feature, createdAt: { gte: startOfWeek() } } });
      if (rule.once || rule.everyDays) {
        const last = await prisma.aiUsage.findFirst({ where: { companyId, feature }, orderBy: { createdAt: 'desc' } });
        row.lastUsedAt = last ? last.createdAt : null;
        if (last && rule.everyDays) row.nextAvailableAt = new Date(new Date(last.createdAt).getTime() + rule.everyDays * 86400000);
      }
      out[feature] = row;
    }
    const reviewCredits = await unspentCredits(companyId, 'review');
    const co = await prisma.company.findUnique({ where: { id: companyId }, select: { reviewAutoReload: true, reviewReloadQty: true, reviewReloadCap: true } });
    res.json({ plan: plan.name, unmetered: Boolean(plan.comped || plan.staff), features: out, credits: { review: reviewCredits }, autoReload: { on: co.reviewAutoReload, qty: co.reviewReloadQty, cap: co.reviewReloadCap, price: 1.99 } });
  } catch (err) { console.error(err); res.status(500).json({ msg: 'Server error' }); }
});

// GET /api/ai/chat — this user's conversation
router.get('/chat', auth, async (req, res) => {
  try {
    const messages = await prisma.assistantMessage.findMany({
      where: { companyId: req.user.companyId, userId: req.user.id },
      orderBy: { createdAt: 'asc' },
      take: 60,
      select: { id: true, role: true, content: true, projectId: true, createdAt: true },
    });
    res.json(messages);
  } catch (err) {
    res.status(500).json({ msg: 'Server error' });
  }
});

// DELETE /api/ai/chat — start over
router.delete('/chat', auth, async (req, res) => {
  try {
    await prisma.assistantMessage.deleteMany({ where: { companyId: req.user.companyId, userId: req.user.id } });
    res.json({ msg: 'Conversation cleared' });
  } catch (err) {
    res.status(500).json({ msg: 'Server error' });
  }
});

// POST /api/ai/chat — send a message
router.post('/chat', auth, requireFeature(prisma, 'assistant'), async (req, res) => {
  const message = String(req.body.message || '').trim().slice(0, 4000);
  const gate = await checkAi(req, 'chat');
  if (!gate.ok) return res.status(gate.status).json(gate.body);
  const projectId = req.body.projectId || null;
  if (!message) return res.status(400).json({ msg: 'Say something first.' });
  if (!process.env.GEMINI_API_KEY) return res.status(500).json({ msg: 'AI is not configured on the server.' });
  if (!req.user.companyId) return res.status(400).json({ msg: 'You are not attached to a workspace.' });

  try {
    const [company, project, history, user, partners, qualBlock] = await Promise.all([
      prisma.company.findUnique({ where: { id: req.user.companyId }, select: { name: true, profile: true } }),
      projectId ? prisma.project.findFirst({ where: { id: projectId, companyId: req.user.companyId }, include: { questions: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { text: true, answer: true, status: true, maxLimit: true, limitUnit: true } } } }) : null,
      prisma.assistantMessage.findMany({ where: { companyId: req.user.companyId, userId: req.user.id }, orderBy: { createdAt: 'desc' }, take: CHAT_HISTORY, select: { role: true, content: true } }),
      prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true, username: true } }),
      prisma.partner.findMany({ where: { companyId: req.user.companyId }, orderBy: { name: 'asc' }, take: 60 }),
      qualificationsBlock(req.user.companyId),
    ]);
    const partnerBlock = partners.length
      ? `\nPARTNERS DIRECTORY (organizations we already work with; suggest the ones that fit a grant and explain why):\n${partners.map(p => `- ${p.name}${p.location ? ` (${p.location})` : ''}: ${p.description || 'no description'}${p.tags ? ` [tags: ${p.tags}]` : ''}${p.notes ? ` Notes: ${p.notes}` : ''}`).join('\n')}\n`
      : '\nPARTNERS DIRECTORY: (empty — suggest adding partners under Tools → Partners so you can recommend them.)\n';

    const system = `You are Merge's writing assistant, a friendly and sharp grant-writing coach for ${company.name}. You help ${user.name || user.username} figure out what to write and how to write it for funding applications.

Answer in as few words as do the job. Most answers are under 120 words.

Length and shape:
- Open with the answer. No preamble, no restating the question, no "Great question" or "Here's a draft".
- When asked for text to use, give the text and stop. Do not explain why it works, label the parts, or add a "why this works" section unless asked.
- No closing offers ("let me know if", "I can also"), no summaries of what you just said, no headings unless the answer runs past about 200 words.
- Bullets only for genuinely parallel items, four at most. Prose otherwise.
- Asked something factual about the organization or the project: answer in a sentence or two.

Substance:
- Be concrete: what points to make, how to structure the answer, what the funder is looking for, sentences in the organization's voice.
- Draw on the ORGANIZATION PROFILE below.
- If a CURRENT PROJECT is given, tailor advice to its questions, limits, and drafts, and keep suggested text within the question's limit.
- Never invent statistics, names, dates, or partners. A missing fact becomes a placeholder like [number of families served].
- If the profile is empty, still help, and say once that filling it in under Settings makes advice specific.
- Partners come from the PARTNERS DIRECTORY only.

ORGANIZATION PROFILE:
${profileBlock(company)}
${qualBlock}${partnerBlock}${projectBlock(project)}`;

    const past = history.reverse().map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
    // Gemini requires the history to start with a user turn
    while (past.length && past[0].role !== 'user') past.shift();

    // Server-sent events: the client renders each chunk as it arrives, like a chat.
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const emit = (event, data) => { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); if (typeof res.flush === 'function') res.flush(); };

    let reply = '';
    try {
      // maxOutputTokens is the hard stop behind the "few words" instruction: 600 tokens is about 450 words.
      reply = await gemini.chatReplyStream({ systemInstruction: system, history: past, message, onChunk: t => emit('chunk', t), generationConfig: { maxOutputTokens: 600, temperature: 0.7 } });
    } catch (err) {
      console.error('Assistant error:', err);
      emit('error', { msg: err.status === 429 ? err.message : err.message && err.message.includes('API key') ? 'The AI key on the server is not valid.' : 'The assistant could not answer. Try again.' });
      return res.end();
    }

    await recordAi(req.user.companyId, req.user.id, 'chat', projectId);
    const saved = await prisma.$transaction([
      prisma.assistantMessage.create({ data: { companyId: req.user.companyId, userId: req.user.id, role: 'user', content: message, projectId } }),
      prisma.assistantMessage.create({ data: { companyId: req.user.companyId, userId: req.user.id, role: 'assistant', content: reply, projectId } }),
    ]);
    emit('done', { reply: { id: saved[1].id, role: 'assistant', content: reply, createdAt: saved[1].createdAt }, user: { id: saved[0].id, role: 'user', content: message, createdAt: saved[0].createdAt } });
    res.end();
  } catch (err) {
    console.error('Assistant error:', err);
    if (res.headersSent) return res.end();
    res.status(err.status === 429 ? 429 : 500).json({ msg: err.status === 429 ? err.message : 'The assistant could not answer. Try again.' });
  }
});

module.exports = router;
module.exports.checkAi = checkAi;
module.exports.recordAi = recordAi;

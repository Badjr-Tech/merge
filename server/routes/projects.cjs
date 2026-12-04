const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const prisma = require('../utils/prisma.cjs');
const { requireFeature, planFor, hasFeature } = require('../utils/plans.cjs');
const { sanitizeHtml } = require('../utils/sanitize.cjs');
const crypto = require('crypto');
const { sendEmail, appUrl, layout, button, unsubscribeFooter } = require('../utils/email.cjs');
const { notify, esc } = require('../utils/notify.cjs');
const { QUESTION_LOCK_MS, heldByOther, claim: claimLock, release: releaseLock, lockPayload } = require('../utils/qlock.cjs');
const { questionType, numberUnit, parseNumberAnswer, formatNumberAnswer } = require('../utils/numbers.cjs');

// @route   GET api/projects
// @desc    Get all projects for the logged-in user's company
// @access  Private
router.get('/', auth, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { company: true } });
    if (!user || !user.companyId) {
      return res.status(400).json({ msg: 'User not associated with a company' });
    }

    const { name, status, ownerId, sortBy } = req.query;

    const whereClause = {
      companyId: user.companyId,
      isArchived: false,
    };

    if (name) {
      whereClause.name = {
        contains: name,
        mode: 'insensitive', // Case-insensitive search
      };
    }

    if (status) {
      if (status === 'completed') {
        whereClause.isCompleted = true;
      } else {
        whereClause.status = status;
      }
    } else {
      whereClause.isCompleted = false;
    }

    if (ownerId) {
      whereClause.ownerId = ownerId;
    }

    let orderByClause = { createdAt: 'desc' }; // Default sort

    if (sortBy === 'oldest') {
      orderByClause = { createdAt: 'asc' };
    } else if (sortBy === 'dueDate_asc') {
      orderByClause = { deadlineDate: 'asc' };
    } else if (sortBy === 'dueDate_desc') {
      orderByClause = { deadlineDate: 'desc' };
    }

    const projects = await prisma.project.findMany({
      where: whereClause,
      include: {
        owner: { select: { id: true, username: true, name: true } },
        questions: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { // Use select for scalar fields
            id: true,
            text: true,
            status: true,
            answer: true,
            maxLimit: true,
            limitUnit: true,
            createdAt: true,
            updatedAt: true,
            assignedTo: { select: { id: true, username: true, name: true } },
            assignmentLogs: true, // Include assignment logs
          },
        },
        versions: true,
      },
    });
    res.json(projects);
  } catch (error) {
    console.error('Error fetching projects by company:', error);
    res.status(500).json({ message: 'Internal server error' });
  }
});


// Build (or rebuild) the merged narrative from current answers. Used by compile, request-approval, and review links.
async function mergeNarrative(projectId, userId) {
  const project = await prisma.project.findUnique({ where: { id: projectId }, include: { questions: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { file: { select: { filename: true } } } } } });
  const blocks = [];
  let section = null;
  project.questions.forEach((q, i) => {
    if ((q.section || null) !== section) { section = q.section || null; if (section) blocks.push(`## ${section}`); }
    const body = q.type === 'upload'
      ? (q.file ? `[Attachment: ${q.file.filename}]` : '[Attachment not uploaded yet]')
      : q.type === 'number'
        ? (formatNumberAnswer(q.answer, q.numberUnit) || '[No answer provided]')
        : (q.answer || '[No answer provided]');
    blocks.push(`${i + 1}. ${q.text}\n\n${body}`);
  });
  const narrativeContent = blocks.join('\n\n');
  const existing = await prisma.narrative.findUnique({ where: { projectId }, include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } } });
  if (existing && existing.content === narrativeContent) return existing;
  if (existing) {
    const nextVersion = existing.versions[0] ? existing.versions[0].versionNumber + 1 : 1;
    await prisma.narrativeVersion.create({ data: { narrativeId: existing.id, versionNumber: nextVersion, content: existing.content, note: 'Before re-merge', createdById: userId } });
  }
  return prisma.narrative.upsert({ where: { projectId }, create: { title: `${project.name} - Narrative`, content: narrativeContent, authorId: userId, projectId }, update: { title: `${project.name} - Narrative`, content: narrativeContent, authorId: userId } });
}



// Tell someone a question (or a batch of them) is now theirs. Batched on purpose: assigning a whole
// section should be one email listing the questions, not one per question.
async function notifyAssigned({ projectId, assignedToId, byUserId, questionIds }) {
  try {
    if (!assignedToId || assignedToId === byUserId) return;              // nobody notifies themselves
    const [user, byUser, project, questions] = await Promise.all([
      prisma.user.findUnique({ where: { id: assignedToId }, select: { id: true, companyId: true, email: true, name: true, username: true, assignmentEmails: true } }),
      byUserId ? prisma.user.findUnique({ where: { id: byUserId }, select: { name: true, username: true, email: true } }) : null,
      prisma.project.findUnique({ where: { id: projectId }, select: { id: true, name: true, deadlineDate: true } }),
      prisma.question.findMany({ where: { id: { in: questionIds } }, select: { id: true, text: true, maxLimit: true, limitUnit: true, type: true, section: true } }),
    ]);
    if (!user || !project || !questions.length) return;
    const esc = (t) => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const who = byUser ? (byUser.name || byUser.username) : 'Someone';
    const n = questions.length;
    const due = project.deadlineDate ? `<p>The grant is due <strong>${new Date(project.deadlineDate).toDateString()}</strong>.</p>` : '';
    const list = `<ul>${questions.slice(0, 12).map(q => {
      const lim = q.maxLimit ? ` <span style="color:#9a9a9e">(${q.maxLimit} ${(q.limitUnit || 'words').startsWith('char') ? 'characters' : 'words'})</span>` : '';
      const kind = q.type === 'upload' ? ' <span style="color:#9a9a9e">— upload a file</span>' : q.type === 'number' ? ' <span style="color:#9a9a9e">— a number</span>' : '';
      return `<li>${q.section ? `<span style="color:#9a9a9e">${esc(q.section)} · </span>` : ''}${esc(q.text.length > 140 ? `${q.text.slice(0, 137)}…` : q.text)}${lim}${kind}</li>`;
    }).join('')}</ul>${n > 12 ? `<p>…and ${n - 12} more.</p>` : ''}`;
    const what = n === 1 ? 'a question' : `${n} questions`;
    await notify({
      user, companyId: project.companyId, type: 'assigned',
      title: `${who} assigned you ${what}`,
      body: `${project.name}${project.deadlineDate ? ` · due ${new Date(project.deadlineDate).toDateString()}` : ''}`,
      link: '/app/tasks',
      list: 'assignments',
      replyTo: byUser && byUser.email,
      email: {
        subject: `${who} assigned you ${what} on "${project.name}"`,
        because: 'a question on a grant was assigned to you',
        html: layout(n === 1 ? 'A question is yours' : `${n} questions are yours`, `<p>Hi ${esc(user.name || user.username)},</p><p>${esc(who)} assigned you ${what} on <strong>${esc(project.name)}</strong>.</p>${due}${list}${button(appUrl('/app/tasks'), 'Open my tasks')}`),
        text: `${who} assigned you ${what} on "${project.name}".${project.deadlineDate ? ` Due ${new Date(project.deadlineDate).toDateString()}.` : ''}\n\n${questions.slice(0, 12).map(q => `- ${q.text}`).join('\n')}\n\n${appUrl('/app/tasks')}`,
      },
    });
  } catch (err) { console.error('Assignment notice failed:', err.message); }
}


// An answer was sent back for changes. The owner already hears about approvals; the person who
// actually has to redo the work should hear too.
async function notifyReopened({ question, byUserId }) {
  const [user, byUser, project] = await Promise.all([
    prisma.user.findUnique({ where: { id: question.assignedToId }, select: { id: true, companyId: true, email: true, name: true, username: true, assignmentEmails: true } }),
    prisma.user.findUnique({ where: { id: byUserId }, select: { name: true, username: true, email: true } }),
    prisma.project.findUnique({ where: { id: question.projectId }, select: { id: true, name: true, companyId: true, deadlineDate: true } }),
  ]);
  if (!user || !project) return;
  const esc = (t) => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const who = byUser ? (byUser.name || byUser.username) : 'Someone';
  const q = question.text.length > 160 ? `${question.text.slice(0, 157)}…` : question.text;
  await notify({
    user, companyId: project.companyId, type: 'reopened',
    title: `${who} reopened your answer`,
    body: `${project.name} · ${q}`,
    link: `/app/projects/${project.id}?open=${question.id}`,
    list: 'assignments',
    replyTo: byUser && byUser.email,
    email: {
      subject: `${who} sent your answer back on "${project.name}"`,
      because: 'an answer you wrote was sent back for changes',
      html: layout('An answer needs another look', `<p>Hi ${esc(user.name || user.username)},</p><p>${esc(who)} reopened your answer on <strong>${esc(project.name)}</strong>:</p><blockquote style="border-left:3px solid #7fab61;margin:12px 0;padding:6px 12px">${esc(q)}</blockquote>${project.deadlineDate ? `<p>The grant is due <strong>${new Date(project.deadlineDate).toDateString()}</strong>.</p>` : ''}${button(appUrl(`/app/projects/${project.id}?open=${question.id}`), 'Open the question')}`),
      text: `${who} sent your answer back on "${project.name}": ${q}\n\n${appUrl(`/app/projects/${project.id}?open=${question.id}`)}`,
    },
  });
}

// A grant was marked complete. Everyone who wrote part of it should hear.
async function notifyCompleted({ projectId, byUserId }) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, name: true, companyId: true, ownerId: true, questions: { select: { assignedToId: true } } },
  });
  if (!project) return;
  const byUser = await prisma.user.findUnique({ where: { id: byUserId }, select: { name: true, username: true } });
  const who = byUser ? (byUser.name || byUser.username) : 'Someone';
  const ids = [...new Set([project.ownerId, ...project.questions.map(q => q.assignedToId)].filter(id => id && id !== byUserId))];
  if (!ids.length) return;
  const people = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, companyId: true, email: true, name: true, username: true, assignmentEmails: true } });
  const esc = (t) => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  await Promise.all(people.map(user => notify({
    user, companyId: project.companyId, type: 'completed',
    title: `${project.name} is complete`,
    body: `${who} marked it done. It is in Past proposals now.`,
    link: '/app/past-proposals',
    list: 'assignments',
    email: {
      subject: `"${project.name}" is finished`,
      because: 'you worked on this grant',
      html: layout('That one is done', `<p>Hi ${esc(user.name || user.username)},</p><p>${esc(who)} marked <strong>${esc(project.name)}</strong> complete. Thanks for your part in it.</p><p>It now lives in Past proposals, and every answer in it is searchable in the answer bank for the next application.</p>${button(appUrl('/app/past-proposals'), 'See past proposals')}`),
      text: `${who} marked "${project.name}" complete. It is in Past proposals now: ${appUrl('/app/past-proposals')}`,
    },
  })));
}

// When the last answer is submitted, tell the owner and approvers the project is ready to merge (once).
async function notifyIfComplete(projectId, byUserId) {
  const project = await prisma.project.findUnique({ where: { id: projectId }, include: { questions: { select: { status: true } }, owner: { select: { id: true, companyId: true, email: true, name: true, username: true } }, company: { select: { name: true } } } });
  if (!project || !project.questions.length || project.questions.some(q => q.status !== 'submitted')) return;
  if (project.details && project.details.readyNotifiedAt) return;
  await prisma.project.update({ where: { id: projectId }, data: { details: { ...(project.details || {}), readyNotifiedAt: new Date().toISOString() } } });
  const approvers = await prisma.user.findMany({ where: { companyId: project.companyId, role: { in: ['approver', 'admin'] }, isApproved: true }, select: { id: true, companyId: true, email: true, name: true, username: true } });
  const recipients = [project.owner, ...approvers].filter((u, i, a) => u && a.findIndex(x => x.id === u.id) === i);
  for (const r of recipients) {
    notify({
      user: r, companyId: project.companyId, type: 'ready_to_merge',
      title: `All answers are in on ${project.name}`,
      body: 'Ready to request approval.',
      link: `/app/projects/${project.id}`,
      email: {
        subject: `All answers are in: "${project.name}" is ready for approval`,
        html: layout('All answers are in', `<p>Every question on <strong>${project.name}</strong> has a submitted answer.</p><p>Read them over and request approval. Once approved, the owner merges the answers into one narrative, edits it, and downloads it.</p>${button(appUrl(`/app/projects/${project.id}`), 'Open the project')}`),
        text: `Every question on "${project.name}" has a submitted answer. Open it: ${appUrl(`/app/projects/${project.id}`)}`,
      },
    }).catch(() => {});
  }
}

// The narrative is the thing an approver signs off, so they are told when one exists rather
// than only when the answers landed. Fires on each merge: a re-merge is a new document to read.
async function notifyNarrativeReady(projectId, byUserId) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, name: true, companyId: true },
  });
  if (!project) return;
  const approvers = await prisma.user.findMany({
    where: { companyId: project.companyId, role: 'approver', isApproved: true },
    select: { id: true, companyId: true, email: true, name: true, username: true },
  });
  // Whoever pressed merge does not need telling they pressed merge.
  for (const r of approvers.filter(u => u.id !== byUserId)) {
    notify({
      user: r, companyId: project.companyId, type: 'ready_to_merge',
      title: `${project.name} is merged and ready to read`,
      body: 'The answers are now one narrative, waiting on approval.',
      link: `/app/projects/${project.id}`,
      email: {
        subject: `Ready for your approval: "${project.name}"`,
        html: layout('Ready for your approval', `<p>The answers on <strong>${project.name}</strong> have been merged into one narrative.</p><p>Read it through and approve it, or send it back with a note saying what to change.</p>${button(appUrl(`/app/projects/${project.id}`), 'Read the narrative')}`),
        text: `"${project.name}" has been merged into one narrative and is ready for your approval: ${appUrl(`/app/projects/${project.id}`)}`,
      },
    }).catch(() => {});
  }
}

// @route   POST api/projects
// @desc    Create a project with optional questions (admin or editor)
router.post('/', auth, async (req, res) => {
  const { name, description, deadlineDate, details, questions, kind } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ msg: 'Project name is required.' });
  // The angle is what every drafted answer for this grant follows. A project created without one
  // produces a set of unrelated replies, which is the problem this field exists to solve, so it
  // is a requirement rather than a prompt.
  if (!String((details || {}).themeAngle || '').trim()) {
    return res.status(400).json({ msg: 'Write your angle for this grant. Every answer Merge drafts follows it.' });
  }
  if (!req.user.companyId) return res.status(400).json({ msg: 'You are not attached to a workspace.' });
  if (!['admin', 'editor', 'approver'].includes(req.user.role)) return res.status(403).json({ msg: 'Viewers cannot create projects.' });
  try {
    const company = await prisma.company.findUnique({ where: { id: req.user.companyId }, select: { plan: true, kind: true, trialEndsAt: true, compedUntil: true, pilotEndsAt: true, pilotPlan: true, pilotRevertsTo: true, isStaff: true, addons: true } });
    const plan = planFor(company);
    if (plan.limits.totalProjects !== null) {
      const total = await prisma.project.count({ where: { companyId: req.user.companyId } });
      if (total >= plan.limits.totalProjects) return res.status(402).json({ msg: `The Free plan includes one grant. Upgrade to ${plan.kind === 'writer' ? 'Starter' : 'Solo Writer'} for unlimited grants.`, feature: 'unlimited_projects', upgrade: true });
    }
    let qs = Array.isArray(questions) ? questions.filter(q => q && q.text && q.text.trim()) : [];
    if (plan.limits.questionsPerProject !== null && qs.length > plan.limits.questionsPerProject) return res.status(402).json({ msg: `The Free plan allows ${plan.limits.questionsPerProject} questions per project. Upgrade for unlimited questions.`, feature: 'unlimited_projects', upgrade: true });
    const project = await prisma.project.create({
      data: {
        name: name.trim(),
        description: description || null,
        // Anything other than the two known kinds is a grant, and so is an RFP asked for by a
        // workspace that cannot have them yet: the default is the safe one either way.
        kind: kind === 'rfp' && hasFeature(company, 'rfp') ? 'rfp' : 'grant',
        deadlineDate: deadlineDate ? new Date(deadlineDate) : null,
        details: details || undefined,
        ownerId: req.user.id,
        companyId: req.user.companyId,
        questions: {
          create: qs.map(q => ({
            text: q.text.trim(),
            section: q.section ? String(q.section).trim().slice(0, 200) || null : null,
            type: questionType(q.type),
            numberUnit: questionType(q.type) === 'number' ? numberUnit(q.numberUnit) : null,
            assignedToId: q.assignedToId || null,
            // A word limit belongs to a written answer. A file and a figure have no use for one.
            maxLimit: questionType(q.type) === 'text' && q.maxLimit ? parseInt(q.maxLimit, 10) || null : null,
            limitUnit: questionType(q.type) === 'text' ? (q.limitUnit || null) : null,
            status: 'pending',
          })),
        },
      },
      include: { questions: true, owner: { select: { username: true, name: true } } },
    });
    const logs = project.questions.filter(q => q.assignedToId).map(q => ({ questionId: q.id, assignedById: req.user.id, assignedToId: q.assignedToId }));
    if (logs.length) await prisma.questionAssignmentLog.createMany({ data: logs });
    for (const assignee of [...new Set(logs.map(l => l.assignedToId))]) {
      notifyAssigned({ projectId: project.id, assignedToId: assignee, byUserId: req.user.id, questionIds: logs.filter(l => l.assignedToId === assignee).map(l => l.questionId) });
    }
    res.json(project);
  } catch (err) {
    console.error('Create project error:', err);
    res.status(500).json({ msg: 'Could not create the project.' });
  }
});

// @route   GET api/projects/archived
// @desc    Get all archived projects for the logged-in user's company
// @access  Private
router.get('/archived', auth, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { company: true } });
    if (!user || !user.companyId) {
      return res.status(400).json({ msg: 'User not associated with a company' });
    }

    const projects = await prisma.project.findMany({
      where: {
        companyId: user.companyId,
        isArchived: true,
      },
      include: {
        owner: { select: { id: true, username: true, name: true } },
        company: { select: { name: true } },
      },
    });
    console.log("Archived projects fetched:", projects);
    res.json(projects);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

router.get('/pending-approval-count', auth, async (req, res) => {
  if (req.user.role !== 'approver') {
    return res.status(403).json({ msg: 'Authorization denied. Not an approver.' });
  }

  try {
    const pendingCount = await prisma.approvalRequest.count({
      where: {
        approverId: req.user.id,
        status: 'pending',
      },
    });
    res.json({ count: pendingCount });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});



// @route   GET api/projects/completed
// @desc    Get all completed projects for the logged-in user's company
// @access  Private
router.get('/completed', auth, requireFeature(prisma, 'past_proposals'), async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { company: true } });
    if (!user || !user.companyId) {
      return res.status(400).json({ msg: 'User not associated with a company' });
    }

    const completedProjects = await prisma.project.findMany({
      where: {
        companyId: user.companyId,
        isCompleted: true, // Filter for completed projects
      },
      include: {
        owner: { select: { id: true, username: true, name: true } },
        company: { select: { name: true } },
        // The page counts these and searches them, so they have to come back with the list.
        questions: { select: { id: true, text: true, answer: true, section: true } },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    res.json(completedProjects);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET api/projects/deadlines
// @desc    Get all project deadlines for the logged-in user's company
// @access  Private
router.get('/deadlines', auth, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { company: true } });
    if (!user || !user.companyId) {
      return res.status(400).json({ msg: 'User not associated with a company' });
    }

    const deadlines = await prisma.project.findMany({
      where: {
        companyId: user.companyId,
        isArchived: false,
        deadlineDate: {
          not: null, // Only projects with a deadline date
        },
      },
      select: {
        id: true,
        name: true,
        deadlineDate: true,
        status: true,
        isCompleted: true,
        owner: { select: { id: true, name: true, username: true } },
        questions: { select: { status: true } },
      },
      orderBy: {
        deadlineDate: 'asc', // Order by deadline date
      },
    });

    // Format the deadlines for the client
    const formattedDeadlines = deadlines.map(project => ({
      id: project.id,
      name: project.name,
      projectName: project.name,
      deadlineDate: project.deadlineDate,
      status: project.status,
      isCompleted: project.isCompleted,
      owner: project.owner,
      total: project.questions.length,
      done: project.questions.filter(q => q.status === 'submitted').length,
    }));

    res.json(formattedDeadlines);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET api/projects/pending-approval
// @desc    Get projects pending approval for the current approver
// @access  Private (approver only)
router.get('/pending-approval', auth, async (req, res) => {
  if (req.user.role !== 'approver') {
    return res.status(403).json({ msg: 'Authorization denied. Not an approver.' });
  }

  try {
    const pendingApprovals = await prisma.approvalRequest.findMany({
      where: {
        approverId: req.user.id,
        status: 'pending',
      },
      include: {
        project: {
          include: { owner: { select: { id: true, username: true, name: true } } },
        },
        requestedBy: { select: { id: true, username: true, name: true } },
      },
      orderBy: {
        requestedAt: 'asc',
      },
    });
    console.log('Pending Approvals from DB:', pendingApprovals);
    res.json(pendingApprovals);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET api/projects/rejected
// @desc    Get all rejected projects for the logged-in user's company
// @access  Private
router.get('/rejected', auth, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { company: true } });
    if (!user || !user.companyId) {
      return res.status(400).json({ msg: 'User not associated with a company' });
    }

    const rejectedProjects = await prisma.project.findMany({
      where: {
        companyId: user.companyId,
        status: 'rejected', // Filter for rejected projects
      },
      include: {
        owner: { select: { id: true, username: true, name: true } },
        company: { select: { name: true } },
        approvalRequests: {
          where: { status: 'rejected' },
          orderBy: { respondedAt: 'desc' },
          take: 1, // Get the latest rejection comments
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    res.json(rejectedProjects);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

router.get('/questions/assigned', auth, async (req, res) => {
  try {
    console.log('Fetching assigned questions for user ID:', req.user.id);
    const assignedQuestions = await prisma.question.findMany({
      where: {
        assignedToId: req.user.id,
        project: { isCompleted: false, isArchived: false },
      },
      include: {
        project: {
          select: {
            id: true,
            name: true,
            description: true,
            deadlineDate: true,
          },
        },
        assignedTo: {
          select: {
            id: true,
            username: true,
            name: true,
          },
        },
        assignmentLogs: {
          include: {
            assignedBy: { select: { id: true, username: true, name: true } },
            assignedTo: { select: { id: true, username: true, name: true } },
          },
          orderBy: { assignedAt: 'desc' },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
    console.log('Found assigned questions:', assignedQuestions.length);
    res.json(assignedQuestions);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET /api/projects/with-assigned-questions
// @desc    Get all projects that have at least one assigned question
// @access  Private
router.get('/with-assigned-questions', auth, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { company: true } });
    if (!user || !user.companyId) {
      return res.status(400).json({ msg: 'User not associated with a company' });
    }

    const projects = await prisma.project.findMany({
      where: {
        companyId: user.companyId,
        questions: { some: {} }, // Filter for projects that have at least one question
        // A finished proposal is not work. Without this, importing a past proposal
        // dropped every one of its questions into the uploader's task list.
        isCompleted: false,
        isArchived: false,
      },
      include: {
        owner: { select: { id: true, username: true, name: true } },
        questions: {
          include: {
            assignedTo: { select: { id: true, username: true, name: true } },
            lockedBy: { select: { id: true, username: true, name: true } },
          },
        },
        _count: { select: { kickoffNotes: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json(projects);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   POST api/projects/past-proposals/extract
// @desc    Read a finished proposal (PDF, Word or text) and pull out its question-and-answer pairs
//          so a past proposal can be imported instead of retyped. Returns the pairs for review —
//          nothing is saved until the writer confirms them.
const importUpload = require('multer')({ storage: require('multer').memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
router.post('/past-proposals/extract', auth, requireFeature(prisma, 'past_proposals'), importUpload.single('document'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ msg: 'Choose a file first.' });
    const { checkAi, recordAi } = require('./ai.cjs');
    const gate = await checkAi(req, 'import');
    if (!gate.ok) return res.status(gate.status).json(gate.body);
    if (!process.env.GEMINI_API_KEY) return res.status(500).json({ msg: 'AI is not configured on the server.' });

    const ext = (req.file.originalname.split('.').pop() || '').toLowerCase();
    let text = '';
    if (ext === 'pdf') {
      text = (await require('pdf-parse')(req.file.buffer)).text;
    } else if (ext === 'docx') {
      text = (await require('mammoth').extractRawText({ buffer: req.file.buffer })).value;
    } else if (['txt', 'md', 'rtf'].includes(ext)) {
      text = req.file.buffer.toString('utf8');
    } else {
      return res.status(400).json({ msg: `Merge can read PDF, Word (.docx) and text files. That one is .${ext}.` });
    }
    text = text.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text.length < 200) return res.status(400).json({ msg: 'There is very little readable text in that file. A scanned PDF with no text layer will not work.' });
    const TRUNCATED = text.length > 120000;
    text = text.slice(0, 120000);

    const prompt = `Below is the full text of a completed grant or funding application. Pull out every question the funder asked and the answer that was written for it.

Rules:
- Use the exact wording of each question and each answer from the document. Do not summarise, improve or shorten anything.
- An answer runs from the end of its question all the way to the next question or section heading. Include EVERY paragraph in between, not just the first one. A blank line does not end an answer.
- Copy numbers, percentages, dates and names exactly as written. Those are the facts the writer will reuse.
- Ignore cover pages, tables of contents, headers, footers, page numbers and signature blocks.
- If a section heading groups several questions, put the heading in "section" for each of them.
- If a question clearly asked for an attachment rather than written text, set "answer" to an empty string.
- If the document contains no question-and-answer structure at all, return an empty array.

Return JSON: {"title": "the name of the grant or funder if the document states one, else empty", "pairs": [{"section": "", "question": "", "answer": ""}]}

DOCUMENT:
${text}`;

    const { generateText } = require('../utils/gemini.cjs');
    const raw = await generateText(prompt, { generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 60000, temperature: 0.1 } });
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return res.status(502).json({ msg: 'The AI returned something Merge could not read. Try again.' }); }

    const pairs = (Array.isArray(parsed.pairs) ? parsed.pairs : [])
      .map(p => ({
        section: String(p.section || '').trim().slice(0, 200),
        question: String(p.question || '').trim().slice(0, 2000),
        answer: String(p.answer || '').trim().slice(0, 20000),
      }))
      .filter(p => p.question);

    await recordAi(req.user.companyId, req.user.id, 'import');
    res.json({
      title: String(parsed.title || '').trim().slice(0, 200) || req.file.originalname.replace(/\.[^.]+$/, ''),
      pairs,
      truncated: TRUNCATED,
      source: req.file.originalname,
    });
  } catch (err) {
    console.error('Past proposal import error:', err.message);
    res.status(500).json({ msg: err.status === 429 ? err.message : 'Could not read that document. Try again, or add the questions by hand.' });
  }
});

// @route   POST api/projects/upload-document
// @desc    Upload a document, parse questions/answers, and create a project
// @access  Private
const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage() }); // files will be stored in memory
const pdf = require('pdf-parse'); // Import pdf-parse
router.post('/upload-document', auth, upload.single('document'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ msg: 'No file uploaded' });
    }

    let extractedText = '';
    const fileExtension = req.file.originalname.split('.').pop().toLowerCase();

    if (fileExtension === 'pdf') {
      const dataBuffer = req.file.buffer; // Read from buffer
      const data = await pdf(dataBuffer);
      extractedText = data.text;
    } else if (fileExtension === 'txt') {
      extractedText = req.file.buffer.toString('utf8'); // Read from buffer
    } else {
      // Handle other file types or return an error
      return res.status(400).json({ msg: `Unsupported file type: ${fileExtension}` });
    }

    // --- Improved Q&A Extraction Logic ---
    const questionsAndAnswers = [];
    const sentences = extractedText.split(/(?<=[.?!])\s+/); // Split by sentence-ending punctuation

    let currentQuestion = null;
    let currentAnswerSentences = [];

    for (let i = 0; i < sentences.length; i++) {
      const sentence = sentences[i].trim();
      if (!sentence) continue; // Skip empty sentences

      const isQuestion = sentence.endsWith('?') || /^(who|what|where|when|why|how)\b/i.test(sentence);

      if (isQuestion) {
        // If we have a previous question, save it with its answer
        if (currentQuestion) {
          questionsAndAnswers.push({
            text: currentQuestion,
            answer: currentAnswerSentences.join(' ').trim()
          });
        }
        // Start a new question
        currentQuestion = sentence;
        currentAnswerSentences = [];
      } else {
        // If it's not a question, and we have a current question, add it to the answer
        if (currentQuestion) {
          currentAnswerSentences.push(sentence);
        }
      }
    }

    // Add the last question if any
    if (currentQuestion) {
      questionsAndAnswers.push({
        text: currentQuestion,
        answer: currentAnswerSentences.join(' ').trim()
      });
    }

    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { company: true } });
    if (!user || !user.companyId) {
      return res.status(400).json({ msg: 'User not associated with a company' });
    }

    const projectName = `Parsed Project from ${req.file.originalname}`;
    const projectDescription = extractedText.substring(0, 500) + (extractedText.length > 500 ? '...' : ''); // Use first 500 chars as description

    const newProject = await prisma.project.create({
      data: {
        name: projectName,
        description: projectDescription,
        ownerId: req.user.id,
        companyId: user.companyId,
        isCompleted: true, // Mark as completed for past projects
        questions: {
          create: questionsAndAnswers.length > 0 ? questionsAndAnswers.map(qa => ({
            text: qa.text,
            // For now, we're storing the answer in the question's description or a separate field if available
            // Since our Question model only has 'text', we'll append answer to text for now or ignore.
            // For this iteration, we'll just create questions.
            status: 'pending', // Default status for newly parsed questions
          })) : [{ text: 'No specific questions found. Document parsed.', status: 'completed' }],
        },
      },
      include: {
        questions: true,
      },
    });
    res.json({ msg: 'Document uploaded and project created successfully', project: newProject });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
}); // This closes the router.post('/upload-document', ...) route

    // No need to clean up file as it was stored in memory

// @route   POST api/projects/parse-pasted-text
// @desc    Parse pasted text and create a new completed project
// @access  Private
router.post('/parse-pasted-text', auth, async (req, res) => {
  const { content } = req.body;

  if (!content) {
    return res.status(400).json({ msg: 'No content provided' });
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { company: true } });
    if (!user || !user.companyId) {
      return res.status(400).json({ msg: 'User not associated with a company' });
    }

    const lines = content.split('\n');
    const name = lines[0];
    const description = lines.slice(1).join('\n');

    // --- Improved Q&A Extraction Logic ---
    const questionsAndAnswers = [];
    const sentences = content.split(/(?<=[.?!])\s+/); // Split by sentence-ending punctuation

    let currentQuestion = null;
    let currentAnswerSentences = [];

    for (let i = 0; i < sentences.length; i++) {
      const sentence = sentences[i].trim();
      if (!sentence) continue; // Skip empty sentences

      const isQuestion = sentence.endsWith('?') || /^(who|what|where|when|why|how)\b/i.test(sentence);

      if (isQuestion) {
        // If we have a previous question, save it with its answer
        if (currentQuestion) {
          questionsAndAnswers.push({
            text: currentQuestion,
            answer: currentAnswerSentences.join(' ').trim()
          });
        }
        // Start a new question
        currentQuestion = sentence;
        currentAnswerSentences = [];
      } else {
        // If it's not a question, and we have a current question, add it to the answer
        if (currentQuestion) {
          currentAnswerSentences.push(sentence);
        }
      }
    }

    // Add the last question if any
    if (currentQuestion) {
      questionsAndAnswers.push({
        text: currentQuestion,
        answer: currentAnswerSentences.join(' ').trim()
      });
    }

    const newProject = await prisma.project.create({
      data: {
        name,
        description,
        ownerId: req.user.id,
        companyId: user.companyId,
        isCompleted: true,
        status: 'completed',
        questions: {
          create: questionsAndAnswers.length > 0 ? questionsAndAnswers.map(qa => ({
            text: qa.text,
            answer: qa.answer,
            status: 'pending',
          })) : [],
        },
      },
      include: {
        owner: { select: { id: true, username: true, name: true } },
        company: { select: { name: true } },
        questions: true,
      }
    });

    res.json({ msg: 'Project created successfully', project: newProject });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// ---------- Answer bank ----------

const { similarity, answeredQuestions } = require('../utils/similar.cjs');

// @route   GET api/projects/answers/bank?q=
// @desc    Every answered question in the workspace, searchable
router.get('/answers/bank', auth, requireFeature(prisma, 'answer_bank'), async (req, res) => {
  try {
    if (!req.user.companyId) return res.status(400).json({ msg: 'You are not attached to a workspace.' });
    const rows = await answeredQuestions(req.user.companyId);
    const q = String(req.query.q || '').trim();
    let out = rows;
    if (q) {
      out = rows.map(r => ({ ...r, score: Math.max(similarity(q, r.text), (r.answer.toLowerCase().includes(q.toLowerCase()) || r.text.toLowerCase().includes(q.toLowerCase())) ? 0.6 : 0) }))
        .filter(r => r.score > 0).sort((a, b) => b.score - a.score);
    }
    res.json(out.slice(0, 200));
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET api/projects/questions/:id/similar
// @desc    Previously answered questions that look like this one
router.get('/questions/:id/similar', auth, requireFeature(prisma, 'answer_bank'), async (req, res) => {
  try {
    const question = await prisma.question.findUnique({ where: { id: req.params.id }, include: { project: { select: { companyId: true, id: true } } } });
    if (!question || question.project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Question not found' });
    const rows = await answeredQuestions(req.user.companyId, question.id);
    const matches = rows
      .map(r => ({ ...r, score: similarity(question.text, r.text) }))
      .filter(r => r.score >= 0.3)
      .sort((a, b) => b.score - a.score || new Date(b.updatedAt) - new Date(a.updatedAt))
      .slice(0, 3);
    res.json(matches);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET api/projects/:id/narrative/versions  (Premium)
router.get('/:id/narrative/versions', auth, requireFeature(prisma, 'narrative_editing'), async (req, res) => {
  try {
    const narrative = await prisma.narrative.findUnique({ where: { projectId: req.params.id }, include: { project: { select: { companyId: true } }, versions: { orderBy: { versionNumber: 'desc' } } } });
    if (!narrative || narrative.project.companyId !== req.user.companyId) return res.json([]);
    const userIds = [...new Set(narrative.versions.map(v => v.createdById))];
    const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, username: true } });
    const byId = Object.fromEntries(users.map(u => [u.id, u]));
    res.json(narrative.versions.map(v => ({ ...v, createdBy: byId[v.createdById] || null })));
  } catch (err) { res.status(500).send('Server Error'); }
});

// @route   PUT api/projects/:id/narrative  (Premium) — edit the merged document; previous text is saved as a version
router.put('/:id/narrative', auth, requireFeature(prisma, 'narrative_editing'), async (req, res) => {
  const content = String(req.body.content || '');
  const note = req.body.note ? String(req.body.note).slice(0, 200) : null;
  if (!content.trim()) return res.status(400).json({ msg: 'The narrative cannot be empty.' });
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id }, include: { narrative: { include: { versions: { orderBy: { versionNumber: 'desc' }, take: 1 } } } } });
    if (!project || project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Project not found' });
    if (project.ownerId !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ msg: 'Only the project owner or an admin can edit the merged narrative.' });
    if (!project.narrative) return res.status(400).json({ msg: 'Merge the answers first, then edit the narrative.' });
    const prev = project.narrative;
    const nextVersion = prev.versions[0] ? prev.versions[0].versionNumber + 1 : 1;
    const [, narrative] = await prisma.$transaction([
      prisma.narrativeVersion.create({ data: { narrativeId: prev.id, versionNumber: nextVersion, content: prev.content, note: note || 'Edited', createdById: req.user.id } }),
      prisma.narrative.update({ where: { id: prev.id }, data: { content, authorId: req.user.id } }),
    ]);
    res.json(narrative);
  } catch (err) { console.error(err); res.status(500).send('Server Error'); }
});

// @route   POST api/projects/:id/narrative/restore/:versionId  (Premium)
router.post('/:id/narrative/restore/:versionId', auth, requireFeature(prisma, 'narrative_editing'), async (req, res) => {
  try {
    const narrative = await prisma.narrative.findUnique({ where: { projectId: req.params.id }, include: { project: { select: { companyId: true } }, versions: { orderBy: { versionNumber: 'desc' }, take: 1 } } });
    if (!narrative || narrative.project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Narrative not found' });
    const version = await prisma.narrativeVersion.findUnique({ where: { id: req.params.versionId } });
    if (!version || version.narrativeId !== narrative.id) return res.status(404).json({ msg: 'Version not found' });
    const nextVersion = narrative.versions[0] ? narrative.versions[0].versionNumber + 1 : 1;
    const [, updated] = await prisma.$transaction([
      prisma.narrativeVersion.create({ data: { narrativeId: narrative.id, versionNumber: nextVersion, content: narrative.content, note: `Before restoring v${version.versionNumber}`, createdById: req.user.id } }),
      prisma.narrative.update({ where: { id: narrative.id }, data: { content: version.content, authorId: req.user.id } }),
    ]);
    res.json(updated);
  } catch (err) { res.status(500).send('Server Error'); }
});

// @route   GET api/projects/:id/export/:format  (pdf | docx)
// @desc    Download the merged narrative as a document
router.get('/:id/export/:format', auth, async (req, res) => {
  const { buildPdf, buildDocx, safeName } = require('../utils/export.cjs');
  const format = String(req.params.format || '').toLowerCase();
  if (!['pdf', 'docx'].includes(format)) return res.status(400).json({ msg: 'Format must be pdf or docx.' });
  try {
    const project = await prisma.project.findUnique({
      where: { id: req.params.id },
      include: { questions: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { text: true, answer: true, section: true, type: true, numberUnit: true, file: { select: { filename: true } } } }, company: { select: { name: true, plan: true, kind: true, trialEndsAt: true, compedUntil: true, pilotEndsAt: true, pilotPlan: true, pilotRevertsTo: true, isStaff: true, addons: true, brand: true, logoKey: true } }, narrative: true },
    });
    if (!project || project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Project not found' });
    // Premium workspaces can edit the merged document; exports then use that text instead of raw answers.
    if (project.narrative && hasFeature(project.company, 'narrative_editing')) project.narrativeText = project.narrative.content;
    const filename = `${safeName(project.name)}.${format}`;
    // Branding is sold on the Companies plan, so the colors and logo only reach the document
    // for a workspace entitled to them. pdfkit cannot place an SVG, so one is left off.
    const branded = hasFeature(project.company, 'custom_branding');
    if (!branded) project.company.brand = null;
    // Both documents carry the logo. Neither pdfkit nor Word can place an SVG, so one is left
    // off rather than failing the export.
    let logo = null;
    if (branded && project.company.logoKey) {
      const blob = require('../utils/blob.cjs');
      const file = await blob.getBytes(project.company.logoKey);
      if (file && file.contentType !== 'image/svg+xml') logo = file.buffer;
    }
    if (format === 'pdf') {
      const buf = await buildPdf(project, project.company, logo);
      res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${filename}"` });
      return res.send(buf);
    }
    const buf = await buildDocx(project, project.company, logo);
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Content-Disposition': `attachment; filename="${filename}"` });
    return res.send(buf);
  } catch (err) {
    console.error(`Export error (${format}, project ${req.params.id}):`, err && err.stack ? err.stack : err);
    // Staff workspaces see the underlying reason so a failure can be reported precisely.
    let detail = null;
    try {
      const c = await prisma.company.findUnique({ where: { id: req.user.companyId }, select: { isStaff: true } });
      if (c && c.isStaff) detail = err && err.message ? err.message : String(err);
    } catch (e) { /* the reason is in the log either way */ }
    res.status(500).json({ msg: 'Could not build the document.', detail });
  }
});

// @route   GET api/projects/dashboard
// @desc    Summary numbers for the dashboard
router.get('/dashboard/summary', auth, async (req, res) => {
  try {
    if (!req.user.companyId) return res.status(400).json({ msg: 'You are not attached to a workspace.' });
    const companyId = req.user.companyId;
    const [active, pendingApproval, myOpenQuestions, upcoming, recent, company, projectCount, answeredCount, peopleCount, fileCount] = await Promise.all([
      prisma.project.count({ where: { companyId, isArchived: false, isCompleted: false } }),
      prisma.project.count({ where: { companyId, isArchived: false, status: 'pending_approval' } }),
      prisma.question.count({ where: { assignedToId: req.user.id, status: { not: 'submitted' }, project: { companyId, isArchived: false, isCompleted: false } } }),
      prisma.project.findMany({
        where: { companyId, isArchived: false, isCompleted: false, deadlineDate: { gte: new Date() } },
        orderBy: { deadlineDate: 'asc' }, take: 5,
        select: { id: true, name: true, deadlineDate: true, status: true, questions: { select: { status: true } } },
      }),
      prisma.project.findMany({
        where: { companyId, isArchived: false },
        orderBy: { createdAt: 'desc' }, take: 5,
        select: { id: true, name: true, createdAt: true, status: true, isCompleted: true, owner: { select: { name: true, username: true } }, questions: { select: { status: true } } },
      }),
      // Setting-up state. A new workspace is told what to do next from its own real progress
      // rather than from a date or a dismissed banner, so the list is honest about where they
      // actually are and disappears on its own once they are properly started.
      prisma.company.findUnique({ where: { id: companyId }, select: { profile: true, kind: true } }),
      prisma.project.count({ where: { companyId } }),
      prisma.question.count({ where: { project: { companyId }, answer: { not: null } } }),
      prisma.user.count({ where: { companyId, isApproved: true } }),
      prisma.file.count({ where: { companyId } }),
    ]);
    const profile = (company && company.profile) || {};
    // The profile counts as done when Merge has something to write from: the mission, or the
    // pasted background it can read one out of. A website on its own is not enough to write with.
    const setup = {
      kind: (company && company.kind) === 'writer' ? 'writer' : 'team',
      profile: Boolean(String(profile.mission || '').trim() || String(profile.background || '').trim()),
      project: projectCount > 0,
      answer: answeredCount > 0,
      team: peopleCount > 1,
      file: fileCount > 0,
    };
    setup.done = setup.profile && setup.project && setup.answer && (setup.kind === 'writer' ? setup.file : setup.team);
    let awaitingMyApproval = 0;
    if (req.user.role === 'approver') {
      awaitingMyApproval = await prisma.approvalRequest.count({ where: { approverId: req.user.id, status: 'pending' } });
    }
    res.json({ active, pendingApproval, myOpenQuestions, awaitingMyApproval, upcoming, recent, setup });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});


// @route   GET api/projects/:id
// @desc    Get a single project by ID
// @access  Private
// @route   GET api/projects/removed/list
// @desc    Projects removed from the workspace, with their text (Settings → Removed)
router.get('/removed/list', auth, async (req, res) => {
  try {
    const projects = await prisma.project.findMany({
      where: { companyId: req.user.companyId, removedAt: { not: null } },
      orderBy: { removedAt: 'desc' },
      select: {
        id: true, name: true, description: true, deadlineDate: true, removedAt: true, createdAt: true,
        owner: { select: { id: true, username: true, name: true } },
        questions: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, text: true, answer: true, section: true, type: true, numberUnit: true, status: true } },
        narrative: { select: { content: true } },
      },
    });
    res.json(projects);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ msg: 'Server Error' });
  }
});

// @route   POST api/projects/:id/restore
// @desc    Put a removed project back (owner or admin)
router.post('/:id/restore', auth, async (req, res) => {
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id }, include: { company: { select: { plan: true, kind: true, trialEndsAt: true, compedUntil: true, pilotEndsAt: true, pilotPlan: true, pilotRevertsTo: true, isStaff: true, addons: true } } } });
    if (!project || project.companyId !== req.user.companyId || !project.removedAt) return res.status(404).json({ msg: 'Project not found' });
    if (project.ownerId !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ msg: 'Only the project owner or an admin can restore it.' });
    const plan = planFor(project.company);
    if (plan.limits.totalProjects !== null) {
      const total = await prisma.project.count({ where: { companyId: req.user.companyId } });
      if (total >= plan.limits.totalProjects) return res.status(402).json({ msg: 'The Free plan includes one grant. Remove the current one or upgrade to restore this project.', feature: 'unlimited_projects', upgrade: true });
    }
    await prisma.project.update({ where: { id: project.id }, data: { removedAt: null, removedById: null } });
    res.json({ msg: 'Project restored.' });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ msg: 'Server Error' });
  }
});

// @route   DELETE api/projects/:id/permanent
// @desc    Permanently delete a removed project (admin)
router.delete('/:id/permanent', auth, async (req, res) => {
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!project || project.companyId !== req.user.companyId || !project.removedAt) return res.status(404).json({ msg: 'Project not found' });
    if (project.ownerId !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ msg: 'Only the project owner or an admin can delete it.' });
    await prisma.$transaction([
      prisma.aIReviewLog.deleteMany({ where: { projectId: project.id } }),
      prisma.approvalRequest.deleteMany({ where: { projectId: project.id } }),
      prisma.assistantMessage.updateMany({ where: { projectId: project.id }, data: { projectId: null } }),
      prisma.project.delete({ where: { id: project.id } }),
    ]);
    res.json({ msg: 'Project deleted permanently.' });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ msg: 'Server Error' });
  }
});

router.get('/:id', auth, async (req, res) => {
  try {
    const project = await prisma.project.findUnique({
      where: { id: req.params.id },
      include: {
        owner: { select: { id: true, username: true, name: true } },
        questions: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          include: {
            assignedTo: { select: { id: true, username: true, name: true } },
            lockedBy: { select: { id: true, username: true, name: true } },
            attestedBy: { select: { id: true, username: true, name: true } },
            file: { select: { id: true, filename: true } },
            assignmentLogs: {
              include: {
                assignedBy: { select: { id: true, username: true, name: true } },
                assignedTo: { select: { id: true, username: true, name: true } },
              },
            },
          },
        },
        narrative: true,
        company: { select: { name: true } },
        approvalRequests: {
          orderBy: { requestedAt: 'desc' },
          include: { approver: { select: { id: true, username: true, name: true } }, requestedBy: { select: { id: true, username: true, name: true } } },
        },
        reviewComments2: { orderBy: { createdAt: 'asc' } },
      },
    });

    if (!project || project.companyId !== req.user.companyId || project.removedAt) {
      return res.status(404).json({ msg: 'Project not found' });
    }

    res.json(project);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   PUT api/projects/:id
// @desc    Update a project
// @access  Private (owner only)
router.put('/:id', auth, async (req, res) => {
  const { name, description, details, isCompleted, kind } = req.body; // Add isCompleted

  // Only guard an edit that actually touches the angle. Calls that send no details at all
  // (archive, mark complete) must keep working, including on projects created before the
  // angle was required.
  if (details && Object.prototype.hasOwnProperty.call(details, 'themeAngle') && !String(details.themeAngle || '').trim()) {
    return res.status(400).json({ msg: 'Write your angle for this grant. Every answer Merge drafts follows it.' });
  }

  try {
    let project = await prisma.project.findUnique({ where: { id: req.params.id }, include: { company: true } });

    if (!project) {
      return res.status(404).json({ msg: 'Project not found' });
    }

    if (project.ownerId !== req.user.id && !(req.user.role === 'admin' && project.companyId === req.user.companyId)) {
      return res.status(401).json({ msg: 'User not authorized to update this project' });
    }

    const wasCompleted = project.isCompleted;

    // Create a snapshot before updating
    const latestVersion = await prisma.projectVersion.findMany({
      where: { projectId: project.id },
      orderBy: { versionNumber: 'desc' },
      take: 1,
    });

    const newVersionNumber = latestVersion.length > 0 ? latestVersion[0].versionNumber + 1 : 1;

    await prisma.projectVersion.create({
      data: {
        projectId: project.id,
        versionNumber: newVersionNumber,
        snapshot: { ...project, companyName: project.company?.name || null }, // Store the current project state as a snapshot, including companyName for display
        createdById: req.user.id,
      },
    });

    project = await prisma.project.update({
      where: { id: req.params.id },
      data: {
        name: name || project.name,
        // Switchable after the fact: people find out a grant is really an RFP, and the kind
        // only decides labels and how the document is built, so changing it costs nothing.
        kind: (kind === 'rfp' && hasFeature(project.company, 'rfp')) || kind === 'grant' ? kind : project.kind,
        details: details || project.details,
        description: description !== undefined ? description : project.description,
        deadlineDate: req.body.deadlineDate !== undefined ? (req.body.deadlineDate ? new Date(req.body.deadlineDate) : null) : project.deadlineDate,
        isCompleted: typeof isCompleted === 'boolean' ? isCompleted : project.isCompleted, // Update isCompleted
      },
    });
    if (isCompleted === true && !wasCompleted) notifyCompleted({ projectId: project.id, byUserId: req.user.id }).catch(() => {});
    res.json(project);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   DELETE api/projects/:id
// @desc    Delete a project
// @access  Private (owner only)
router.delete('/:id', auth, async (req, res) => {
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id }, include: { company: true } });

    if (!project) {
      return res.status(404).json({ msg: 'Project not found' });
    }

    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || user.companyId !== project.companyId) {
      return res.status(401).json({ msg: 'User not authorized to delete this project' });
    }

    if (project.ownerId !== req.user.id && user.role !== 'admin') {
      return res.status(401).json({ msg: 'User not authorized to delete this project' });
    }

    // Soft delete: hide it everywhere but keep the text under Settings → Removed. Kill any share link.
    await prisma.project.update({ where: { id: req.params.id }, data: { removedAt: new Date(), removedById: req.user.id, reviewToken: null } });
    res.json({ msg: 'Project removed. You can find its text under Settings → Removed.' });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ msg: 'Server Error' });
  }
});

// @route   GET api/projects/:id/versions
// @desc    Get all versions for a project
// @access  Private
router.get('/:id/versions', auth, async (req, res) => {
  try {
    const projectVersions = await prisma.projectVersion.findMany({
      where: { projectId: req.params.id },
      orderBy: { createdAt: 'desc' },
      include: { createdBy: { select: { id: true, username: true, name: true } } },
    });
    res.json(projectVersions);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET api/projects/:projectId/summary
// @desc    Get summary of questions for a project (total, completed, user completion status)
// @access  Private
router.get('/:projectId/summary', auth, async (req, res) => {
  try {
    const { projectId } = req.params;

    // Verify project exists and user has access
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: { owner: true, company: true }
    });

    if (!project) {
      return res.status(404).json({ msg: 'Project not found' });
    }

    // Ensure user belongs to the same company as the project
    if (req.user.companyId !== project.companyId) {
      return res.status(401).json({ msg: 'Not authorized to view this project summary' });
    }

    const questions = await prisma.question.findMany({
      where: { projectId },
      include: {
        assignedTo: {
          select: { id: true, username: true, name: true }
        }
      }
    });

    const totalQuestions = questions.length;
    const completedQuestions = questions.filter(q => q.status === 'completed' || q.status === 'submitted').length;

    const userCompletion = {};
    const allAssignees = new Set();

    questions.forEach(q => {
      if (q.assignedTo) {
        const userId = q.assignedTo.id;
        const username = q.assignedTo.username;
        allAssignees.add(userId);

        if (!userCompletion[userId]) {
          userCompletion[userId] = {
            id: userId,
            username: username,
            totalAssigned: 0,
            completed: 0,
            pending: 0,
            submitted: 0,
            notCompleted: 0 // Questions not yet completed or submitted
          };
        }
        userCompletion[userId].totalAssigned++;
        if (q.status === 'completed') {
          userCompletion[userId].completed++;
        } else if (q.status === 'submitted') {
          userCompletion[userId].submitted++;
        } else {
          userCompletion[userId].pending++;
        }
      }
    });

    // Calculate notCompleted for each user
    Object.values(userCompletion).forEach(user => {
      user.notCompleted = user.totalAssigned - (user.completed + user.submitted);
    });

    // Get all users in the company to identify those who haven't been assigned any questions
    const companyUsers = await prisma.user.findMany({
      where: { companyId: project.companyId },
      select: { id: true, username: true, name: true }
    });

    const usersNotAssigned = companyUsers.filter(u => !allAssignees.has(u.id));

    // Identify users who have assigned questions but haven't completed all of them
    const usersWithIncompleteQuestions = Object.values(userCompletion).filter(user => user.notCompleted > 0);

    res.json({
      totalQuestions,
      completedQuestions,
      userCompletion: Object.values(userCompletion),
      usersNotAssigned,
      usersWithIncompleteQuestions
    });

  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});



// @route   GET api/projects/deadlines
// @desc    Get all project deadlines for the logged-in user's company
// @access  Private
router.get('/deadlines', auth, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { company: true } });
    if (!user || !user.companyId) {
      return res.status(400).json({ msg: 'User not associated with a company' });
    }

    const deadlines = await prisma.project.findMany({
      where: {
        companyId: user.companyId,
        isArchived: false,
        deadlineDate: {
          not: null, // Only projects with a deadline date
        },
      },
      select: {
        id: true,
        name: true,
        deadlineDate: true,
        status: true,
        isCompleted: true,
        owner: { select: { id: true, name: true, username: true } },
        questions: { select: { status: true } },
      },
      orderBy: {
        deadlineDate: 'asc', // Order by deadline date
      },
    });

    // Format the deadlines for the client
    const formattedDeadlines = deadlines.map(project => ({
      id: project.id,
      name: project.name,
      projectName: project.name,
      deadlineDate: project.deadlineDate,
      status: project.status,
      isCompleted: project.isCompleted,
      owner: project.owner,
      total: project.questions.length,
      done: project.questions.filter(q => q.status === 'submitted').length,
    }));

    res.json(formattedDeadlines);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET api/projects/pending-approval
// @desc    Get projects pending approval for the current approver
// @access  Private (approver only)
router.get('/pending-approval', auth, async (req, res) => {
  if (req.user.role !== 'approver') {
    return res.status(403).json({ msg: 'Authorization denied. Not an approver.' });
  }

  try {
    const pendingApprovals = await prisma.approvalRequest.findMany({
      where: {
        approverId: req.user.id,
        status: 'pending',
      },
      include: {
        project: {
          include: { owner: { select: { id: true, username: true, name: true } } },
        },
        requestedBy: { select: { id: true, username: true, name: true } },
      },
      orderBy: {
        requestedAt: 'asc',
      },
    });
    console.log('Pending Approvals from DB:', pendingApprovals);
    res.json(pendingApprovals);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   POST api/projects/:id/request-approval
// @desc    Request approval for a project
// @access  Private
router.post('/:id/request-approval', auth, async (req, res) => {
  const { approverId, secondApproverId } = req.body;

  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!project) {
      return res.status(404).json({ msg: 'Project not found' });
    }

    // Project owner or a workspace admin can request approval
    if (project.ownerId !== req.user.id && !(req.user.role === 'admin' && project.companyId === req.user.companyId)) {
      return res.status(401).json({ msg: 'User not authorized to request approval for this project' });
    }

    const approvalCompany = await prisma.company.findUnique({ where: { id: project.companyId }, select: { plan: true, kind: true, trialEndsAt: true, compedUntil: true, pilotEndsAt: true, pilotPlan: true, pilotRevertsTo: true, isStaff: true, addons: true } });
    if (!hasFeature(approvalCompany, 'approvals')) return res.status(402).json({ msg: 'Approvals are part of team workspaces.', feature: 'approvals', upgrade: true });

    // Ensure the approver exists and is in the same company
    const approver = await prisma.user.findUnique({ where: { id: approverId } });
    if (!approver || approver.companyId !== project.companyId || approver.role !== 'approver') {
      return res.status(400).json({ msg: 'Invalid approver selected' });
    }

    // The second level is optional and chosen per grant. It only means anything once the first
    // has signed off, so it is checked here but not told about anything yet.
    let second = null;
    if (secondApproverId) {
      if (secondApproverId === approverId) {
        return res.status(400).json({ msg: 'The second approver has to be someone other than the first.' });
      }
      second = await prisma.user.findUnique({ where: { id: secondApproverId } });
      if (!second || second.companyId !== project.companyId || second.role !== 'approver') {
        return res.status(400).json({ msg: 'Invalid second approver selected' });
      }
    }

    const allIn = await prisma.question.count({ where: { projectId: project.id, status: { not: 'submitted' } } });
    const total = await prisma.question.count({ where: { projectId: project.id } });
    if (!total) return res.status(400).json({ msg: 'Add questions and answers before requesting approval.' });
    if (allIn > 0) return res.status(400).json({ msg: `${allIn} answer${allIn === 1 ? ' is' : 's are'} not submitted yet. Approval unlocks once every answer is in.` });

    // What an approver signs off is the merged document, so there has to be one. Approving the
    // answers one at a time meant the owner could rewrite them while merging afterwards and
    // submit a proposal the approver had never read.
    const merged = await prisma.narrative.findUnique({ where: { projectId: project.id }, select: { content: true } });
    if (!merged || !merged.content.trim()) {
      return res.status(400).json({ msg: 'Merge the answers into one document first. That document is what your approver reads and signs off.' });
    }

    // Update project status
    await prisma.project.update({
      where: { id: req.params.id },
      data: { status: 'pending_approval' },
    });

    // A fresh request supersedes anything still open from a previous one, so a re-request does
    // not leave a second approver queued behind a sign-off that is no longer happening.
    await prisma.approvalRequest.updateMany({
      where: { projectId: req.params.id, status: { in: ['pending', 'waiting'] } },
      data: { status: 'rescinded', respondedAt: new Date() },
    });

    // Create approval request log
    const approvalRequest = await prisma.approvalRequest.create({
      data: {
        projectId: req.params.id,
        requestedById: req.user.id,
        approverId: approverId,
        level: 1,
        status: 'pending',
      },
    });

    // Queued, not pending: the second approver's inbox stays clear until the first signs off,
    // so nobody reads a proposal that is still going to change.
    if (second) {
      await prisma.approvalRequest.create({
        data: {
          projectId: req.params.id,
          requestedById: req.user.id,
          approverId: second.id,
          level: 2,
          status: 'waiting',
        },
      });
    }

    // Tell the approver — without this the request sits unseen until they happen to log in.
    (async () => {
      const requester = await prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true, username: true, email: true } });
      const who = requester ? (requester.name || requester.username) : 'Someone';
      const esc = (t) => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
      const due = project.deadlineDate ? `<p>The grant is due <strong>${new Date(project.deadlineDate).toDateString()}</strong>.</p>` : '';
      await notify({
        user: approver, companyId: project.companyId, type: 'approval_requested',
        title: `${who} asked you to approve ${project.name}`,
        body: `All ${total} answer${total === 1 ? '' : 's'} submitted.${second ? ' Yours is the first of two sign-offs.' : ''}${project.deadlineDate ? ` Due ${new Date(project.deadlineDate).toDateString()}.` : ''}`,
        link: `/app/approvals/${project.id}`,
        replyTo: requester && requester.email,
        email: {
        subject: `${who} asked you to approve "${project.name}"`,
        html: layout('A proposal needs your approval', `<p>Hi ${esc(approver.name || approver.username)},</p><p>${esc(who)} finished <strong>${esc(project.name)}</strong> and asked for your approval. All ${total} answer${total === 1 ? ' is' : 's are'} submitted.</p>${due}<p>Read it through, then approve it or send it back with notes on the questions that need work.</p>${second ? `<p>Yours is the first of two sign-offs. ${esc(second.name || second.username)} sees it after you approve it.</p>` : ''}${button(appUrl(`/app/approvals/${project.id}`), 'Review the proposal')}`),
        text: `${who} asked you to approve "${project.name}". All ${total} answers are submitted.${project.deadlineDate ? ` Due ${new Date(project.deadlineDate).toDateString()}.` : ''}\n\n${appUrl(`/app/projects/${project.id}`)}`,
        },
      });
    })().catch(err => console.error('Approval notice failed:', err.message));

    res.json({ msg: 'Approval request sent', approvalRequest });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET api/projects/rejected
// @desc    Get all rejected projects for the logged-in user's company
// @access  Private
router.get('/rejected', auth, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, include: { company: true } });
    if (!user || !user.companyId) {
      return res.status(400).json({ msg: 'User not associated with a company' });
    }

    const rejectedProjects = await prisma.project.findMany({
      where: {
        companyId: user.companyId,
        status: 'rejected', // Filter for rejected projects
      },
      include: {
        owner: { select: { id: true, username: true, name: true } },
        company: { select: { name: true } },
        approvalRequests: {
          where: { status: 'rejected' },
          orderBy: { respondedAt: 'desc' },
          take: 1, // Get the latest rejection comments
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    res.json(rejectedProjects);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   PUT api/projects/:id/respond-approval
// @desc    Approve or reject a project
// @access  Private (approver only)
router.put('/:id/respond-approval', auth, async (req, res) => {
  if (req.user.role !== 'approver') {
    return res.status(403).json({ msg: 'Authorization denied. Not an approver.' });
  }

  const { approvalStatus, comments } = req.body; // approvalStatus: 'approved' or 'rejected'

  try {
    const approvalRequest = await prisma.approvalRequest.findFirst({
      where: {
        projectId: req.params.id,
        approverId: req.user.id,
        status: 'pending',
      },
    });

    if (!approvalRequest) {
      return res.status(404).json({ msg: 'Pending approval request not found for this project and approver.' });
    }

    // Update the approval request
    await prisma.approvalRequest.update({
      where: { id: approvalRequest.id },
      data: {
        status: approvalStatus,
        comments: comments || null,
        respondedAt: new Date(),
      },
    });

    // An approval at the first level is a handover, not an outcome: the proposal stays out for
    // approval and moves to whoever was queued behind this one. Only the last level decides.
    const nextUp = approvalStatus === 'approved'
      ? await prisma.approvalRequest.findFirst({
        where: { projectId: req.params.id, status: 'waiting', level: { gt: approvalRequest.level } },
        orderBy: { level: 'asc' },
        include: { approver: { select: { id: true, email: true, name: true, username: true, companyId: true, assignmentEmails: true } } },
      })
      : null;

    // A rejection ends the chain. Leaving a queued level alive would hand the next approver a
    // proposal that has already been sent back to the writer.
    if (approvalStatus === 'rejected') {
      await prisma.approvalRequest.updateMany({
        where: { projectId: req.params.id, status: 'waiting' },
        data: { status: 'cancelled', respondedAt: new Date() },
      });
    }

    const approver = await prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true, username: true } });
    const who = approver.name || approver.username;

    if (nextUp) {
      await prisma.approvalRequest.update({
        where: { id: nextUp.id },
        data: { status: 'pending', requestedAt: new Date() },
      });
      const handover = await prisma.project.findUnique({
        where: { id: req.params.id },
        include: { owner: { select: { id: true, companyId: true, email: true, name: true, username: true } } },
      });
      const nextName = nextUp.approver.name || nextUp.approver.username;
      notify({
        user: nextUp.approver, companyId: handover.companyId, type: 'approval_requested',
        title: `${who} approved ${handover.name} — it is with you now`,
        body: `${who} signed off on the first level. Yours is the last word on it.`,
        link: `/app/approvals/${handover.id}`,
        email: {
          subject: `Your approval is the last step on "${handover.name}"`,
          html: layout('A proposal needs your approval', `<p>Hi ${esc(nextName)},</p><p><strong>${esc(handover.name)}</strong> has had its first sign-off from ${esc(who)}${comments ? ', who left a note' : ''}.</p>${comments ? `<blockquote style="border-left:3px solid #7fab61;margin:12px 0;padding:6px 12px">${esc(comments)}</blockquote>` : ''}<p>Read it through, then approve it or send it back with notes on the questions that need work. Yours is the final approval.</p>${button(appUrl(`/app/approvals/${handover.id}`), 'Review the proposal')}`),
          text: `${who} approved "${handover.name}" at the first level. Your approval is the last step: ${appUrl(`/app/approvals/${handover.id}`)}`,
        },
      }).catch(() => {});
      // The owner asked for two sign-offs, so "halfway there" is news worth having.
      notify({
        user: handover.owner, companyId: handover.companyId, type: 'approval_decided',
        title: `${who} approved ${handover.name} — now with ${nextName}`,
        body: 'First of two sign-offs done.',
        link: `/app/projects/${handover.id}`,
        email: {
          subject: `${who} approved "${handover.name}" — now with ${nextName}`,
          html: layout('First sign-off done', `<p>${esc(who)} approved <strong>${esc(handover.name)}</strong>.</p>${comments ? `<blockquote style="border-left:3px solid #7fab61;margin:12px 0;padding:6px 12px">${esc(comments)}</blockquote>` : ''}<p>It has gone to ${esc(nextName)} for the second and final approval. Nothing to do until that comes back.</p>${button(appUrl(`/app/projects/${handover.id}`), 'Open the project')}`),
          text: `${who} approved "${handover.name}". It is now with ${nextName} for the second approval. ${appUrl(`/app/projects/${handover.id}`)}`,
        },
      }).catch(() => {});
      return res.json({ msg: `Approved and sent to ${nextName}`, handedTo: { id: nextUp.approver.id, name: nextName } });
    }

    // Update project status based on approval response
    const updatedProject = await prisma.project.update({
      where: { id: req.params.id },
      data: { status: approvalStatus },
      include: { owner: { select: { id: true, companyId: true, email: true, name: true, username: true } } },
    });
    notify({
      user: updatedProject.owner,
      companyId: updatedProject.companyId,
      type: 'approval_decided',
      title: `${who} ${approvalStatus === 'approved' ? 'approved' : 'requested changes on'} ${updatedProject.name}`,
      body: approvalStatus === 'approved' ? 'Merge the answers and download it.' : (comments ? String(comments).slice(0, 200) : 'Sent back for changes.'),
      link: `/app/projects/${updatedProject.id}${approvalStatus === 'approved' ? '?tab=narrative' : ''}`,
      email: {
      subject: `${who} ${approvalStatus === 'approved' ? 'approved' : 'requested changes on'} "${updatedProject.name}"`,
      html: layout(approvalStatus === 'approved' ? 'Approved' : 'Changes requested', approvalStatus === 'approved'
        ? `<p>${who} approved <strong>${updatedProject.name}</strong>.</p><p>Next step: open the project, merge the answers into one narrative, make any final edits, and download it for submission.</p>${button(appUrl(`/app/projects/${updatedProject.id}?tab=narrative`), 'Merge and finalize')}`
        : `<p>${who} sent <strong>${updatedProject.name}</strong> back.</p>${comments ? `<blockquote style="border-left:3px solid #7fab61;margin:12px 0;padding:6px 12px">${String(comments).replace(/</g, '&lt;')}</blockquote>` : ''}${button(appUrl(`/app/projects/${updatedProject.id}`), 'Open the project')}`),
      text: `${who} ${approvalStatus} "${updatedProject.name}". ${comments || ''} ${appUrl(`/app/projects/${updatedProject.id}`)}`,
      },
    }).catch(() => {});

    res.json({ msg: `Project ${approvalStatus} successfully` });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET api/projects/pending-approval-count
// @desc    Get count of pending approval requests for the current approver
// @access  Private (approver only)
router.put('/questions/:id/assign', auth, async (req, res) => {
  const { assignedToId, status, answer, text } = req.body; // Add text

  try {
    let question = await prisma.question.findUnique({ where: { id: req.params.id }, include: { project: true } });

    // Workspace first: being an admin somewhere else must not grant access here.
    if (!question || !question.project || question.project.companyId !== req.user.companyId) {
      return res.status(404).json({ msg: 'Question not found' });
    }

    // Then who inside the workspace: the project owner, an admin, or the assignee.
    const project = question.project;
    const isAuthorizedToAssign = (project.ownerId === req.user.id || req.user.role === 'admin');
    const isAssignedUser = (question.assignedToId === req.user.id);

    if (!isAuthorizedToAssign && !isAssignedUser) {
      return res.status(401).json({ msg: 'User not authorized to update this question' });
    }

    // Log assignment change if assignedToId is different and user is authorized to assign
    if (assignedToId && assignedToId !== question.assignedToId && isAuthorizedToAssign) {
      await prisma.questionAssignmentLog.create({
        data: {
          questionId: question.id,
          assignedById: req.user.id, // User who performed the re-assignment
          assignedToId: assignedToId,
        },
      });
    }

    question = await prisma.question.update({
      where: { id: req.params.id },
      data: {
        assignedToId: assignedToId || question.assignedToId,
        status: status || question.status,
        answer: answer || question.answer, // Update answer
        text: text || question.text, // Update text
      },
    });
    res.json(question);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   POST api/projects/:id/questions
// @desc    Create a new question for an existing project
// @access  Private (project owner or admin only)
router.post('/questions/:projectId/questions', auth, async (req, res) => {
  const { text, assignedToId, status } = req.body;

  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.projectId } });

    if (!project) {
      return res.status(404).json({ msg: 'Project not found' });
    }

    // Authorization: Only project owner or admin can add questions
    if (project.ownerId !== req.user.id && req.user.role !== 'admin') {
      return res.status(401).json({ msg: 'User not authorized to add questions to this project' });
    }

    const newQuestion = await prisma.question.create({
      data: {
        projectId: req.params.projectId,
        text,
        assignedToId: assignedToId || null,
        status: status || 'pending',
      },
    });
    res.json(newQuestion);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   GET /api/projects/:projectId/questions/assigned-to-me
// @desc    Get questions assigned to the logged-in user for a specific project
// @access  Private
router.get('/:projectId/questions/assigned-to-me', auth, async (req, res) => {
  try {
    const { projectId } = req.params;
    const userId = req.user.id;

    // Verify project exists and user has access (optional, but good practice)
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: { owner: true, company: true }
    });

    if (!project) {
      return res.status(404).json({ msg: 'Project not found' });
    }

    // Ensure user belongs to the same company as the project
    if (req.user.companyId !== project.companyId) {
      return res.status(401).json({ msg: 'Not authorized to view questions for this project' });
    }

    const assignedQuestions = await prisma.question.findMany({
      where: {
        projectId: projectId,
        assignedToId: userId,
      },
      include: {
        project: {
          select: {
            id: true,
            name: true,
            description: true,
            deadlineDate: true,
          },
        },
        assignedTo: {
          select: {
            id: true,
            username: true,
            name: true,
          },
        },
        assignmentLogs: {
          include: {
            assignedBy: { select: { id: true, username: true, name: true } },
            assignedTo: { select: { id: true, username: true, name: true } },
          },
          orderBy: { assignedAt: 'desc' },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
    res.json(assignedQuestions);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});



// @route   PUT api/projects/:id/archive
// @desc    Archive a project
// @access  Private (owner or admin)
router.put('/:id/archive', auth, async (req, res) => {
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id } });

    if (!project) {
      return res.status(404).json({ msg: 'Project not found' });
    }

    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || (project.ownerId !== req.user.id && user.role !== 'admin')) {
      return res.status(401).json({ msg: 'User not authorized to archive this project' });
    }

    const updatedProject = await prisma.project.update({
      where: { id: req.params.id },
      data: { isArchived: true },
    });

    res.json(updatedProject);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   DELETE api/projects/questions/:id
// @desc    Delete a question
// @access  Private (admin only)
router.delete('/questions/:id', auth, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user || user.role !== 'admin') {
      return res.status(401).json({ msg: 'User not authorized to delete questions' });
    }

    const question = await prisma.question.findUnique({ where: { id: req.params.id }, include: { project: { select: { companyId: true } } } });
    if (!question || !question.project || question.project.companyId !== req.user.companyId) {
      return res.status(404).json({ msg: 'Question not found' });
    }

    await prisma.question.delete({ where: { id: req.params.id } });
    res.json({ msg: 'Question removed' });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   PUT api/projects/questions/:questionId
// @desc    Update a question's answer and status
// @access  Private (Assigned user or Admin)
// Who may write an answer. The assignee, an admin and the project's owner are the everyday
// cases. The approver is here because sign-off is not a read-only job: an approver sent a
// proposal to review is expected to fix a sentence rather than bounce the whole thing back
// over it, and their review view edits the same answers. Their write ends with the decision,
// since the request stops being pending once they approve or ask for changes.
async function mayWriteAnswer(req, question) {
  if (req.user.id === question.assignedToId) return true;
  if (req.user.role === 'admin') return true;
  if (question.project.ownerId === req.user.id) return true;
  if (req.user.role === 'approver') {
    const pending = await prisma.approvalRequest.findFirst({
      where: { projectId: question.projectId, approverId: req.user.id, status: 'pending' },
      select: { id: true },
    });
    if (pending) return true;
  }
  return false;
}

router.put('/questions/:questionId', auth, async (req, res) => {
  const { questionId } = req.params;
  const { answer, status, fileId, baseUpdatedAt, aiAssisted, attested } = req.body;

  try {
    let question = await prisma.question.findUnique({
      where: { id: questionId },
      include: {
        project: { select: { companyId: true, ownerId: true, company: { select: { kind: true } } } },
        lockedBy: { select: { id: true, username: true, name: true } },
      },
    });

    // The workspace check comes first: without it an admin of ANY workspace could write into this
    // one. 404 rather than 403 so the endpoint does not confirm the id exists.
    if (!question || !question.project || question.project.companyId !== req.user.companyId) {
      return res.status(404).json({ msg: 'Question not found' });
    }

    // Then who inside the workspace may write.
    if (!(await mayWriteAnswer(req, question))) {
      return res.status(401).json({ msg: 'Not authorized to update this question' });
    }

    // A number question takes one figure. Checked here and not only in the browser, because a
    // budget line that reads "about 50k" is no good to the funder, and what gets stored has to
    // be plain digits for every later reader of it -- export, compliance, the next application.
    let answerIn = answer;
    if (question.type === 'number' && answer !== undefined) {
      const parsed = parseNumberAnswer(answer);
      if (!parsed.ok) return res.status(400).json({ msg: 'This question takes a number. Enter just the figure, like 50000 or 12.5.' });
      answerIn = parsed.empty ? null : parsed.text;
    }

    // Somebody else has the question open. Writing now would throw away whatever they are
    // part-way through typing, so the save is refused while their lock is live.
    const held = heldByOther(question, req.user.id);
    if (held) {
      return res.status(409).json({
        msg: `${lockPayload(held).name} is writing this answer right now. You will be able to edit it when they are done.`,
        lockedBy: lockPayload(held),
      });
    }

    // The writer loaded a version of this answer before they started typing. If what is stored
    // has moved on since, saving would silently overwrite the newer text, so the save is refused
    // and the client offers to show them what is there now.
    if (baseUpdatedAt && new Date(baseUpdatedAt).getTime() !== new Date(question.updatedAt).getTime()) {
      return res.status(409).json({
        msg: 'This answer changed while you were writing. Refresh to see the latest version before saving.',
        conflict: true,
        updatedAt: question.updatedAt,
      });
    }

    const wasSubmitted = question.status === 'submitted';

    // A submitted answer is settled work: it can be inside a merged document, or out for
    // approval with somebody reading it right now. Changing it has to be a deliberate act, so
    // it is reopened first and then edited, which also tells the team it moved. Editing in
    // place left no trace that a finished answer had changed under them.
    //
    // Two exceptions. A solo writer has no submit-and-reopen cycle, only Save, so the rule would
    // be nothing but an obstacle. And an approver with this proposal in front of them is already
    // making a deliberate correction, and reopening would un-submit the answer out from under
    // the approval they are in the middle of.
    const reopening = status !== undefined && status !== 'submitted';
    const changingAnswer = answer !== undefined && String(answerIn == null ? '' : answerIn) !== String(question.answer || '');
    const soloWriter = question.project.company && question.project.company.kind === 'writer';
    if (wasSubmitted && changingAnswer && !reopening && !soloWriter) {
      const onDuty = req.user.role === 'approver' && await prisma.approvalRequest.findFirst({
        where: { projectId: question.projectId, approverId: req.user.id, status: 'pending' },
        select: { id: true },
      });
      if (!onDuty) {
        return res.status(409).json({
          msg: 'This answer has been submitted. Reopen it before making changes.',
          reopen: true,
        });
      }
    }

    // An answer the assistant wrote cannot be saved until the person saving it says they have
    // read it and that every statement in it is true. The model invents plausible specifics --
    // numbers, dates, partner names -- and this application goes out over the organization's
    // signature, so somebody has to own the words before they are stored. Checked here and not
    // only in the browser, because the rule is the point, not the dialog.
    //
    // `aiAssisted` is what the editor reports about the text it is sending: true once a draft
    // has landed in the box. When it says false the flag clears, which is how an answer rewritten
    // by hand stops being an assisted one.
    const aiNow = answer !== undefined && aiAssisted !== undefined ? aiAssisted === true : question.aiDrafted;
    if (changingAnswer && aiNow && attested !== true) {
      return res.status(409).json({
        msg: 'Read the answer and confirm that every statement in it is true before saving it.',
        attest: true,
      });
    }

    const updatedData = {};
    if (answer !== undefined) {
      updatedData.answer = answerIn;
    }
    if (answer !== undefined && aiAssisted !== undefined) updatedData.aiDrafted = aiNow;
    // The attestation covers the words it was given for, so changing them retires it.
    if (changingAnswer) {
      updatedData.attestedAt = attested === true ? new Date() : null;
      updatedData.attestedById = attested === true ? req.user.id : null;
    }
    // Reopening is not a save. Taking the text sent alongside it would let an edit ride in on
    // the reopen, which is the silent change this rule exists to stop.
    if (wasSubmitted && reopening && !soloWriter) { delete updatedData.answer; delete updatedData.aiDrafted; delete updatedData.attestedAt; delete updatedData.attestedById; }
    if (status !== undefined) {
      updatedData.status = status;
    }
    if (fileId !== undefined) {
      // Upload-type question: point at a file in the workspace's cabinet; the answer becomes the file name.
      if (fileId) {
        const file = await prisma.file.findFirst({ where: { id: fileId, companyId: req.user.companyId }, select: { id: true, filename: true } });
        if (!file) return res.status(404).json({ msg: 'That file is not in your file cabinet.' });
        updatedData.fileId = file.id;
        updatedData.answer = `Uploaded: ${file.filename}`;
      } else {
        updatedData.fileId = null;
        if (answer === undefined) updatedData.answer = null;
      }
    }

    question = await prisma.question.update({
      where: { id: questionId },
      data: updatedData,
    });

    // Submitting is the writer saying they are finished, so the question goes back to the team.
    if (status === 'submitted') await releaseLock(prisma, questionId, req.user.id);

    // Sent back for changes: the writer needs to know, not just the owner.
    if (wasSubmitted && status && status !== 'submitted' && question.assignedToId && question.assignedToId !== req.user.id) {
      notifyReopened({ question, byUserId: req.user.id }).catch(() => {});
    }
    if (status === 'submitted') notifyIfComplete(question.projectId, req.user.id).catch(() => {});
    if (status && status !== 'submitted') prisma.project.findUnique({ where: { id: question.projectId }, select: { details: true, status: true } }).then(p => { if (p && (p.details || {}).readyNotifiedAt) { const d = { ...(p.details || {}) }; delete d.readyNotifiedAt; return prisma.project.update({ where: { id: question.projectId }, data: { details: d, status: p.status } }); } return null; }).catch(() => {});
    res.json(question);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// --- Who is in a question right now -------------------------------------------------------
//
// The editor claims a question when it opens and renews while it stays open. Everything about
// the lock is advisory and short-lived; see utils/qlock.cjs for why it expires.

// The same rule as saving an answer: the assignee, an admin, or the project's owner.
async function questionForLock(req) {
  const question = await prisma.question.findUnique({
    where: { id: req.params.id },
    include: {
      project: { select: { companyId: true, ownerId: true } },
      lockedBy: { select: { id: true, username: true, name: true } },
    },
  });
  if (!question || !question.project || question.project.companyId !== req.user.companyId) return { code: 404, msg: 'Question not found' };
  // Deliberately 403: the client treats a 401 as an expired session and signs the person out.
  if (!(await mayWriteAnswer(req, question))) return { code: 403, msg: 'Not authorized to update this question' };
  return { question };
}

// @route   POST api/projects/questions/:id/lock
// @desc    Claim or renew the lock on a question. 409 if someone else is in it.
router.post('/questions/:id/lock', auth, async (req, res) => {
  try {
    const { code, msg, question } = await questionForLock(req);
    if (code) return res.status(code).json({ msg });

    const held = heldByOther(question, req.user.id);
    if (held) return res.status(409).json({ msg: `${lockPayload(held).name} is writing this answer right now.`, lockedBy: lockPayload(held) });

    await claimLock(prisma, question.id, req.user.id);
    // The writer needs the updatedAt they are working from, so their first save can be checked
    // against it. Taking it from here rather than from a stale list avoids a false conflict.
    res.json({ ok: true, holdsLock: true, expiresInMs: QUESTION_LOCK_MS, updatedAt: question.updatedAt });
  } catch (err) {
    console.error('Question lock error:', err.message);
    res.status(500).json({ msg: 'Server Error' });
  }
});

// @route   DELETE api/projects/questions/:id/lock
// @desc    Give up the lock, on closing the editor or leaving the page.
router.delete('/questions/:id/lock', auth, async (req, res) => {
  try {
    const { code, msg, question } = await questionForLock(req);
    if (code) return res.status(code).json({ msg });
    await releaseLock(prisma, question.id, req.user.id);
    res.json({ ok: true });
  } catch (err) {
    console.error('Question unlock error:', err.message);
    res.status(500).json({ msg: 'Server Error' });
  }
});

// @route   POST api/projects/:id/compile
// @desc    Compile a project's questions and answers into a narrative
// @access  Private
router.post('/:id/compile', auth, async (req, res) => {
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id }, include: { questions: true, company: { select: { kind: true } } } });
    if (!project || project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Project not found' });
    // Merging is mechanical and the all-answers-in check below gates it, so waiting on the
    // owner only held up a finished proposal. Approval is still a separate step.
    const canMerge = project.ownerId === req.user.id || ['admin', 'editor', 'approver'].includes(req.user.role);
    if (!canMerge) return res.status(403).json({ msg: 'Viewers cannot merge a proposal.' });
    const writerMode = project.company.kind === 'writer';
    const pending = project.questions.filter(q => writerMode ? !(q.answer && q.answer.trim()) : q.status !== 'submitted');
    if (project.questions.length === 0) return res.status(400).json({ msg: 'Add at least one question before merging.' });
    if (pending.length) return res.status(400).json({ msg: `${pending.length} answer${pending.length === 1 ? ' is' : 's are'} not submitted yet. Merge unlocks once every answer is in.`, pending: pending.length });
    const narrative = await mergeNarrative(project.id, req.user.id);
    notifyNarrativeReady(project.id, req.user.id).catch(() => {});
    res.json(narrative);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   POST api/projects/:projectId/questions/manual
// @desc    Manually add a question and answer to a project
// @access  Private
router.post('/:projectId/questions/manual', auth, async (req, res) => {
  const { projectId } = req.params;
  const { questionText, answerText } = req.body;

  try {
    // Basic validation
    if (!questionText || !answerText) {
      return res.status(400).json({ msg: 'Question text and answer text are required.' });
    }

    // Verify project exists and user has access (optional, but good practice)
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, ownerId: true, companyId: true }
    });

    if (!project) {
      return res.status(404).json({ msg: 'Project not found.' });
    }

    // Ensure user is authorized to add questions to this project
    // For example, only project owner or admin
    if (project.ownerId !== req.user.id && req.user.role !== 'admin') {
      return res.status(401).json({ msg: 'User not authorized to add questions to this project.' });
    }

    const newQuestion = await prisma.question.create({
      data: {
        projectId: projectId,
        text: questionText,
        answer: answerText,
        status: 'completed', // Manually added Q&A can be marked as completed by default
        assignedToId: null, // Nobody owes work on an answer that is already written
      },
    });

    res.json(newQuestion);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   PUT api/projects/:id/rescind-approval
// @desc    Rescind a project's approval request (admin only)
// @access  Private (admin only)
router.put('/:id/rescind-approval', auth, async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ msg: 'Authorization denied. Only admins can rescind approval requests.' });
  }

  try {
    const { id } = req.params;

    const project = await prisma.project.findUnique({
      where: { id },
      include: { approvalRequests: { where: { status: { in: ['pending', 'waiting'] } } } },
    });

    if (!project) {
      return res.status(404).json({ msg: 'Project not found.' });
    }

    if (project.status !== 'pending_approval') {
      return res.status(400).json({ msg: 'Project is not in pending approval status.' });
    }

    // Update project status back to draft
    await prisma.project.update({
      where: { id },
      data: { status: 'draft' },
    });

    // Both the level whose turn it is and any level queued behind it: withdrawing the request
    // has to clear the whole chain, or the second approver inherits a request nobody wants.
    await prisma.approvalRequest.updateMany({
      where: { projectId: id, status: { in: ['pending', 'waiting'] } },
      data: { status: 'rescinded', respondedAt: new Date() },
    });

    res.json({ msg: 'Project approval request rescinded successfully.' });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});


// @route   PUT api/projects/:id/unarchive
router.put('/:id/unarchive', auth, async (req, res) => {
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!project || project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Project not found' });
    if (project.ownerId !== req.user.id && req.user.role !== 'admin') return res.status(401).json({ msg: 'Not authorized' });
    const updated = await prisma.project.update({ where: { id: req.params.id }, data: { isArchived: false } });
    res.json(updated);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   POST api/projects/manual-project
// @desc    Create a completed (past) project from typed Q&A pairs
router.post('/manual-project', auth, requireFeature(prisma, 'past_proposals'), async (req, res) => {
  const { projectTitle, projectDescription, qaPairs } = req.body;
  if (!projectTitle || !projectTitle.trim()) return res.status(400).json({ msg: 'Project title is required.' });
  try {
    if (!req.user.companyId) return res.status(400).json({ msg: 'You are not attached to a workspace.' });
    const pairs = Array.isArray(qaPairs) ? qaPairs.filter(q => q && q.question && q.question.trim()) : [];
    const project = await prisma.project.create({
      data: {
        name: projectTitle.trim(),
        description: projectDescription || null,
        ownerId: req.user.id,
        companyId: req.user.companyId,
        isCompleted: true,
        status: 'completed',
        questions: {
          create: pairs.map(q => ({
            text: q.question.trim(),
            section: q.section ? String(q.section).trim().slice(0, 200) || null : null,
            answer: q.answer || null,
            status: 'completed',
            assignedToId: null, // A past proposal is a record, not an assignment
          })),
        },
      },
      include: { owner: { select: { username: true, name: true } }, company: { select: { name: true } }, questions: true },
    });
    res.json({ msg: 'Project created', project });
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   POST api/projects/:projectId/questions
// @desc    Add a question to an existing project (owner or admin)
router.post('/:projectId/questions', auth, async (req, res) => {
  const { text, assignedToId, maxLimit, limitUnit, section, type } = req.body;
  if (!text || !text.trim()) return res.status(400).json({ msg: 'Question text is required.' });
  const qType = questionType(type);
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.projectId }, include: { _count: { select: { questions: true } }, company: { select: { plan: true, kind: true, trialEndsAt: true, compedUntil: true, pilotEndsAt: true, pilotPlan: true, pilotRevertsTo: true, isStaff: true, addons: true } } } });
    if (!project || project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Project not found' });
    if (project.ownerId !== req.user.id && req.user.role !== 'admin') return res.status(401).json({ msg: 'Not authorized to add questions' });
    const qPlan = planFor(project.company);
    if (qPlan.limits.questionsPerProject !== null && project._count.questions >= qPlan.limits.questionsPerProject) return res.status(402).json({ msg: `The Free plan allows ${qPlan.limits.questionsPerProject} questions per project. Upgrade for unlimited questions.`, feature: 'unlimited_projects', upgrade: true });
    const question = await prisma.question.create({
      data: {
        projectId: project.id,
        text: text.trim(),
        section: section ? String(section).trim().slice(0, 200) || null : null,
        type: qType,
        numberUnit: qType === 'number' ? numberUnit(req.body.numberUnit) : null,
        assignedToId: assignedToId || null,
        maxLimit: qType === 'text' && maxLimit ? parseInt(maxLimit, 10) : null,
        limitUnit: qType === 'text' ? (limitUnit || null) : null,
        status: 'pending',
      },
      include: { assignedTo: { select: { id: true, username: true, name: true } } },
    });
    if (assignedToId) {
      await prisma.questionAssignmentLog.create({ data: { questionId: question.id, assignedById: req.user.id, assignedToId } });
      notifyAssigned({ projectId: project.id, assignedToId, byUserId: req.user.id, questionIds: [question.id] });
    }
    res.json(question);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   PUT api/projects/questions/:id/details
// @desc    Edit a question's text, limits, or assignee (owner or admin)
router.put('/questions/:id/details', auth, async (req, res) => {
  const { text, assignedToId, maxLimit, limitUnit, section, type } = req.body;
  try {
    const question = await prisma.question.findUnique({ where: { id: req.params.id }, include: { project: true, lockedBy: { select: { id: true, username: true, name: true } } } });
    if (!question || question.project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Question not found' });
    if (question.project.ownerId !== req.user.id && req.user.role !== 'admin') return res.status(401).json({ msg: 'Not authorized' });
    // Rewording a question under someone who is mid-answer leaves them answering something
    // that no longer exists on the page. Reassigning or relabelling it does not, so only a
    // change to the text itself waits for the lock.
    if (text !== undefined && text !== question.text) {
      const held = heldByOther(question, req.user.id);
      if (held) return res.status(409).json({ msg: `${lockPayload(held).name} is writing an answer to this question. Its wording cannot change until they are done.`, lockedBy: lockPayload(held) });
    }
    const data = {};
    let newAssignee = null;
    if (text !== undefined) data.text = text;
    if (section !== undefined) data.section = section ? String(section).trim().slice(0, 200) || null : null;
    if (type !== undefined) data.type = questionType(type);
    if (maxLimit !== undefined) data.maxLimit = maxLimit === null || maxLimit === '' ? null : parseInt(maxLimit, 10);
    if (limitUnit !== undefined) data.limitUnit = limitUnit || null;
    // Changing a question's type cannot leave the settings of the type it used to be behind it:
    // a question turned into a number question with a 500-word limit still on it would be
    // measured against a limit nothing can breach.
    const nowType = data.type || question.type;
    if (nowType === 'number') {
      data.numberUnit = numberUnit(req.body.numberUnit !== undefined ? req.body.numberUnit : question.numberUnit);
      data.maxLimit = null;
      data.limitUnit = null;
    } else if (data.type) {
      data.numberUnit = null;
    }
    if (assignedToId !== undefined) {
      data.assignedToId = assignedToId || null;
      if (assignedToId && assignedToId !== question.assignedToId) {
        await prisma.questionAssignmentLog.create({ data: { questionId: question.id, assignedById: req.user.id, assignedToId } });
        if (question.status === 'submitted') data.status = 'pending';
        newAssignee = assignedToId;
      }
    }
    const updated = await prisma.question.update({ where: { id: question.id }, data, include: { assignedTo: { select: { id: true, username: true, name: true } } } });
    if (newAssignee) notifyAssigned({ projectId: question.projectId, assignedToId: newAssignee, byUserId: req.user.id, questionIds: [question.id] });
    res.json(updated);
  } catch (err) {
    console.error(err.message);
    res.status(500).send('Server Error');
  }
});

// @route   PUT api/projects/:id/assign-section
// @desc    Assign every question in one section to a person (owner or admin). One call, one email.
router.put('/:id/assign-section', auth, async (req, res) => {
  const { section, assignedToId } = req.body;
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id }, select: { id: true, companyId: true, ownerId: true } });
    if (!project || project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Project not found' });
    if (project.ownerId !== req.user.id && req.user.role !== 'admin') return res.status(401).json({ msg: 'Not authorized' });
    if (assignedToId) {
      const target = await prisma.user.findUnique({ where: { id: assignedToId }, select: { companyId: true } });
      if (!target || target.companyId !== req.user.companyId) return res.status(400).json({ msg: 'That person is not in this workspace.' });
    }
    const where = { projectId: project.id, section: section ? String(section) : null };
    const questions = await prisma.question.findMany({ where, select: { id: true, assignedToId: true } });
    if (!questions.length) return res.json({ assigned: 0 });
    const changed = questions.filter(q => q.assignedToId !== (assignedToId || null));
    await prisma.question.updateMany({ where: { id: { in: changed.map(q => q.id) } }, data: { assignedToId: assignedToId || null } });
    if (assignedToId && changed.length) {
      await prisma.questionAssignmentLog.createMany({ data: changed.map(q => ({ questionId: q.id, assignedById: req.user.id, assignedToId })) });
      notifyAssigned({ projectId: project.id, assignedToId, byUserId: req.user.id, questionIds: changed.map(q => q.id) });
    }
    res.json({ assigned: changed.length });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ msg: 'Server error' });
  }
});

// ---------- What the grant says so far ----------
// A short read on the answers already written for a grant, so someone opening it can see the
// direction the others have taken before adding to it. Cached on the project: generating it
// costs an AI call, so it is only rebuilt when asked and only when the answers have actually
// changed since last time.

const SUMMARY_MIN_ANSWERS = 2;     // one answer is not a direction
const SUMMARY_ANSWER_CHARS = 2500; // per answer, into the prompt
const SUMMARY_TOTAL_CHARS = 30000;
const SUMMARY_COOLDOWN_MS = 60 * 1000;

// Identifies the exact set of answers a summary was built from, so a refresh over unchanged
// work returns what is already there instead of spending a call to say the same thing.
function answersFingerprint(questions) {
  const joined = questions.map(q => `${q.id}:${(q.answer || '').length}:${new Date(q.updatedAt).getTime()}`).join('|');
  let h = 5381;
  for (let i = 0; i < joined.length; i += 1) h = ((h * 33) ^ joined.charCodeAt(i)) >>> 0;
  return `${questions.length}-${h.toString(36)}`;
}

async function summaryInputs(projectId, companyId) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, name: true, companyId: true, description: true, details: true },
  });
  if (!project || project.companyId !== companyId) return null;
  const questions = await prisma.question.findMany({
    where: { projectId, answer: { not: null } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, text: true, answer: true, section: true, updatedAt: true, assignedTo: { select: { name: true, username: true } } },
  });
  const written = questions.filter(q => (q.answer || '').trim());
  return { project, written };
}

// @route   GET api/projects/:id/answer-summary
router.get('/:id/answer-summary', auth, async (req, res) => {
  try {
    const data = await summaryInputs(req.params.id, req.user.companyId);
    if (!data) return res.status(404).json({ msg: 'Project not found' });
    const cached = (data.project.details || {}).answerSummary || null;
    const fingerprint = answersFingerprint(data.written);
    // When nobody has written yet there is nothing to summarise, so the panel points at the
    // angle and the kickoff notes instead — but only if there is actually something there.
    const kickoffNotes = await prisma.kickoffNote.count({ where: { projectId: data.project.id } }).catch(() => 0);
    res.json({
      text: cached ? cached.text : null,
      generatedAt: cached ? cached.generatedAt : null,
      by: cached ? cached.by : null,
      answerCount: data.written.length,
      hasAngle: Boolean(String((data.project.details || {}).themeAngle || '').trim()),
      kickoffNotes,
      enoughToSummarize: data.written.length >= SUMMARY_MIN_ANSWERS,
      // True when answers have moved on since this summary was written.
      stale: Boolean(cached && cached.fingerprint !== fingerprint),
    });
  } catch (err) {
    console.error('Answer summary load error:', err.message);
    res.status(500).json({ msg: 'Server Error' });
  }
});

// @route   POST api/projects/:id/answer-summary — rebuild it (costs an AI call)
router.post('/:id/answer-summary', auth, async (req, res) => {
  try {
    const data = await summaryInputs(req.params.id, req.user.companyId);
    if (!data) return res.status(404).json({ msg: 'Project not found' });
    const { project, written } = data;
    if (written.length < SUMMARY_MIN_ANSWERS) {
      return res.status(400).json({ msg: `There is not enough written yet. ${written.length === 1 ? 'One answer' : 'Nothing'} so far, and a summary needs at least ${SUMMARY_MIN_ANSWERS}.` });
    }

    const cached = (project.details || {}).answerSummary || null;
    const fingerprint = answersFingerprint(written);
    // Nothing has changed, so there is nothing new to say and no reason to pay for it.
    if (cached && cached.fingerprint === fingerprint) {
      return res.json({ text: cached.text, generatedAt: cached.generatedAt, by: cached.by, answerCount: written.length, stale: false, unchanged: true, msg: 'Nothing has been written since this was last put together.' });
    }
    if (cached && Date.now() - new Date(cached.generatedAt).getTime() < SUMMARY_COOLDOWN_MS) {
      return res.status(429).json({ msg: 'That was just rebuilt. Give it a minute.' });
    }

    const { checkAi, recordAi } = require('./ai.cjs');
    // Billed against the Ask Merge allowance: it is the same kind of call, and giving it its
    // own budget would mean inventing a number for every plan.
    const gate = await checkAi(req, 'chat', { projectId: project.id });
    if (!gate.ok) return res.status(gate.status).json(gate.body);
    if (!process.env.GEMINI_API_KEY) return res.status(500).json({ msg: 'AI is not configured on the server.' });

    let budget = SUMMARY_TOTAL_CHARS;
    const body = [];
    for (const q of written) {
      if (budget <= 0) break;
      const text = q.answer.trim().slice(0, Math.min(SUMMARY_ANSWER_CHARS, budget));
      budget -= text.length;
      const who = q.assignedTo ? (q.assignedTo.name || q.assignedTo.username) : null;
      body.push(`Q: ${q.text}${who ? ` (written by ${who})` : ''}\nA: ${text}`);
    }

    const angle = String((project.details || {}).themeAngle || '').trim().slice(0, 2000);
    const prompt = `Below are the answers written so far for a grant application called "${project.name}".${project.description ? ` The grant is for: ${project.description}.` : ''}${angle ? `\n\nThe team agreed this application should argue: ${angle}` : ''}

Write 3 to 4 sentences for a teammate who is about to write their own answer, telling them what this application is saying so far and the line the others have taken. Say what is being emphasised, which facts and examples keep coming up, and the tone being used.

Rules:
- Address the reader as "you" only if it is natural; mostly just describe the application.
- Be specific. Name the actual arguments and figures used, not "the answers describe the organization's work".
- If the answers pull in different directions or contradict each other, say so plainly in one sentence. That is the most useful thing you can tell them.
- No preamble, no heading, no bullet points. Three or four sentences of plain prose and nothing else.

ANSWERS SO FAR (${written.length} of them):
${body.join('\n\n')}`;

    const { generateText } = require('../utils/gemini.cjs');
    const text = String(await generateText(prompt, { generationConfig: { maxOutputTokens: 500, temperature: 0.3 } }) || '').trim();
    if (!text) return res.status(502).json({ msg: 'The summary came back empty. Try again.' });

    const who = await prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true, username: true } });
    const entry = {
      text: text.slice(0, 2000),
      generatedAt: new Date().toISOString(),
      by: (who && (who.name || who.username)) || 'Someone',
      fingerprint,
    };
    await prisma.project.update({
      where: { id: project.id },
      data: { details: { ...(project.details || {}), answerSummary: entry } },
    });
    await recordAi(req.user.companyId, req.user.id, 'chat', project.id);

    res.json({ ...entry, answerCount: written.length, stale: false });
  } catch (err) {
    console.error('Answer summary error:', err.message);
    res.status(500).json({ msg: 'Could not put that summary together.' });
  }
});

// ---------- Kickoff ----------
// A grant's kickoff: when the team is talking it through, and what each person thinks it
// should argue. The notes go into every drafted answer for the project, which is the point of
// collecting them — one line of argument rather than a set of unrelated replies.

const KICKOFF_NOTE_MAX = 6000;

async function kickoffProject(req) {
  const project = await prisma.project.findUnique({
    where: { id: req.params.id },
    select: { id: true, companyId: true, ownerId: true, details: true },
  });
  if (!project || project.companyId !== req.user.companyId) return null;
  return project;
}

// @route   GET api/projects/:id/kickoff
router.get('/:id/kickoff', auth, async (req, res) => {
  try {
    const project = await kickoffProject(req);
    if (!project) return res.status(404).json({ msg: 'Project not found' });
    const notes = await prisma.kickoffNote.findMany({
      where: { projectId: project.id },
      orderBy: { createdAt: 'asc' },
      select: { id: true, body: true, createdAt: true, updatedAt: true, author: { select: { id: true, name: true, username: true, avatarKey: true } } },
    });
    const d = project.details || {};
    res.json({
      kickoffAt: d.kickoffAt || null,
      grantUrl: d.grantUrl || null,
      funderName: d.funderName || null,
      themeAngle: d.themeAngle || '',
      checklist: d.kickoffChecklist && typeof d.kickoffChecklist === 'object' ? d.kickoffChecklist : {},
      items: KICKOFF_CHECKLIST,
      notes,
    });
  } catch (err) {
    console.error('Kickoff load error:', err.message);
    res.status(500).json({ msg: 'Server Error' });
  }
});

// @route   POST api/projects/:id/kickoff/notes — anyone working on the grant adds their own
router.post('/:id/kickoff/notes', auth, async (req, res) => {
  try {
    const project = await kickoffProject(req);
    if (!project) return res.status(404).json({ msg: 'Project not found' });
    const body = String(req.body.body || '').trim().slice(0, KICKOFF_NOTE_MAX);
    if (!body) return res.status(400).json({ msg: 'Write something first.' });
    const note = await prisma.kickoffNote.create({
      data: { projectId: project.id, authorId: req.user.id, body },
      select: { id: true, body: true, createdAt: true, updatedAt: true, author: { select: { id: true, name: true, username: true, avatarKey: true } } },
    });
    res.json(note);
  } catch (err) {
    console.error('Kickoff note error:', err.message);
    res.status(500).json({ msg: 'Could not save that note.' });
  }
});

// @route   PUT api/projects/:id/kickoff/notes/:noteId — your own note, or an admin's tidy-up
router.put('/:id/kickoff/notes/:noteId', auth, async (req, res) => {
  try {
    const project = await kickoffProject(req);
    if (!project) return res.status(404).json({ msg: 'Project not found' });
    const existing = await prisma.kickoffNote.findFirst({ where: { id: req.params.noteId, projectId: project.id } });
    if (!existing) return res.status(404).json({ msg: 'Note not found' });
    if (existing.authorId !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ msg: 'You can only edit your own notes.' });
    const body = String(req.body.body || '').trim().slice(0, KICKOFF_NOTE_MAX);
    if (!body) return res.status(400).json({ msg: 'Write something first.' });
    const note = await prisma.kickoffNote.update({
      where: { id: existing.id },
      data: { body },
      select: { id: true, body: true, createdAt: true, updatedAt: true, author: { select: { id: true, name: true, username: true, avatarKey: true } } },
    });
    res.json(note);
  } catch (err) {
    res.status(500).json({ msg: 'Could not save that note.' });
  }
});

// @route   DELETE api/projects/:id/kickoff/notes/:noteId
router.delete('/:id/kickoff/notes/:noteId', auth, async (req, res) => {
  try {
    const project = await kickoffProject(req);
    if (!project) return res.status(404).json({ msg: 'Project not found' });
    const existing = await prisma.kickoffNote.findFirst({ where: { id: req.params.noteId, projectId: project.id } });
    if (!existing) return res.status(404).json({ msg: 'Note not found' });
    if (existing.authorId !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ msg: 'You can only remove your own notes.' });
    await prisma.kickoffNote.delete({ where: { id: existing.id } });
    res.json({ msg: 'Note removed.' });
  } catch (err) {
    res.status(500).json({ msg: 'Server Error' });
  }
});

// The things to settle before anyone is asked to write several hundred words. Fixed keys, so
// the list means the same thing on every grant and can be read at a glance.
const KICKOFF_CHECKLIST = ['theme', 'requirements', 'website', 'deadline', 'submission', 'whoWrites'];

// @route   PUT api/projects/:id/kickoff
// @desc    The kickoff call time, the funder's details, and the pre-writing checklist.
//          Each field is only touched when it is sent, so two people editing different parts
//          of the kickoff do not undo each other.
router.put('/:id/kickoff', auth, async (req, res) => {
  try {
    const project = await kickoffProject(req);
    if (!project) return res.status(404).json({ msg: 'Project not found' });
    const details = { ...(project.details || {}) };

    if ('kickoffAt' in req.body) {
      if (req.body.kickoffAt) {
        const when = new Date(req.body.kickoffAt);
        if (Number.isNaN(when.getTime())) return res.status(400).json({ msg: 'That is not a valid date and time.' });
        details.kickoffAt = when.toISOString();
      } else delete details.kickoffAt;
    }

    if ('grantUrl' in req.body) {
      let url = String(req.body.grantUrl || '').trim().slice(0, 500);
      if (url) {
        if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
        // new URL() alone is far too forgiving: it accepts "https://ht!tp://" and the result
        // would be handed to the model as the funder's page. The host has to look like a host.
        let parsed;
        try { parsed = new URL(url); } catch (e) { parsed = null; }
        const hostLooksReal = parsed
          && /^https?:$/.test(parsed.protocol)
          && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(parsed.hostname);
        if (!hostLooksReal) return res.status(400).json({ msg: 'That does not look like a web address.' });
        details.grantUrl = parsed.toString();
      } else delete details.grantUrl;
    }

    if ('funderName' in req.body) {
      const name = String(req.body.funderName || '').trim().slice(0, 200);
      if (name) details.funderName = name; else delete details.funderName;
    }

    if ('checklist' in req.body) {
      const sent = req.body.checklist && typeof req.body.checklist === 'object' ? req.body.checklist : {};
      const who = await prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true, username: true } });
      const existing = details.kickoffChecklist && typeof details.kickoffChecklist === 'object' ? details.kickoffChecklist : {};
      const next = {};
      KICKOFF_CHECKLIST.forEach(key => {
        if (!sent[key]) return;
        // Keep who ticked it and when, rather than restamping an item that was already done.
        next[key] = existing[key] || { at: new Date().toISOString(), by: (who && (who.name || who.username)) || 'Someone' };
      });
      details.kickoffChecklist = next;
    }

    await prisma.project.update({ where: { id: project.id }, data: { details } });
    res.json({
      kickoffAt: details.kickoffAt || null,
      grantUrl: details.grantUrl || null,
      funderName: details.funderName || null,
      checklist: details.kickoffChecklist || {},
    });
  } catch (err) {
    console.error('Kickoff save error:', err.message);
    res.status(500).json({ msg: 'Server Error' });
  }
});

// ---------- Grant notes ----------

// @route   PUT api/projects/:id/notes — rich-text notes for a project (owner, editors, admins)
router.put('/:id/notes', auth, requireFeature(prisma, 'notes'), async (req, res) => {
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id }, select: { id: true, companyId: true, ownerId: true } });
    if (!project || project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Project not found' });
    if (project.ownerId !== req.user.id && !['admin', 'editor', 'approver'].includes(req.user.role)) return res.status(403).json({ msg: 'Not authorized to edit notes.' });
    const notes = sanitizeHtml(req.body.notes || '');
    await prisma.project.update({ where: { id: project.id }, data: { notes } });
    res.json({ notes, savedAt: new Date() });
  } catch (err) { res.status(500).send('Server Error'); }
});

// ---------- External review (no account needed) ----------

// @route   POST api/projects/:id/review-link — create or refresh a review link and mark the project as sent
router.post('/:id/review-link', auth, requireFeature(prisma, 'external_review'), async (req, res) => {
  const reviewerName = req.body.reviewerName ? String(req.body.reviewerName).trim().slice(0, 120) : null;
  const reviewerEmail = req.body.reviewerEmail ? String(req.body.reviewerEmail).trim().toLowerCase().slice(0, 200) : null;
  const message = req.body.message ? String(req.body.message).trim().slice(0, 2000) : '';
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id }, include: { company: { select: { name: true } } } });
    if (!project || project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Project not found' });
    if (project.ownerId !== req.user.id && !['admin', 'editor'].includes(req.user.role)) return res.status(403).json({ msg: 'Not authorized.' });
    const token = crypto.randomBytes(20).toString('hex');
    const updated = await prisma.project.update({
      where: { id: project.id },
      data: { reviewToken: token, reviewStatus: 'pending', reviewerName, reviewerEmail, reviewComments: null, reviewSentAt: new Date(), reviewRespondedAt: null, status: ['draft', 'approved', 'rejected'].includes(project.status) ? 'pending_approval' : project.status, reviewComments2: { updateMany: { where: {}, data: { resolved: true } } } },
      select: { id: true, reviewToken: true, reviewStatus: true, reviewerName: true, reviewerEmail: true, reviewSentAt: true },
    });
    const link = appUrl(`/review/${token}`);
    let emailed = false;
    if (reviewerEmail) {
      const sender = await prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true, username: true } });
      emailed = await sendEmail({
        to: reviewerEmail,
        subject: `${sender.name || sender.username} asked you to review "${project.name}"`,
        html: layout(`Please review ${project.name}`, `<p>${sender.name || sender.username} from ${project.company.name} asked you to read this grant proposal and either approve it or send it back with notes. No account needed.</p>${message ? `<blockquote style="border-left:3px solid #7fab61;margin:12px 0;padding:6px 12px;color:#3b3b3d">${message.replace(/</g, '&lt;')}</blockquote>` : ''}${button(link, 'Open the proposal')}`),
        text: `${sender.name || sender.username} asked you to review "${project.name}": ${link}`,
      });
    }
    res.json({ ...updated, link, emailed });
  } catch (err) { console.error(err); res.status(500).send('Server Error'); }
});

// @route   DELETE api/projects/:id/review-link — withdraw the review request
router.delete('/:id/review-link', auth, async (req, res) => {
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!project || project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Project not found' });
    await prisma.project.update({ where: { id: project.id }, data: { reviewToken: null, reviewStatus: null, reviewComments: null, reviewRespondedAt: null, status: project.status === 'pending_approval' ? 'draft' : project.status } });
    res.json({ msg: 'Review request withdrawn.' });
  } catch (err) { res.status(500).send('Server Error'); }
});

// @route   POST api/projects/:id/review-comments
// @desc    Leave a note on a project, a question, or one quoted sentence inside an answer
// @access  Private (anyone in the workspace who can see the project)
router.post('/:id/review-comments', auth, async (req, res) => {
  const body = String(req.body.body || '').trim().slice(0, 4000);
  const quote = req.body.quote ? String(req.body.quote).trim().slice(0, 600) : null;
  if (!body) return res.status(400).json({ msg: 'Write the note first.' });
  try {
    const project = await prisma.project.findUnique({ where: { id: req.params.id }, select: { id: true, companyId: true, ownerId: true, name: true, removedAt: true } });
    if (!project || project.companyId !== req.user.companyId || project.removedAt) return res.status(404).json({ msg: 'Project not found' });
    let questionId = req.body.questionId || null;
    let question = null;
    if (questionId) {
      // A note has to belong to a question in this project, or it would show up on somebody
      // else's proposal.
      question = await prisma.question.findFirst({
        where: { id: questionId, projectId: project.id },
        select: { id: true, text: true, assignedTo: { select: { id: true, email: true, name: true, username: true, companyId: true, assignmentEmails: true } } },
      });
      if (!question) return res.status(400).json({ msg: 'That question is not part of this project.' });
    }
    const me = await prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true, username: true } });
    const note = await prisma.reviewComment.create({
      data: { projectId: project.id, questionId, body, quote, reviewerName: me.name || me.username, authorId: req.user.id },
    });

    // A note nobody is told about is a note nobody acts on. It goes to whoever has to do
    // something with it: the person the question is assigned to, or the project's owner when it
    // is nobody's in particular. Never back to the person who just wrote it.
    const recipient = (question && question.assignedTo)
      ? question.assignedTo
      : await prisma.user.findUnique({ where: { id: project.ownerId }, select: { id: true, email: true, name: true, username: true, companyId: true, assignmentEmails: true } });
    if (recipient && recipient.id !== req.user.id) {
      const who = me.name || me.username;
      const where = question ? `"${question.text}"` : project.name;
      const link = `/app/projects/${project.id}${question ? `?open=${question.id}` : ''}`;
      notify({
        user: recipient,
        companyId: project.companyId,
        type: 'review_note',
        title: `${who} left a note on ${question ? 'your answer' : project.name}`,
        body: body.slice(0, 200),
        link,
        list: 'assignments',
        email: {
          subject: `${who} left a note on ${question ? `your answer in "${project.name}"` : `"${project.name}"`}`,
          html: layout('A note on your answer',
            `<p>${esc(who)} left a note on ${question ? `${esc(where)} in <strong>${esc(project.name)}</strong>` : `<strong>${esc(project.name)}</strong>`}.</p>`
            + (quote ? `<p style="color:#6b6b6e;font-style:italic;border-left:3px solid #d9d9dd;margin:12px 0;padding:2px 12px">${esc(quote)}</p>` : '')
            + `<blockquote style="border-left:3px solid #7fab61;margin:12px 0;padding:6px 12px">${esc(body)}</blockquote>`
            + button(appUrl(link), 'Read it in Merge')),
          text: `${who} left a note on ${where}: ${body} ${appUrl(link)}`,
          because: 'you are on this grant',
        },
      }).catch(() => {});
    }

    res.json(note);
  } catch (err) { console.error(err); res.status(500).send('Server Error'); }
});

// @route   PUT api/projects/:id/review-comments/:cid — resolve a note, or rewrite your own
router.put('/:id/review-comments/:cid', auth, async (req, res) => {
  try {
    const c = await prisma.reviewComment.findUnique({ where: { id: req.params.cid }, include: { project: { select: { companyId: true } } } });
    if (!c || c.projectId !== req.params.id || c.project.companyId !== req.user.companyId) return res.status(404).json({ msg: 'Note not found' });

    // Rewriting the words is the author's alone. Anyone on the grant can still mark a note
    // resolved, because that is about the work, not about what was said.
    const data = {};
    if (Object.prototype.hasOwnProperty.call(req.body, 'body')) {
      if (c.authorId !== req.user.id) return res.status(403).json({ msg: 'Only the person who wrote a note can change it.' });
      const body = String(req.body.body || '').trim().slice(0, 4000);
      if (!body) return res.status(400).json({ msg: 'A note cannot be emptied. Say what you mean, or leave it as it was.' });
      data.body = body;
      data.editedAt = new Date();
    }
    if (Object.prototype.hasOwnProperty.call(req.body, 'resolved')) data.resolved = Boolean(req.body.resolved);
    if (!Object.keys(data).length) return res.status(400).json({ msg: 'Nothing to change.' });

    const updated = await prisma.reviewComment.update({ where: { id: c.id }, data });
    res.json(updated);
  } catch (err) { console.error(err); res.status(500).send('Server Error'); }
});

module.exports = router;
module.exports.answeredQuestions = answeredQuestions;
module.exports.similarity = similarity;


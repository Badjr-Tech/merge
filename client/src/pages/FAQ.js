import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import useSeo from '../lib/seo';

export const FAQS = [
  { q: 'What is Merge?', a: 'Merge is a shared workspace for writing grant proposals. You enter the questions a funder asks, write or assign the answers, keep each one inside its limit, get sign-off, and download the finished proposal as PDF or Word.' },
  { q: 'Is there a free plan?', a: 'Yes. Free includes one grant with the answer bank, send-for-review links, partners, past proposals, notes, and downloads. AI features start on paid plans. Every new workspace also gets a 14-day trial of a paid plan first.' },
  { q: "What's the difference between a grant writer workspace and an organization workspace?", a: 'A grant writer workspace is for one person: no assigning, no statuses, just write, send for review, and download. An organization workspace supports a team: assign questions to people, track progress, formal approvals, and shared libraries. You can switch types in Settings.' },
  { q: 'How does "Send for review" work?', a: 'From any project, click Send for review, enter the reviewer\'s name and email, and Merge emails them a link. They read the proposal with no account, leave notes on any section, and approve it or request changes. You get an email with their decision and their notes appear inside the project.' },
  { q: 'Do reviewers need a seat?', a: 'No. Reviewers use a link and never count against your plan. Seats are only for people who write inside the workspace.' },
  { q: 'What are the AI features in Merge?', a: 'Six. Ask Merge is a writing assistant that knows your organization and the grant you have open. Draft an answer writes a first draft of one question from your profile, your angle for that grant and your past answers, inside the funder\'s word limit. The AI reviewer reads your finished proposal against the funder\'s website and purpose statement and returns strengths, weaknesses and a prioritized fix list. Profile import reads your website and drafts your mission, programs, audience and impact. The grant summary gives a short read on the answers written so far and flags ones that contradict each other. Past proposal import pulls the questions and answers out of a finished PDF or Word application so you do not retype them.' },
  { q: 'Does Merge write the answer for me?', a: 'It writes a first draft when you ask it to, one question at a time. The draft follows your organization profile, the angle you set for that grant, and the word limit on that question, and it uses your past answers where they fit. It is a starting point to edit, not a submission. Merge will not draft an answer to a question that asks for a number, because a made-up figure in a funding application is the one mistake you cannot explain away.' },
  { q: 'Can Merge make things up about my organization?', a: 'It is built not to. Where a statistic belongs, the assistant writes a placeholder in brackets instead of inventing a number, and Merge lists every placeholder for you to fill in. On top of that, any answer the assistant helped write has to be confirmed as true by the person saving it, and Merge records who confirmed it and when. Change the wording and it asks again, because the confirmation belongs to the words that were confirmed.' },
  { q: 'Can I use Merge without the AI?', a: 'Yes. Every AI feature is something you choose to run: the assistant, the draft button, the reviewer. Nothing is written for you in the background. The Free plan has no assistant or reviewer at all, and the rest of Merge works exactly the same without them.' },
  { q: 'How many AI requests do I get?', a: 'It depends on the plan, and the allowances are well above normal use. Premium includes 2,000 Ask Merge messages and 150 drafted answers a month plus one AI review a day on each grant. Professional includes 4,000 messages and 300 drafts plus 5 reviews a day per workspace. Team plans pool an allowance per seat across the workspace, so the people doing the writing get the room. Extra AI reviews are $1.99. Settings shows what you have used.' },
  { q: 'Which AI does Merge use?', a: 'Google\'s Gemini API, under terms that do not use your content for training. Your proposals are never shared with another workspace, and no model is trained on your writing.' },
  { q: 'What does Ask Merge know about my organization?', a: 'It reads your organization profile from Settings (mission, philosophy, programs, audience, impact, tone), your partners directory, and the project you have open, including each question, its limit, and your current draft. Fill in the profile and its advice gets specific. It never invents statistics; it writes placeholders instead.' },
  { q: 'Is my data used to train AI?', a: 'No. AI requests go to Google\'s Gemini API under terms that do not use your content for training. Your proposals are never shared with other workspaces.' },
  { q: 'How do word and character limits work?', a: 'Set a limit on each question. Counts update while you type and the Compliance page shows every answer against its limit, flagging any that are over.' },
  { q: 'Can I reuse answers from past grants?', a: 'Yes. Every answer you save goes into the answer bank. When you open a similar question in a new grant, Merge shows past answers with a match score and a "Use this answer" button. You can also add proposals you wrote before Merge under Past proposals.' },
  { q: 'What file types can I upload to the file cabinet?', a: 'Any file up to 4 MB: PDFs, Word docs, spreadsheets, images. Tag each one with a category like past grant application or budget so you can find it later.' },
  { q: 'How do I invite teammates?', a: 'On an organization plan, go to Team, click Invite teammate, enter their email and role. They get a link that creates their account inside your workspace. Roles are admin, editor, approver, and viewer.' },
  { q: 'How do I cancel?', a: 'Settings, then Cancel plan, then confirm. Two clicks, no call. You keep access until the end of the period you paid for, then move to Free. Nothing is deleted, and you can come back any time.' },
  { q: 'What happens when my trial ends?', a: 'Your workspace moves to the Free plan automatically. Everything you wrote stays. We email you three days before and on the day it ends. Pick a paid plan any time from Settings.' },
  { q: 'Can I get a refund?', a: 'If something went wrong, email merge@badjrtech.com within 14 days of a charge and we will sort it out.' },
  { q: 'I forgot my password.', a: 'Use "Forgot password" on the sign-in page. The link goes to the email you signed up with. If you are not sure which email that was, your workspace admin can generate a reset link from the Team page, or contact us.' },
  { q: 'Ask Merge says it "could not answer."', a: 'Usually a temporary issue with the AI service. Wait a minute and try again. If it keeps happening, submit a ticket from Support and include what you asked.' },
  { q: 'I sent a review link and my reviewer never got the email.', a: 'Ask them to check spam. You can also copy the review link from the project page and send it yourself; it works the same way.' },
  { q: 'Can I export the finished proposal?', a: 'Yes. Merge the answers on the Document tab, then download as PDF or Word. On paid plans you can also edit the merged document as one piece, with version history.' },
  { q: 'Where do I report a bug or ask for help?', a: 'Signed in: use the Feedback tab on the right edge of any page, or the Support page for a full ticket you can track. Signed out: the Contact page. We reply by email within one business day.' },
];

export default function FAQ() {
  useSeo({ title: 'Help & FAQ', description: 'Answers to common questions about Merge: plans, reviews, AI, teams, exports, billing, and troubleshooting.', path: '/faq' });
  const [open, setOpen] = useState(null);
  const [q, setQ] = useState('');
  const list = FAQS.filter(f => !q || (f.q + ' ' + f.a).toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="legal" style={{ maxWidth: 780 }}>
      <h1>Help &amp; FAQ</h1>
      <p className="muted">Quick answers to the questions we get most. Can't find it? <Link to="/contact">Contact us</Link>.</p>
      <input className="input mb-3" placeholder="Search questions…" value={q} onChange={e => setQ(e.target.value)} />
      <div className="faq">
        {list.map((f, i) => (
          <div key={f.q} className={`faq-item ${open === i ? 'open' : ''}`}>
            <button type="button" className="faq-q" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>{f.q}<span>{open === i ? '−' : '+'}</span></button>
            {open === i && <div className="faq-a">{f.a}</div>}
          </div>
        ))}
        {list.length === 0 && <p className="muted">No matches. <Link to="/contact">Ask us directly</Link>.</p>}
      </div>
    </div>
  );
}

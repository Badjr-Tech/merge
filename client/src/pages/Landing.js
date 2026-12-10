import React, { useState } from 'react';
import { PenLine, ListChecks, CheckCheck, Sparkles, History, FolderOpen, MessagesSquare, Wand2, Globe, Gauge, FileUp, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Card } from '../components/ui';
import useSeo from '../lib/seo';


const F = {
  grants1: ['1 grant', 'Enough to try Merge on a real application.'],
  grants: ['Unlimited grants', 'As many applications as you write.'],
  bank: ['Answer bank', 'Reuse answers from past grants when a new one asks something similar.'],
  review: ['Send for review', 'Email a link. Your director or board member reads, leaves notes, approves or sends back. No account needed.'],
  partners: ['Partners directory', 'The organizations you work with, ready to drop into any proposal.'],
  past: ['Past proposals', 'A searchable library of finished applications, including ones from before Merge.'],
  files: ['File cabinet and calendar', 'Shared documents plus every deadline on one calendar.'],
  notes: ['Grant notes', 'A notes panel on each project for angle, contacts, and reminders.'],
  download: ['Download PDF or Word', 'Merge the answers into one document and export it.'],
  ask: ['Ask Merge', 'A writing assistant that knows your mission, programs, and impact.'],
  aireview: ['AI reviewer', 'Reads your proposal like a funder and returns strengths, weaknesses, and fixes.'],
  edit: ['Editable document', 'Polish the merged narrative as one piece, with version history.'],
  assign: ['Assign questions', 'Give each question to a teammate and watch progress fill in.'],
  approvals: ['Approvals', 'A formal sign-off queue with a paper trail.'],
  workspaces: ['Multiple workspaces', 'Separate clients or departments under one login.'],
  calendar: ['Deadlines on your calendar', 'Add a grant due date to Google Calendar, Outlook or Apple Calendar.'],
  branding: ['Custom branding', 'Your logo and colors on review pages and exports.'],
  support: ['Priority support', 'A person answers within one business day.'],
  people1: ['1 person', 'One writer. Reviewers never need a seat.'],
  people5: ['Up to 5 people', 'Everyone who writes gets a seat.'],
  people20: ['Up to 20 people', 'Everyone who writes gets a seat.'],
  peopleAll: ['Unlimited people', 'No seat cap.'],
  // Not "no AI": a workspace on this plan can still import its profile from its website and read
  // the summary of what a grant says so far. What it does not get is the assistant and the reviewer.
  noai: ['No Ask Merge or AI reviewer', 'The writing assistant and the AI reviewer start at the next plan up.'],
  aiPremium: ['Generous AI limits', '2,000 Ask Merge messages and 150 drafted answers a month, plus one AI review a day on each grant. Extra reviews are $1.99. Typical use is a fraction of that.'],
  aiPro: ['The highest AI limits', '4,000 Ask Merge messages and 300 drafted answers a month, plus 5 AI reviews a day for each workspace you run. Extra reviews are $1.99.'],
  aiSolo: ['AI built in', '2,000 Ask Merge messages and 20 drafted answers a month, plus 20 AI reviews a month. Extra reviews are $1.99.'],
  aiTeamPool: ['A shared AI pool', 'Your workspace gets 750 Ask Merge messages, 15 drafted answers, and 4 AI reviews per seat each month, shared across the team so the people doing the writing get the room. Extra reviews are $1.99.'],
  aiLargePool: ['A shared AI pool', '1,000 Ask Merge messages, 15 drafted answers, and 5 AI reviews per seat each month, shared across the team so the people doing the writing get the room. Extra reviews are $1.99.'],
  aiCompanyPool: ['The largest AI pool', '1,000 Ask Merge messages, 30 drafted answers, and 15 AI reviews per seat each month, shared across everyone so your heaviest writers are never the ones held up. Extra reviews are $1.99.'],
};
const Feat = ({ k, t, d }) => { const [name, text] = F[k]; return <li className="feat"><span className="feat-name">{t || name}</span><span className="feat-text">{d || text}</span></li>; };
const Plan = ({ name, price, per, blurb, feats, cta, to, featured, badge }) => (
  <Card className={`price-card ${featured ? 'featured' : ''}`}>
    {badge && <span className="badge badge-green popular">{badge}</span>}
    <h3>{name}</h3>
    <div className="price">{price}{per && <small>{per}</small>}</div>
    <p className="small muted">{blurb}</p>
    <ul>{feats.map(f => Array.isArray(f) ? <Feat key={f[1]} k={f[0]} t={f[1]} d={f[2]} /> : <Feat key={f} k={f} />)}</ul>
    {to ? <Link to={to} className={`btn ${featured ? 'btn-primary' : 'btn-secondary'} btn-block`}>{cta}</Link> : <a href="mailto:merge@badjrtech.com" className="btn btn-secondary btn-block">{cta}</a>}
  </Card>
);

export default function Landing() {
  const [track, setTrack] = useState('writer');
  useSeo({ path: '/' });
  // Someone arriving at /#ai or /#pricing from the nav of another page, or from a link, lands on
  // a page the browser looked for the anchor in before React had drawn it, so it never scrolls.
  // Doing it once after the first paint is what the hash was asking for.
  React.useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!id) return undefined;
    const t = setTimeout(() => {
      const el = document.getElementById(id);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => clearTimeout(t);
  }, []);
  return (
    <div>
      <section className="hero">
        <div>
          <h1>Merge your <span>workspace.</span></h1>
          <p className="hero-sub">Write grants and proposals faster. Get funding easier.</p>
          <p className="lead">Merge is the shared workspace where your team writes grant proposals. Split the application into questions, give each one to a teammate, keep every answer inside its limit, and merge it all into one polished document. AI that has read your mission, your programs and your past answers drafts with you, and reviews the proposal like a funder before you send it.</p>
          <div className="cta">
            <Link to="/signup" className="btn btn-primary btn-lg">Start your workspace</Link>
            <a href="#how" className="btn btn-secondary btn-lg">See how it works</a>
          </div>
          <p className="note">Free 14-day trial on every new workspace. No credit card needed.</p>
        </div>
        <div className="hero-art mock">
          <div className="mock-bar"><span /><span /><span /></div>
          <div className="row-between mb-2">
            <strong style={{ color: 'var(--navy)' }}>Youth Arts Expansion Grant</strong>
            <span className="badge badge-gold">Due in 6d</span>
          </div>
          <div className="progress mb-2"><div style={{ width: '62%' }} /></div>
          <div className="mock-row"><span className="avatar avatar-sm">DJ</span><span className="t">Describe your organization's mission</span><span className="badge badge-green">Submitted</span></div>
          <div className="mock-row"><span className="avatar avatar-sm">MR</span><span className="t">Outline the program budget</span><span className="badge badge-periwinkle">In progress</span></div>
          <div className="mock-row"><span className="avatar avatar-sm">AL</span><span className="t">Explain your evaluation plan</span><span className="badge badge-gray">Not started</span></div>
          <div className="mock-row"><span className="avatar avatar-sm">DJ</span><span className="t">Community partnerships</span><span className="badge badge-green">Submitted</span></div>
          <div className="row mt-2" style={{ justifyContent: 'flex-end' }}>
            <span className="btn btn-secondary btn-sm">Request approval</span>
            <span className="btn btn-primary btn-sm">Merge narrative</span>
          </div>
        </div>
      </section>

      <section className="section" id="who">
        <h2>Made for the people who actually write the grants</h2>
        <p className="sub">Whether it's one person on a deadline or a whole team passing sections back and forth.</p>
        <div className="grid-3 who-grid">
          <Card className="who-card"><img src="/img/solo.jpg" alt="A grant writer working alone at a laptop" loading="lazy" /><div className="who-body"><h3>Solo grant writers</h3><p className="small muted mb-0">Keep every question, limit, and past answer in one place instead of a folder of drafts. Ask Merge when you're stuck.</p></div></Card>
          <Card className="who-card"><img src="/img/team.jpg" alt="A nonprofit team gathered around a table reviewing a proposal" loading="lazy" /><div className="who-body"><h3>Nonprofit teams</h3><p className="small muted mb-0">Assign sections to program staff, watch progress fill in, and merge everything into one narrative before the deadline.</p></div></Card>
          <Card className="who-card"><img src="/img/planning.jpg" alt="Consultants mapping out a proposal on a whiteboard" loading="lazy" /><div className="who-body"><h3>Consultants and networks</h3><p className="small muted mb-0">Run several applications at once with a partners directory, an answer bank, and clean handoffs to the people who sign off.</p></div></Card>
        </div>
      </section>

      <section className="section" id="features">
        <h2>Everything a grant team needs in one place</h2>
        <p className="sub">Built for nonprofits, consultants, and small development teams who write proposals as a group.</p>
        <div className="grid-3">
          <Card className="feature"><div className="icon"><PenLine size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>Assign questions, not documents</h3><p>Each RFP question becomes a task with an owner, a status, and a limit. Nobody edits over anyone else.</p></Card>
          <Card className="feature"><div className="icon"><ListChecks size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>Compliance built in</h3><p>Word and character counts update as you type, so every answer fits before submission day.</p></Card>
          <Card className="feature"><div className="icon"><CheckCheck size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>Approvals with a paper trail</h3><p>Send the finished proposal to an approver. Rejections come back with comments and go straight to a correction queue.</p></Card>
          <Card className="feature"><div className="icon"><Sparkles size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>AI that drafts and reviews</h3><p>Ask Merge writes with you, drafts a first answer inside the word limit, and reviews the finished proposal like a funder. <a href="#ai">See what the AI does</a>.</p></Card>
          <Card className="feature"><div className="icon"><History size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>Reuse past proposals</h3><p>Upload a finished application and Merge pulls out every question and answer, searchable, so your best writing is one click away next time.</p></Card>
          <Card className="feature"><div className="icon"><FolderOpen size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>File cabinet and calendar</h3><p>Keep 501(c)(3) letters, budgets, and board lists next to the proposals that need them. Track deadlines on a shared calendar.</p></Card>
        </div>
      </section>

      <section className="section" id="ai">
        <h2>AI that knows your organization</h2>
        <p className="sub">Not a blank chat box. Merge reads your mission, programs, partners and the grant you have open, then writes with you. Every word is still yours before it is saved.</p>
        <div className="grid-3">
          <Card className="feature"><div className="icon"><MessagesSquare size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>Ask Merge</h3><p>A writing assistant on every page. It knows your mission, programs, audience, impact and partners, plus the question you are on and its limit. Ask what this funder wants to hear, or how to say it in 300 words.</p></Card>
          <Card className="feature"><div className="icon"><Wand2 size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>Draft an answer</h3><p>Stuck on a question? Merge writes a first draft from your organization profile, your angle for this grant and your past answers, inside the word limit the funder set. You edit it from there.</p></Card>
          <Card className="feature"><div className="icon"><Sparkles size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>AI reviewer</h3><p>Point Merge at the funder's website and purpose statement. It reads your proposal the way they will and hands back strengths, weaknesses and a prioritized list of fixes, saved to the grant's history.</p></Card>
          <Card className="feature"><div className="icon"><Globe size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>Your profile from your website</h3><p>Paste your website address when you set up. Merge reads your site and drafts your mission, programs, who you serve and your impact, so the assistant sounds like you from the first answer. Correct anything it got wrong.</p></Card>
          <Card className="feature"><div className="icon"><Gauge size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>What this grant says so far</h3><p>A short read on the answers already written, so anyone opening the grant sees the argument taking shape and catches two answers that contradict each other before a funder does.</p></Card>
          <Card className="feature"><div className="icon"><FileUp size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>Import a proposal you already wrote</h3><p>Upload a finished application as PDF or Word. Merge pulls out every question and the answer you gave, so years of past work land in your answer bank without retyping.</p></Card>
        </div>

        <h2 className="mt-4">AI you can put your name on</h2>
        <p className="sub">A grant application is signed by your organization, not by a model. Merge is built so nothing goes out that nobody checked.</p>
        <div className="grid-3">
          <Card className="feature"><div className="icon"><ShieldCheck size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>It never invents your numbers</h3><p>Merge writes a placeholder where a statistic belongs instead of inventing one, and lists them for you to fill in. Ask it for a budget figure and it says no: questions that want a number are yours to answer.</p></Card>
          <Card className="feature"><div className="icon"><CheckCheck size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>You confirm before it saves</h3><p>Any answer the assistant helped write has to be confirmed as true by the person saving it. Merge records who confirmed it and when, and asks again whenever the wording changes.</p></Card>
          <Card className="feature"><div className="icon"><ListChecks size={26} strokeWidth={1.5} aria-hidden="true" /></div><h3>Your work is not training data</h3><p>AI requests go to Google's Gemini API under terms that do not use your content for training. Your proposals are never shared with another workspace.</p></Card>
        </div>
      </section>

      <section className="section" id="how">
        <h2>How it works</h2>
        <p className="sub">From RFP to submitted narrative in four steps.</p>
        <div className="steps">
          <Card className="step"><div className="num">1</div><h4>Create a project</h4><p className="small muted mb-0">Add the grant, its deadline, and the questions the funder asks.</p></Card>
          <Card className="step"><div className="num">2</div><h4>Assign and write</h4><p className="small muted mb-0">Teammates see only their questions, with limits and status.</p></Card>
          <Card className="step"><div className="num">3</div><h4>Review and approve</h4><p className="small muted mb-0">Run the AI reviewer, then route the proposal to an approver.</p></Card>
          <Card className="step"><div className="num">4</div><h4>Merge and submit</h4><p className="small muted mb-0">Merge answers into one narrative and archive it for next time.</p></Card>
        </div>
      </section>

      <section className="photo-band">
        <div className="photo-band-inner">
          <img src="/img/review.jpg" alt="Two colleagues reviewing a printed proposal together" loading="lazy" />
          <div className="photo-band-copy">
            <span className="badge badge-green">Approvals</span>
            <h2>Sign-off without the email chain</h2>
            <p>Send the finished proposal to an approver inside Merge. They read it, approve it, or send it back with notes that land right on the project. Every decision is logged, so nobody wonders which version went out.</p>
            <Link to="/signup" className="btn btn-primary">Try it on your next proposal</Link>
          </div>
        </div>
      </section>

      <section className="section" id="pricing">
        <h2>Simple pricing</h2>
        <p className="sub">Every new workspace starts with a free 14-day trial of {track === 'writer' ? 'Premium' : 'Small Teams'}, then moves to Free unless you pick a plan. No credit card for the trial. Secure payments by Stripe. Premium, Professional, Large Teams, and Companies include referral rewards: $5 off for you, 10% off for them.</p>
        <div className="pricing-tabs" role="tablist">
          <button role="tab" className={track === 'writer' ? 'active' : ''} onClick={() => setTrack('writer')}>For grant writers</button>
          <button role="tab" className={track === 'team' ? 'active' : ''} onClick={() => setTrack('team')}>For organizations</button>
        </div>
        {track === 'writer' ? (
          <div className="grid-4 pricing-grid">
            <Plan name="Free" price="$0" blurb="Try Merge on one real grant." feats={['grants1', 'review', 'bank', 'past', 'download', 'noai']} cta="Get started" to="/signup" />
            <Plan name="Starter" price="$6.99" per="/mo" blurb="For a working grant writer." feats={['grants', 'bank', 'review', 'partners', 'files', 'noai']} cta="Start free trial" to="/signup" />
            <Plan name="Premium" price="$21.99" per="/mo" blurb="Write faster with AI on your side." feats={[['grants', 'Everything in Starter', 'Unlimited grants, answer bank, review links, partners, files.'], 'ask', 'aireview', 'aiPremium', 'edit']} cta="Start free trial" to="/signup" featured badge="Most popular" />
            <Plan name="Professional" price="$59.99" per="/mo" blurb="For consultants with many clients." feats={[['ask', 'Everything in Premium', 'Ask Merge, AI reviewer, editable document.'], 'aiPro', 'workspaces', 'calendar', 'support']} cta="Start free trial" to="/signup" />
          </div>
        ) : (
          <div className="grid-4 pricing-grid pricing-5">
            <Plan name="Free" price="$0" blurb="Try Merge on one real grant." feats={['grants1', 'people1', 'review', 'bank', 'download', 'noai']} cta="Get started" to="/signup" />
            <Plan name="Solo Writer" price="$14.99" per="/mo" blurb="One person writing grants for their organization." feats={['people1', 'grants', 'ask', 'aireview', 'aiSolo', 'review', 'partners']} cta="Start free trial" to="/signup" />
            <Plan name="Small Teams" price="$12.99" per="/person/mo" blurb="Up to 5 people writing together." feats={['people5', 'assign', 'approvals', 'bank', 'ask', 'aireview', 'aiTeamPool', 'edit']} cta="Start free trial" to="/signup" featured badge="Most popular" />
            <Plan name="Large Teams" price="$21.99" per="/person/mo" blurb="Up to 20 people." feats={['people20', ['assign', 'Everything in Small Teams', 'Assignments, approvals, AI, shared library.'], 'aiLargePool', 'workspaces']} cta="Start free trial" to="/signup" />
            <Plan name="Companies" price="$29.99" per="/person/mo" blurb="Unlimited people." feats={['peopleAll', ['assign', 'Everything in Large Teams', 'Multiple workspaces plus all team features.'], 'aiCompanyPool', 'calendar', 'branding', 'support']} cta="Start free trial" to="/signup" />
          </div>
        )}
      </section>



      <section className="cta-band">
        <h2>Ready to write your next proposal together?</h2>
        <p>Create a workspace, invite your team, and start your first project in minutes.</p>
        <Link to="/signup" className="btn btn-primary btn-lg">Start your workspace</Link>
      </section>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import api, { errorMessage } from '../api';
import { parseQuestions } from '../lib/parseQuestions';
import { useToast } from '../context/ToastContext';
import { usePlan } from '../context/PlanContext';
import { Button, Card, Field, Input, PageHeader, Select, Textarea } from '../components/ui';
import { NUMBER_UNITS, displayName } from '../lib/format';

const blankQ = () => ({ text: '', section: '', type: 'text', assignedToId: '', maxLimit: '', limitUnit: 'words', numberUnit: 'number' });

export default function NewProject() {
  const navigate = useNavigate();
  // Arriving from the RFPs tab, which has already said which kind of thing this is.
  const [params] = useSearchParams();
  const toast = useToast();
  const { plan } = usePlan();
  const writerMode = plan?.kind === 'writer';
  // Built but not launched: the picker only exists for a workspace the server would accept an
  // RFP from, which today means a staff workspace. Read straight off the feature list rather
  // than through has(), which answers true until the plan has loaded -- fine for hiding an
  // upgrade prompt for a second, wrong for a feature nobody is supposed to see yet.
  const canRfp = Boolean(plan && plan.features && plan.features.includes('rfp'));
  useEffect(() => { if (canRfp && params.get('kind') === 'rfp') setForm(f => (f.kind === 'rfp' ? f : { ...f, kind: 'rfp' })); }, [canRfp, params]);
  const [users, setUsers] = useState([]);
  const [form, setForm] = useState({ kind: 'grant', name: '', description: '', deadlineDate: '', themeAngle: '', possiblePartnership: '', kickoffAt: '', kickoffNote: '' });
  const [questions, setQuestions] = useState([blankQ()]);
  const [bulk, setBulk] = useState('');
  const [showBulk, setShowBulk] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => { api.get('/api/users').then(r => setUsers(r.data)).catch(() => {}); }, []);

  // An RFP goes to a selection committee rather than a program officer, which changes what the
  // finished document has to look like. Everything in between -- questions, assignment, limits,
  // approvals -- works the same either way, so this only moves labels and the export format.
  const isRfp = canRfp && form.kind === 'rfp';
  const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }));
  const setQ = (i, k, v) => setQuestions(qs => qs.map((q, idx) => idx === i ? { ...q, [k]: v } : q));

  const addFromBulk = () => {
    const parsed = parseQuestions(bulk);
    if (!parsed.length) return;
    setQuestions(qs => [...qs.filter(q => q.text.trim()), ...parsed.map(q => ({ ...blankQ(), text: q.text, section: q.section || '', type: q.type || 'text', numberUnit: q.numberUnit || 'number', maxLimit: q.maxLimit ? String(q.maxLimit) : '', limitUnit: q.limitUnit || 'words' }))]);
    setBulk('');
    setShowBulk(false);
    const sections = new Set(parsed.map(q => q.section).filter(Boolean));
    toast.success(`Added ${parsed.length} question${parsed.length === 1 ? '' : 's'}${sections.size ? ` in ${sections.size} section${sections.size === 1 ? '' : 's'}` : ''}.`);
  };

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!form.themeAngle.trim()) {
      setError(`Write your angle for this ${isRfp ? 'proposal' : 'grant'} before creating it. Every answer Merge drafts follows it.`);
      const el = document.getElementById('theme');
      if (el) { el.focus(); el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
      return;
    }
    const qs = questions.filter(q => q.text.trim());
    setSaving(true);
    try {
      const res = await api.post('/api/projects', {
        kind: canRfp ? form.kind : 'grant',
        name: form.name,
        description: form.description,
        deadlineDate: form.deadlineDate || null,
        details: {
          themeAngle: form.themeAngle,
          possiblePartnership: form.possiblePartnership,
          ...(form.kickoffAt ? { kickoffAt: new Date(form.kickoffAt).toISOString() } : {}),
        },
        questions: qs.map(q => ({ text: q.text, section: q.section || null, type: q.type || 'text', numberUnit: q.numberUnit || 'number', assignedToId: q.assignedToId || null, maxLimit: q.maxLimit || null, limitUnit: q.limitUnit })),
      });
      // The project exists either way, so a failed first note is reported but does not
      // undo the creation or keep the person on this page.
      if (form.kickoffNote.trim()) {
        try { await api.post(`/api/projects/${res.data.id}/kickoff/notes`, { body: form.kickoffNote }); }
        catch (e) { toast.error('The project was created, but your kickoff notes did not save. Add them on the Kickoff tab.'); }
      }
      toast.success('Project created.');
      navigate(`/app/projects/${res.data.id}`);
    } catch (err) {
      setError(errorMessage(err, 'Could not create the project.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="content-full">
      <PageHeader title="New project" subtitle={isRfp ? 'One project per solicitation. Add the questions the RFP asks and assign them to your team.' : 'One project per grant application. Add the questions the funder asks and assign them to your team.'} />
      <form onSubmit={submit} noValidate>
        {error && <div className="form-error">{error}</div>}
        <Card pad className="mb-3">
          <h3>{isRfp ? 'Proposal details' : 'Grant details'}</h3>
          {canRfp && <Field label="What are you responding to?" htmlFor="kind" hint={isRfp ? 'An RFP response downloads as a presentable document: a cover page, a contents page, and numbered sections, which is what a selection committee expects.' : 'A grant downloads as the plain document a program officer expects. You can change this later.'}>
            <Select id="kind" value={form.kind} onChange={set('kind')}>
              <option value="grant">A grant application</option>
              <option value="rfp">An RFP or solicitation</option>
            </Select>
          </Field>}
          <Field label="Project name" htmlFor="name"><Input id="name" value={form.name} onChange={set('name')} placeholder={isRfp ? 'e.g. Citywide Lease-Up Marketing Services, RFP 2026-114' : 'e.g. Community Health Innovation Fund 2026'} required autoFocus /></Field>
          <Field label="Description" htmlFor="desc" hint={isRfp ? 'What the solicitation asks for. This prints under the title on the cover page.' : "What the grant funds and why you're applying."}><Textarea id="desc" value={form.description} onChange={set('description')} rows={3} /></Field>
          <div className="grid-2">
            <Field label="Due date" htmlFor="due"><Input id="due" type="date" value={form.deadlineDate} onChange={set('deadlineDate')} /></Field>
            <Field label="Possible partnership" htmlFor="partner"><Input id="partner" value={form.possiblePartnership} onChange={set('possiblePartnership')} placeholder="Optional" /></Field>
          </div>
          <Field label={isRfp ? 'Your angle for this proposal' : 'Your angle for this grant'} htmlFor="theme" hint="Required, and the most useful box on this page. What is this proposal arguing? Themes, the story you want told, what this funder cares about. Every answer Merge drafts for this grant follows it, so the application reads as one argument instead of a set of separate replies.">
            <Textarea id="theme" rows={6} required value={form.themeAngle} onChange={set('themeAngle')} placeholder="e.g. This is about keeping the after-school programme open through the move. The funder gives to capacity, not programmes, so lead with the staffing we already have and the six sites we run, and treat the move as the reason the capacity matters." />
          </Field>
        </Card>

        <Card pad className="mb-3">
          <h3>Kickoff</h3>
          <p className="small muted" style={{ marginTop: -4 }}>
            Before anyone answers a question, get the people working on this grant in a room and agree what it
            is arguing. Set a time now and you can send the invite from the project. Everyone can add their own
            notes on the Kickoff tab afterwards, and Merge follows all of them when it drafts.
          </p>
          <div className="grid-2">
            <Field label="Kickoff call" htmlFor="kickoff" hint="Optional. You can set or change this later."><Input id="kickoff" type="datetime-local" value={form.kickoffAt} onChange={set('kickoffAt')} /></Field>
          </div>
          <Field label="Your notes for the kickoff" htmlFor="kicknote" hint="Optional. What you already think this grant should argue, to start the conversation.">
            <Textarea id="kicknote" rows={5} value={form.kickoffNote} onChange={set('kickoffNote')} placeholder="What you want the team to agree on before anyone writes." />
          </Field>
        </Card>

        <Card className="mb-3">
          <div className="card-header">
            <div><h3>Questions</h3><div className="tiny muted">{writerMode ? 'One entry per question or required document. You can add more later.' : 'Each question or required document becomes a task. You can add more later.'}</div></div>
            <Button variant="secondary" size="sm" onClick={() => setShowBulk(s => !s)}>{showBulk ? 'Hide paste box' : 'Paste a list'}</Button>
          </div>
          <div className="card-body">
            {showBulk && (
              <div className="callout mb-3">
                <Field label={isRfp ? "Paste the RFP's question list" : "Paste the funder's question list"} hint="Section headers, numbering, and limits like “(500 words)” are picked up automatically.">
                  <Textarea value={bulk} onChange={e => setBulk(e.target.value)} rows={8} placeholder={'Section 1 — Organizational Overview\n1. Describe your organization. (300 words)\n2. What is the total project budget?\n\nSection 2 — Statement of Need\n3. Describe the community you serve. (500 words)'} />
                </Field>
                <Button size="sm" onClick={addFromBulk}>Add these questions</Button>
              </div>
            )}
            {questions.map((q, i) => (
              <React.Fragment key={i}>
              {q.section && (i === 0 || questions[i - 1].section !== q.section) && (
                <div className="q-section-head"><Input className="input-sm q-section-input" value={q.section} onChange={e => { const v = e.target.value; const old = q.section; setQuestions(qs => qs.map((x, idx) => idx >= i && x.section === old ? { ...x, section: v } : x)); }} aria-label="Section name" /></div>
              )}
              <div className="q-card">
                <div className="row" style={{ alignItems: 'flex-start' }}>
                  <span className="badge badge-navy" style={{ marginTop: 6 }}>{i + 1}</span>
                  <div className="grow">
                    <Textarea value={q.text} onChange={e => setQ(i, 'text', e.target.value)} rows={2} placeholder={q.type === 'upload' ? 'Document to upload (e.g. IRS determination letter)' : q.type === 'number' ? 'Question asking for one figure (e.g. Total amount requested)' : 'Question text'} style={{ minHeight: 60 }} />
                    <div className="row wrap mt-1">
                      <Select className="select-sm" value={q.type} onChange={e => setQ(i, 'type', e.target.value)} style={{ width: 150 }} aria-label="Question type">
                        <option value="text">Written answer</option>
                        <option value="number">A number</option>
                        <option value="upload">Upload a file</option>
                      </Select>
                      {!writerMode && <Select className="select-sm" value={q.assignedToId} onChange={e => setQ(i, 'assignedToId', e.target.value)} style={{ maxWidth: 200 }}>
                        <option value="">Unassigned</option>
                        {users.map(u => <option key={u.id} value={u.id}>{displayName(u)}</option>)}
                      </Select>}
                      {q.type === 'text' && <>
                        <Input className="input-sm" type="number" min="0" placeholder="Limit" value={q.maxLimit} onChange={e => setQ(i, 'maxLimit', e.target.value)} style={{ width: 90 }} />
                        <Select className="select-sm" value={q.limitUnit} onChange={e => setQ(i, 'limitUnit', e.target.value)} style={{ width: 130 }}>
                          <option value="words">words</option>
                          <option value="characters">characters</option>
                        </Select>
                      </>}
                      {q.type === 'number' && (
                        <Select className="select-sm" value={q.numberUnit} onChange={e => setQ(i, 'numberUnit', e.target.value)} style={{ width: 170 }} aria-label="What the number is">
                          {Object.entries(NUMBER_UNITS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                        </Select>
                      )}
                      <button type="button" className="link-button tiny" style={{ color: 'var(--danger)', marginLeft: 'auto' }} onClick={() => setQuestions(qs => qs.length > 1 ? qs.filter((_, idx) => idx !== i) : [blankQ()])}>Remove</button>
                    </div>
                  </div>
                </div>
              </div>
              </React.Fragment>
            ))}
            <Button variant="secondary" size="sm" className="mt-2" onClick={() => setQuestions(qs => [...qs, { ...blankQ(), section: qs.length ? qs[qs.length - 1].section || '' : '' }])}>+ Add question</Button>
          </div>
        </Card>

        <div className="form-actions">
          <Button variant="secondary" onClick={() => navigate(-1)}>Cancel</Button>
          <Button type="submit" loading={saving}>Create project</Button>
        </div>
      </form>
    </div>
  );
}

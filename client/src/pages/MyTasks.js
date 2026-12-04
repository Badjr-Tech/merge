import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { errorMessage } from '../api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Badge, Button, Card, EmptyState, ErrorBlock, Input, Loading, PageHeader, Textarea, useConfirm } from '../components/ui';
import { NUMBER_UNITS, dueLabel, formatNumberAnswer, limitCheck, numberUnit, parseNumberAnswer, questionStatus } from '../lib/format';
import SimilarAnswers from '../components/SimilarAnswers';
import DraftAnswer from '../components/DraftAnswer';
import Placeholders from '../components/Placeholders';
import { ConflictModal, LockedNotice } from '../components/AnswerLock';
import useQuestionLock from '../lib/useQuestionLock';

function TaskCard({ q, project, onSaved }) {
  const toast = useToast();
  const [answer, setAnswer] = useState(q.answer || '');
  const answerRef = React.useRef();
  // Puts the cursor on the placeholder in the answer box, so "where is it" stops being a hunt.
  const locate = (needle) => {
    const el = answerRef.current;
    if (!el) return;
    const i = el.value.indexOf(needle);
    if (i < 0) return;
    el.focus();
    el.setSelectionRange(i, i + needle.length);
    el.blur(); el.focus();
  };
  // Whether the assistant wrote any of what is in the box, and the exact text the person last
  // confirmed as true. Both come back from the server so they survive a reload: a draft saved
  // on Monday is still a draft the model wrote when it is submitted on Tuesday.
  const [aiAssisted, setAiAssisted] = useState(Boolean(q.aiDrafted));
  const [attestedText, setAttestedText] = useState(q.attestedAt ? (q.answer || '') : null);
  const [confirmTruth, confirmDialog] = useConfirm();
  // The card keeps its identity across a reload, so without this the box would still show the
  // old draft after "Show me the latest" in the conflict popup.
  useEffect(() => { setAnswer(q.answer || ''); setAiAssisted(Boolean(q.aiDrafted)); setAttestedText(q.attestedAt ? (q.answer || '') : null); }, [q.answer, q.aiDrafted, q.attestedAt]);
  const [saving, setSaving] = useState(false);
  const dirty = answer !== (q.answer || '');
  const lc = limitCheck(answer, q.maxLimit, q.limitUnit);
  const isNumber = q.type === 'number';
  const unit = NUMBER_UNITS[numberUnit(q.numberUnit)];
  const numParsed = parseNumberAnswer(answer);
  const numBad = isNumber && !numParsed.ok;
  const st = questionStatus(q);
  // Every task on this page renders its answer box at once, so claiming on render would lock a
  // dozen questions the moment the page loads. The claim waits until someone puts the cursor in
  // one, which always happens before they can type a character.
  const [engaged, setEngaged] = useState(false);
  const lock = useQuestionLock(q.id, engaged);
  const [conflict, setConflict] = useState(null);
  const lockedOut = Boolean(lock.blockedBy);
  // A submitted answer is read-only until it is reopened. The box used to stay editable and the
  // Reopen button simply vanished as soon as you typed, so a finished answer could be rewritten
  // without anything marking it as reopened -- including while an approver was reading it.
  const settled = q.status === 'submitted';
  const readOnly = lockedOut || settled;

  // `force` is the deliberate overwrite offered by the conflict popup. Without it the save
  // carries the version this person loaded, so the server can refuse one that would bury an
  // answer written while they were typing.
  const save = async (status, force = false) => {
    if (status === 'submitted' && !answer.trim()) { toast.error(isNumber ? 'Enter the number before submitting.' : 'Write an answer before submitting.'); return; }
    if (isNumber && !parseNumberAnswer(answer).ok) { toast.error('This question takes a number. Enter just the figure, like 50000 or 12.5.'); return; }
    // Nothing the assistant wrote gets stored until the person saving it has read it and says
    // every statement in it is true. Asked once per wording: confirm, keep editing, and the next
    // save asks again, because the sentence that needed checking may be the one that changed.
    const needsTruthCheck = aiAssisted && answer.trim() && answer !== attestedText;
    if (needsTruthCheck && !(await confirmTruth({
      title: 'Confirm this answer',
      message: 'Merge helped write this answer. Did you read it and confirm that all statements in it are true? Check every name, number and date before you confirm.',
      confirmLabel: 'Yes, I confirm',
    }))) return;
    setSaving(true);
    try {
      const r = await api.put(`/api/projects/questions/${q.id}`, {
        answer,
        status: status || (q.status === 'pending' ? 'in-progress' : q.status),
        aiAssisted,
        ...(needsTruthCheck ? { attested: true } : {}),
        ...(force || !lock.base ? {} : { baseUpdatedAt: lock.base }),
      });
      if (needsTruthCheck) setAttestedText(answer);
      if (r.data && r.data.updatedAt) lock.setBase(r.data.updatedAt);
      setConflict(null);
      toast.success(status === 'submitted' ? 'Answer submitted.' : 'Draft saved.');
      // Saved and no longer in the box means done, so the question goes back to the team now
      // rather than at the end of the idle window. Typing in it again reclaims it.
      if (document.activeElement !== answerRef.current) lock.release();
      onSaved();
    } catch (err) {
      const d = (err.response && err.response.data) || {};
      if (err.response && err.response.status === 409 && d.conflict) setConflict({ status });
      else toast.error(errorMessage(err, 'Could not save.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="q-card">
      <div className="row-between">
        <div className="q-text">{q.text}</div>
        <Badge tone={st.tone}>{st.label}</Badge>
      </div>
      <div className="q-meta">
        {isNumber ? <span>{unit.asks}</span> : q.maxLimit ? <span>Limit: {q.maxLimit} {lc.unit}</span> : <span>No limit</span>}
      </div>
      <LockedNotice lockedBy={lock.blockedBy} />
      {!isNumber && !lockedOut && q.status !== 'submitted' && <SimilarAnswers questionId={q.id} onUse={(text) => { setAnswer(a => a.trim() ? `${a}\n\n${text}` : text); toast.success('Added to your draft. Edit it, then save or submit.'); }} />}
      {isNumber ? (
        <>
          <div className="row mt-2" style={{ alignItems: 'center' }}>
            {unit.prefix && <span className="strong">{unit.prefix}</span>}
            <Input ref={answerRef} inputMode="decimal" style={{ maxWidth: 220 }} value={answer} onChange={e => { setAnswer(e.target.value); lock.touch(); }} onFocus={() => { setEngaged(true); lock.touch(); }} onBlur={() => { if (!dirty) lock.release(); }} readOnly={readOnly} placeholder={lockedOut ? 'Read-only while someone else is writing.' : settled ? 'Submitted. Reopen it to change it.' : unit.hint} />
            {unit.suffix && <span className="strong">{unit.suffix}</span>}
          </div>
          <div className={`count-hint ${numBad ? 'over' : ''}`}>{numBad ? 'Just the figure, like 50000 or 12.5.' : numParsed.empty ? 'No number yet.' : `Reads as ${formatNumberAnswer(answer, q.numberUnit)}`}</div>
        </>
      ) : (
        <>
          <Textarea ref={answerRef} className="mt-2" rows={5} value={answer} onChange={e => { setAnswer(e.target.value); lock.touch(); }} onFocus={() => { setEngaged(true); lock.touch(); }} onBlur={() => { if (!dirty) lock.release(); }} readOnly={readOnly} placeholder={lockedOut ? 'Read-only while someone else is writing.' : settled ? 'Submitted. Reopen it to make changes.' : 'Write your answer here…'} />
          <div className={`count-hint ${lc.over ? 'over' : lc.limit ? 'ok' : ''}`}>{lc.count} {lc.unit}{lc.limit ? ` of ${lc.limit}` : ''}{lc.over ? ' · over the limit' : ''}</div>
          {!lockedOut && <Placeholders text={answer} onChange={setAnswer} onLocate={locate} projectId={project?.id} />}
        </>
      )}
      <div className="row mt-1" style={{ justifyContent: 'flex-end' }}>
        {!settled && !isNumber && !lockedOut && <DraftAnswer questionId={q.id} currentAnswer={answer} onDraft={setAnswer} onAssisted={() => setAiAssisted(true)} disabled={saving} />}
        {settled ? (
          <Button variant="secondary" size="sm" onClick={() => save('in-progress')} loading={saving} disabled={lockedOut}>Reopen to edit</Button>
        ) : (
          <>
            <Button variant="secondary" size="sm" onClick={() => save()} loading={saving} disabled={lockedOut || numBad || (!dirty && q.status !== 'pending')}>Save draft</Button>
            <Button size="sm" onClick={() => save('submitted')} loading={saving} disabled={lockedOut || numBad}>Submit answer</Button>
          </>
        )}
      </div>
      {confirmDialog}
      <ConflictModal
        open={Boolean(conflict)}
        onClose={() => setConflict(null)}
        busy={saving}
        onRefresh={() => { setConflict(null); lock.retry(); onSaved(); }}
        onOverwrite={() => { const st2 = conflict && conflict.status; setConflict(null); save(st2, true); }}
      />
    </div>
  );
}

export default function MyTasks() {
  const { user } = useAuth();
  const [groups, setGroups] = useState(null);
  const [error, setError] = useState('');
  // Per project, whether the answers already submitted are showing. Closed by default: a
  // submitted answer is not a task, and leaving it on the list made a finished page look unfinished.
  const [showDone, setShowDone] = useState({});

  const load = () => {
    setError('');
    api.get('/api/projects/with-assigned-questions').then(res => setGroups(res.data)).catch(err => setError(errorMessage(err)));
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Submitting an answer takes the question off this page, and a project with nothing left to
  // answer goes with it. The submitted ones stay reachable behind the toggle below, so reopening
  // one is still possible without hunting for it in the project workspace.
  const visible = (groups || []).map(p => {
    const mine = (p.questions || []).filter(q => q.assignedToId === user.id);
    return { ...p, mine, open: mine.filter(q => q.status !== 'submitted'), done: mine.filter(q => q.status === 'submitted') };
  }).filter(p => p.open.length);
  const open = visible.reduce((n, p) => n + p.open.length, 0);

  return (
    <div>
      <PageHeader title="My tasks" subtitle={groups ? (open ? `${open} question${open === 1 ? '' : 's'} waiting on you.` : 'You are all caught up.') : ' '} />
      {error && <ErrorBlock message={error} retry={load} />}
      {!groups && !error && <Loading />}
      {groups && visible.length === 0 && (
        <Card><EmptyState icon="✎" title="Nothing waiting on you">When a project owner assigns you a question it shows up here, with its word limit and a place to write. Answers you have submitted leave this page.</EmptyState></Card>
      )}
      {visible.map(p => {
        const due = dueLabel(p.deadlineDate);
        return (
          <Card key={p.id} className="mb-3">
            <div className="card-header">
              <div><h3><Link to={`/app/projects/${p.id}`} style={{ color: 'var(--navy)' }}>{p.name}</Link></h3><div className="tiny muted">{p.open.length} of your {p.mine.length} question{p.mine.length === 1 ? '' : 's'} left to answer</div></div>
              {due && <Badge tone={due.tone}>{due.text}</Badge>}
            </div>
            <div className="card-body">
              {/* The thread for the grant, where the writing happens. Without it on this page an
                  approver or a writer answered each question with no idea what the grant argues. */}
              {(p.details?.themeAngle || p._count?.kickoffNotes > 0) && (
                <div className="callout callout-indigo mb-3">
                  <div className="label mb-1">What this grant argues</div>
                  {p.details?.themeAngle && <div className="small pre-wrap">{p.details.themeAngle}</div>}
                  <div className="tiny muted mt-1">
                    {p._count?.kickoffNotes > 0
                      ? <>Your answers should follow this. <Link to={`/app/projects/${p.id}`}>{p._count.kickoffNotes} kickoff note{p._count.kickoffNotes === 1 ? '' : 's'}</Link> from the team add to it.</>
                      : 'Your answers should follow this.'}
                  </div>
                </div>
              )}
              {p.open.map(q => <TaskCard key={q.id} q={q} project={p} onSaved={load} />)}
              {p.done.length > 0 && (
                <div className="mt-2">
                  <button type="button" className="link-button small" onClick={() => setShowDone(s => ({ ...s, [p.id]: !s[p.id] }))}>
                    {showDone[p.id] ? 'Hide' : 'Show'} {p.done.length} answer{p.done.length === 1 ? '' : 's'} you have submitted
                  </button>
                  {showDone[p.id] && <div className="mt-2">{p.done.map(q => <TaskCard key={q.id} q={q} project={p} onSaved={load} />)}</div>}
                </div>
              )}
            </div>
          </Card>
        );
      })}
    </div>
  );
}

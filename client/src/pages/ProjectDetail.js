import React, { useCallback, useEffect, useState } from 'react';
import { Hash, Paperclip } from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import api, { errorMessage } from '../api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Avatar, Badge, Button, Card, CopyButton, EmptyState, ErrorBlock, Field, Input, Loading, Modal, Progress, Select, Tabs, Textarea, useConfirm } from '../components/ui';
import SimilarAnswers from '../components/SimilarAnswers';
import DraftAnswer from '../components/DraftAnswer';
import Placeholders from '../components/Placeholders';
import Kickoff from '../components/Kickoff';
import AnswerSummary from '../components/AnswerSummary';
import { ConflictModal, LockedNotice } from '../components/AnswerLock';
import useQuestionLock from '../lib/useQuestionLock';
import NotesDrawer from '../components/NotesDrawer';
import { usePlan } from '../context/PlanContext';
import { FEATURE_COPY } from '../components/Upgrade';
import { NUMBER_UNITS, displayName, dueLabel, formatDate, formatDateTime, formatNumberAnswer, limitCheck, numberUnit, parseNumberAnswer, projectProgress, projectStatus, questionStatus, googleCalendarUrl } from '../lib/format';

function QuestionRow({ q, project, users, canManage, isAdmin, me, onChanged, writerMode, reviewNotes = [], onResolveNote, initiallyOpen = false }) {
  const toast = useToast();
  const [open, setOpen] = useState(initiallyOpen);
  const [editing, setEditing] = useState(false);
  const [edit, setEdit] = useState({ text: q.text, section: q.section || '', type: q.type || 'text', assignedToId: q.assignedToId || '', maxLimit: q.maxLimit || '', limitUnit: q.limitUnit || 'words', numberUnit: numberUnit(q.numberUnit) });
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
  const isUpload = q.type === 'upload';
  const isNumber = q.type === 'number';
  const numParsed = parseNumberAnswer(answer);
  const numBad = isNumber && !numParsed.ok;
  const [files, setFiles] = useState(null);
  const [fileId, setFileId] = useState(q.fileId || '');
  const [saving, setSaving] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  const st = questionStatus(q);
  const lc = limitCheck(answer, q.maxLimit, q.limitUnit);
  const canAnswer = q.assignedToId === me.id || isAdmin || writerMode;
  // Claim the question only while its editor is actually open and this person could write in it.
  // A question somebody is only reading does not stop anyone else from answering it.
  // Claiming on open meant reading a question told everyone else you were writing in it. The
  // claim waits for the cursor to land in the box, which always happens before a character can
  // be typed.
  const [engaged, setEngaged] = useState(false);
  useEffect(() => { if (!open) setEngaged(false); }, [open]);
  const lock = useQuestionLock(q.id, open && engaged && canAnswer && !isUpload);
  const [conflict, setConflict] = useState(null);
  const lockedOut = Boolean(lock.blockedBy);

  // Whether the assistant wrote any of what is in the box, and the exact text the person last
  // confirmed as true. Both come from the server so a draft written yesterday is still a draft
  // the model wrote when somebody submits it today.
  const [aiAssisted, setAiAssisted] = useState(Boolean(q.aiDrafted));
  const [attestedText, setAttestedText] = useState(q.attestedAt ? (q.answer || '') : null);
  useEffect(() => { setAnswer(q.answer || ''); setAiAssisted(Boolean(q.aiDrafted)); setAttestedText(q.attestedAt ? (q.answer || '') : null); }, [q.answer, q.aiDrafted, q.attestedAt]);
  useEffect(() => { setFileId(q.fileId || ''); }, [q.fileId]);
  useEffect(() => {
    if (!open || !isUpload || !canAnswer || files !== null) return;
    api.get('/api/files').then(r => setFiles(r.data)).catch(() => setFiles([]));
  }, [open, isUpload, canAnswer, files]);

  const markUploaded = async (status) => {
    if (!fileId) { toast.error('Pick the file from your cabinet first.'); return; }
    setSaving(true);
    try {
      await api.put(`/api/projects/questions/${q.id}`, { fileId, status: writerMode ? 'submitted' : (status || 'submitted') });
      toast.success('Marked as uploaded.');
      onChanged();
    } catch (err) { toast.error(errorMessage(err)); } finally { setSaving(false); }
  };
  const clearUpload = async () => {
    setSaving(true);
    try { await api.put(`/api/projects/questions/${q.id}`, { fileId: null, status: 'pending' }); setFileId(''); onChanged(); }
    catch (err) { toast.error(errorMessage(err)); } finally { setSaving(false); }
  };

  const saveDetails = async () => {
    setSaving(true);
    try {
      await api.put(`/api/projects/questions/${q.id}/details`, { text: edit.text, section: edit.section || null, type: edit.type, assignedToId: edit.assignedToId || null, maxLimit: edit.type === 'text' ? (edit.maxLimit || null) : null, limitUnit: edit.limitUnit, numberUnit: edit.numberUnit });
      toast.success('Question updated.');
      setEditing(false);
      onChanged();
    } catch (err) { toast.error(errorMessage(err)); } finally { setSaving(false); }
  };

  // `force` is the deliberate overwrite from the conflict popup: it drops the version check so
  // the person's own text wins. Everything else sends what they loaded, so the server can refuse
  // a save that would bury an answer written while they were typing.
  const saveAnswer = async (status, force = false) => {
    if (status === 'submitted' && !answer.trim()) { toast.error(isNumber ? 'Enter the number before submitting.' : 'Write an answer before submitting.'); return; }
    if (isNumber && !parseNumberAnswer(answer).ok) { toast.error('This question takes a number. Enter just the figure, like 50000 or 12.5.'); return; }
    // An answer the assistant wrote is not stored until the person saving it has read it and
    // says every statement in it is true. Asked again whenever the wording changes, since the
    // sentence that needed checking may be the one that moved.
    const needsTruthCheck = aiAssisted && answer.trim() && answer !== attestedText;
    if (needsTruthCheck && !(await confirm({
      title: 'Confirm this answer',
      message: 'Merge helped write this answer. Did you read it and confirm that all statements in it are true? Check every name, number and date before you confirm.',
      confirmLabel: 'Yes, I confirm',
    }))) return;
    setSaving(true);
    try {
      const r = await api.put(`/api/projects/questions/${q.id}`, {
        answer,
        status: writerMode ? (answer.trim() ? 'submitted' : 'pending') : (status || (q.status === 'pending' ? 'in-progress' : q.status)),
        aiAssisted,
        ...(needsTruthCheck ? { attested: true } : {}),
        ...(force || !lock.base ? {} : { baseUpdatedAt: lock.base }),
      });
      if (needsTruthCheck) setAttestedText(answer);
      if (r.data && r.data.updatedAt) lock.setBase(r.data.updatedAt);
      setConflict(null);
      toast.success(writerMode ? 'Saved.' : status === 'submitted' ? 'Answer submitted.' : 'Answer saved.');
      // Saved and the cursor is elsewhere: they are done, so hand the question back now instead
      // of holding it until the idle window closes. Typing in it again reclaims it.
      if (document.activeElement !== answerRef.current) lock.release();
      onChanged();
    } catch (err) {
      const d = (err.response && err.response.data) || {};
      // Their text stays in the box either way; the popup is what decides whose version wins.
      if (err.response && err.response.status === 409 && d.conflict) setConflict({ status });
      else toast.error(errorMessage(err));
    } finally { setSaving(false); }
  };

  const assignTo = async (userId) => {
    setSaving(true);
    try {
      await api.put(`/api/projects/questions/${q.id}/details`, { assignedToId: userId || null });
      toast.success(userId ? `Assigned to ${displayName(users.find(u => u.id === userId))}.` : 'Unassigned.');
      onChanged();
    } catch (err) { toast.error(errorMessage(err)); } finally { setSaving(false); }
  };

  const remove = async () => {
    if (!(await confirm({ title: 'Delete question', message: 'This removes the question and its answer. This cannot be undone.', confirmLabel: 'Delete', danger: true }))) return;
    try { await api.delete(`/api/projects/questions/${q.id}`); toast.success('Question deleted.'); onChanged(); } catch (err) { toast.error(errorMessage(err)); }
  };

  return (
    <div className="q-card">
      {confirmDialog}
      <div className="row-between" style={{ cursor: 'pointer' }} onClick={() => setOpen(o => !o)}>
        <div className="grow">
          <div className="q-text">{isUpload && <span className="q-type-tag" title="Upload a file"><Paperclip size={13} strokeWidth={1.8} aria-hidden="true" /></span>}{isNumber && <span className="q-type-tag" title="A number"><Hash size={13} strokeWidth={1.8} aria-hidden="true" /></span>}{q.text}</div>
          <div className="q-meta">
            {!writerMode && (canManage ? (
              <span className="row" onClick={e => e.stopPropagation()}>
                <Avatar user={q.assignedTo} size="sm" />
                <Select className="select-xs" value={q.assignedToId || ''} onChange={e => assignTo(e.target.value)} aria-label="Assign to" disabled={saving}>
                  <option value="">Unassigned</option>
                  {users.map(u => <option key={u.id} value={u.id}>{displayName(u)}</option>)}
                </Select>
              </span>
            ) : <span className="row"><Avatar user={q.assignedTo} size="sm" /> {displayName(q.assignedTo)}</span>)}
            {isUpload && <span>· {q.file ? <a href={`${api.defaults.baseURL}/api/files/${q.file.id}?token=${encodeURIComponent(localStorage.getItem('token') || '')}`} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}>{q.file.filename}</a> : 'File needed'}</span>}
            {!isUpload && !isNumber && q.maxLimit ? <span>· {q.maxLimit} {(q.limitUnit || 'words').startsWith('char') ? 'characters' : 'words'} max</span> : null}
            {isNumber && <span>· {q.answer ? <strong>{formatNumberAnswer(q.answer, q.numberUnit)}</strong> : NUMBER_UNITS[numberUnit(q.numberUnit)].short}</span>}
            {!isUpload && !isNumber && q.answer && <span className={lc.over ? 'strong' : ''} style={{ color: lc.over ? 'var(--danger)' : undefined }}>· {limitCheck(q.answer, q.maxLimit, q.limitUnit).count} {lc.unit}{lc.over ? ' (over)' : ''}</span>}
          </div>
        </div>
        <div className="row">{reviewNotes.filter(n => !n.resolved).length > 0 && <Badge tone="danger">{reviewNotes.filter(n => !n.resolved).length} note{reviewNotes.filter(n => !n.resolved).length === 1 ? '' : 's'} to read</Badge>}{writerMode ? (q.answer ? <Badge tone="green">Answered</Badge> : <Badge tone="gray">Empty</Badge>) : <Badge tone={st.tone}>{st.label}</Badge>}<span className="muted">{open ? '▴' : '▾'}</span></div>
      </div>

      {open && !editing && (
        <div className="mt-2">
          {reviewNotes.length > 0 && (
            <div className="mb-2">
              {reviewNotes.map(n => (
                <div key={n.id} className={`review-note ${n.resolved ? 'resolved' : ''}`}>
                  {n.quote && <div className="review-quote">“{n.quote}”</div>}
                  <div className="row-between"><span><strong>{n.reviewerName || 'Reviewer'}:</strong> <span className="pre-wrap">{n.body}</span>{n.editedAt && <span className="tiny muted"> · edited</span>}</span>{onResolveNote && <button type="button" className="link-button tiny" onClick={() => onResolveNote(n)}>{n.resolved ? 'Reopen' : 'Resolve'}</button>}</div>
                </div>
              ))}
            </div>
          )}
          {isUpload ? (
            <div className="callout">
              {q.file ? (
                <div className="row-between wrap">
                  <span className="small"><span className="q-type-tag"><Paperclip size={13} strokeWidth={1.8} aria-hidden="true" /></span> <strong>{q.file.filename}</strong> is in the <Link to="/app/files">file cabinet</Link>.</span>
                  {canAnswer && q.status !== 'submitted' && <Button size="sm" onClick={() => markUploaded('submitted')} loading={saving}>Mark as uploaded</Button>}
                  {canAnswer && q.status === 'submitted' && <Button variant="secondary" size="sm" onClick={clearUpload} loading={saving}>Change file</Button>}
                </div>
              ) : canAnswer ? (
                <>
                  <div className="small mb-1">Pick the document from your <Link to="/app/files">file cabinet</Link>, then mark this as uploaded. Not there yet? <Link to="/app/files">Upload it</Link> first.</div>
                  <div className="row wrap">
                    <Select className="select-sm" value={fileId} onChange={e => setFileId(e.target.value)} style={{ maxWidth: 360 }}>
                      <option value="">{files === null ? 'Loading files…' : files.length ? 'Choose a file…' : 'No files in your cabinet yet'}</option>
                      {(files || []).map(f => <option key={f.id} value={f.id}>{f.filename}</option>)}
                    </Select>
                    <Button size="sm" onClick={() => markUploaded('submitted')} loading={saving} disabled={!fileId}>Mark as uploaded</Button>
                  </div>
                </>
              ) : (
                <span className="faint small">Not uploaded yet.</span>
              )}
            </div>
          ) : isNumber ? (
            canAnswer ? (
              <>
                <LockedNotice lockedBy={lock.blockedBy} />
                {/* One figure, one line. A textarea here invited "about $50k, see budget" into a
                    box the funder reads as a number. */}
                <div className="row" style={{ alignItems: 'center' }}>
                  {NUMBER_UNITS[numberUnit(q.numberUnit)].prefix && <span className="strong">{NUMBER_UNITS[numberUnit(q.numberUnit)].prefix}</span>}
                  <Input
                    ref={answerRef}
                    inputMode="decimal"
                    style={{ maxWidth: 220 }}
                    value={answer}
                    onChange={e => { setAnswer(e.target.value); lock.touch(); }}
                    onFocus={() => { setEngaged(true); lock.touch(); }}
                    onBlur={() => { if (answer === (q.answer || '')) lock.release(); }}
                    readOnly={lockedOut || (!writerMode && q.status === 'submitted')}
                    placeholder={NUMBER_UNITS[numberUnit(q.numberUnit)].hint}
                  />
                  {NUMBER_UNITS[numberUnit(q.numberUnit)].suffix && <span className="strong">{NUMBER_UNITS[numberUnit(q.numberUnit)].suffix}</span>}
                </div>
                <div className={`count-hint ${numBad ? 'over' : ''}`}>{numBad ? 'Just the figure, like 50000 or 12.5.' : numParsed.empty ? 'No number yet.' : `Reads as ${formatNumberAnswer(answer, q.numberUnit)}`}</div>
              </>
            ) : (
              <div className="q-answer">{q.answer ? formatNumberAnswer(q.answer, q.numberUnit) : <span className="faint">No number yet.</span>}</div>
            )
          ) : canAnswer ? (
            <>
              <LockedNotice lockedBy={lock.blockedBy} />
              {!lockedOut && (writerMode || q.status !== 'submitted') && <SimilarAnswers questionId={q.id} onUse={(text) => { setAnswer(a => a.trim() ? `${a}\n\n${text}` : text); toast.success('Added to your draft. Edit it, then save or submit.'); }} />}
              {/* Read-only once submitted, for everyone except a solo writer, who has no
                  submit-and-reopen cycle. Reopening is how a finished answer changes. */}
              <Textarea ref={answerRef} rows={6} value={answer} onChange={e => { setAnswer(e.target.value); lock.touch(); }} onFocus={() => { setEngaged(true); lock.touch(); }} onBlur={() => { if (answer === (q.answer || '')) lock.release(); }} readOnly={lockedOut || (!writerMode && q.status === 'submitted')} placeholder={lockedOut ? 'Read-only while someone else is writing.' : (!writerMode && q.status === 'submitted') ? 'Submitted. Reopen it to make changes.' : 'No answer yet. Write one here…'} />
              <div className={`count-hint ${lc.over ? 'over' : lc.limit ? 'ok' : ''}`}>{lc.count} {lc.unit}{lc.limit ? ` of ${lc.limit}` : ''}{lc.over ? ' · over the limit' : ''}</div>
              {!lockedOut && <Placeholders text={answer} onChange={setAnswer} onLocate={locate} projectId={project?.id} />}
            </>
          ) : (
            <div className="q-answer">{q.answer || <span className="faint">No answer yet.</span>}</div>
          )}
          {!isUpload && q.attestedAt && (
            <div className="tiny faint mt-1">Written with Merge's help. {displayName(q.attestedBy)} confirmed it as accurate on {formatDateTime(q.attestedAt)}.</div>
          )}
          {!isUpload && q.aiDrafted && !q.attestedAt && q.answer && (
            <div className="tiny faint mt-1">Written with Merge's help. Nobody has confirmed it as accurate yet.</div>
          )}
          <div className="row wrap mt-2" style={{ justifyContent: 'flex-end' }}>
            {canAnswer && !isUpload && !isNumber && q.status !== 'submitted' && !lockedOut && <DraftAnswer questionId={q.id} currentAnswer={answer} onDraft={setAnswer} onAssisted={() => setAiAssisted(true)} disabled={saving} />}
            {canManage && <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>Edit question</Button>}
            {isAdmin && <Button variant="danger" size="sm" onClick={remove}>Delete</Button>}
            {canAnswer && !isUpload && writerMode && <Button size="sm" onClick={() => saveAnswer()} loading={saving} disabled={lockedOut || numBad}>Save</Button>}
            {canAnswer && !isUpload && !writerMode && (q.status === 'submitted' ? (
              <Button variant="secondary" size="sm" onClick={() => saveAnswer('in-progress')} loading={saving} disabled={lockedOut}>Reopen to edit</Button>
            ) : (
              <>
                <Button variant="secondary" size="sm" onClick={() => saveAnswer()} loading={saving} disabled={lockedOut || numBad}>Save</Button>
                <Button size="sm" onClick={() => saveAnswer('submitted')} loading={saving} disabled={lockedOut || numBad}>Submit</Button>
              </>
            ))}
          </div>
          {q.assignmentLogs && q.assignmentLogs.length > 0 && (
            <div className="tiny faint mt-2">Assigned to {displayName(q.assignmentLogs[0].assignedTo)} by {displayName(q.assignmentLogs[0].assignedBy) === 'Unassigned' ? 'system' : displayName(q.assignmentLogs[0].assignedBy)}</div>
          )}
          <ConflictModal
            open={Boolean(conflict)}
            onClose={() => setConflict(null)}
            busy={saving}
            onRefresh={() => { setConflict(null); lock.retry(); onChanged(); }}
            onOverwrite={() => { const st2 = conflict && conflict.status; setConflict(null); saveAnswer(st2, true); }}
          />
        </div>
      )}

      {open && editing && (
        <div className="mt-2">
          <Field label={edit.type === 'upload' ? 'Document' : 'Question'}><Textarea rows={2} value={edit.text} onChange={e => setEdit({ ...edit, text: e.target.value })} /></Field>
          <div className="grid-2 mb-2">
            <Field label="Section" hint="Optional heading this belongs under"><Input className="input-sm" value={edit.section} onChange={e => setEdit({ ...edit, section: e.target.value })} placeholder="e.g. Statement of Need" /></Field>
            <Field label="Type"><Select className="select-sm" value={edit.type} onChange={e => setEdit({ ...edit, type: e.target.value })}><option value="text">Written answer</option><option value="number">A number</option><option value="upload">Upload a file</option></Select></Field>
          </div>
          <div className="row wrap">
            {!writerMode && <Select className="select-sm" value={edit.assignedToId} onChange={e => setEdit({ ...edit, assignedToId: e.target.value })} style={{ maxWidth: 220 }}>
              <option value="">Unassigned</option>
              {users.map(u => <option key={u.id} value={u.id}>{displayName(u)}</option>)}
            </Select>}
            {edit.type === 'text' && <>
              <Input className="input-sm" type="number" min="0" placeholder="Limit" value={edit.maxLimit} onChange={e => setEdit({ ...edit, maxLimit: e.target.value })} style={{ width: 90 }} />
              <Select className="select-sm" value={edit.limitUnit} onChange={e => setEdit({ ...edit, limitUnit: e.target.value })} style={{ width: 130 }}>
                <option value="words">words</option>
                <option value="characters">characters</option>
              </Select>
            </>}
            {edit.type === 'number' && (
              <Select className="select-sm" value={edit.numberUnit} onChange={e => setEdit({ ...edit, numberUnit: e.target.value })} style={{ width: 170 }} aria-label="What the number is">
                {Object.entries(NUMBER_UNITS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </Select>
            )}
          </div>
          <div className="form-actions">
            <Button variant="secondary" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
            <Button size="sm" onClick={saveDetails} loading={saving}>Save question</Button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ProjectDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { user, isAdmin } = useAuth();
  const toast = useToast();
  const { plan, has } = usePlan();
  // Built but not launched: see the note in NewProject. A project can only be an RFP in a
  // workspace the server would accept one from, so nobody else is offered the switch.
  const canRfp = Boolean(plan && plan.features && plan.features.includes('rfp'));
  const writerMode = plan?.kind === 'writer';
  const [project, setProject] = useState(null);
  const [notesOpen, setNotesOpen] = useState(() => new URLSearchParams(window.location.search).get('notes') === '1');
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewForm, setReviewForm] = useState({ reviewerName: '', reviewerEmail: '', message: '' });
  const [reviewResult, setReviewResult] = useState(null);
  const [narrativeEdit, setNarrativeEdit] = useState(null); // null = viewing, string = editing
  const [narrativeVersions, setNarrativeVersions] = useState([]);
  const [showNarrativeHistory, setShowNarrativeHistory] = useState(false);
  const [viewVersion, setViewVersion] = useState(null);
  const [error, setError] = useState('');
  const [users, setUsers] = useState([]);
  const [versions, setVersions] = useState([]);
  const [reviews, setReviews] = useState([]);
  const [confirm, confirmDialog] = useConfirm();
  const tab = params.get('tab') || 'questions';
  const setTab = (t) => setParams({ tab: t });

  const [editOpen, setEditOpen] = useState(false);
  const [angleErr, setAngleErr] = useState('');
  const [edit, setEdit] = useState({});
  const [addOpen, setAddOpen] = useState(false);
  const [newQ, setNewQ] = useState({ text: '', section: '', type: 'text', assignedToId: '', maxLimit: '', limitUnit: 'words', numberUnit: 'number' });
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [approverId, setApproverId] = useState('');
  const [secondApproverId, setSecondApproverId] = useState('');
  const [snapshot, setSnapshot] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setError('');
    api.get(`/api/projects/${id}`).then(res => setProject(res.data)).catch(err => setError(errorMessage(err, 'Could not load this project.')));
    api.get(`/api/projects/${id}/versions`).then(res => setVersions(res.data)).catch(() => {});
    api.get('/api/ai/reviews', { params: { projectId: id } }).then(res => setReviews(res.data)).catch(() => {});
    api.get(`/api/projects/${id}/narrative/versions`).then(res => setNarrativeVersions(res.data)).catch(() => setNarrativeVersions([]));
  }, [id]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { api.get('/api/users').then(r => setUsers(r.data)).catch(() => {}); }, []);

  if (error) return <ErrorBlock message={error} retry={load} />;
  if (!project) return <Loading />;

  const isOwner = project.ownerId === user.id;
  const canManage = isOwner || isAdmin;
  const st = projectStatus(project);
  const prog = projectProgress(project);
  const due = dueLabel(project.deadlineDate);
  const approvers = users.filter(u => u.role === 'approver');
  // approvalRequests comes back newest-request-first, and a two-level request writes both rows
  // at once, so [0] is not reliably the one that matters. The level numbers are, so read from
  // those: whose turn it is now, who is queued behind them, and the last decision anyone made.
  const openApprovals = (project.approvalRequests || []).filter(a => a.status === 'pending' || a.status === 'waiting').sort((a, b) => a.level - b.level);
  const currentApproval = openApprovals.find(a => a.status === 'pending');
  const queuedApproval = openApprovals.find(a => a.status === 'waiting');
  const decidedApproval = (project.approvalRequests || []).find(a => a.status === 'approved' || a.status === 'rejected');
  const allSubmitted = prog.total > 0 && prog.done === prog.total;

  const openEdit = () => {
    setAngleErr('');
    setEdit({ kind: project.kind || 'grant', name: project.name, description: project.description || '', deadlineDate: project.deadlineDate ? project.deadlineDate.slice(0, 10) : '', themeAngle: project.details?.themeAngle || '', possiblePartnership: project.details?.possiblePartnership || '' });
    setEditOpen(true);
  };
  const saveEdit = async () => {
    // The angle drives every drafted answer, so an edit cannot leave it empty. Projects made
    // before it was required land here the first time someone opens this modal.
    if (!String(edit.themeAngle || '').trim()) {
      setAngleErr('Write your angle for this grant. Every answer Merge drafts follows it.');
      return;
    }
    setAngleErr('');
    setBusy(true);
    try {
      await api.put(`/api/projects/${id}`, { kind: edit.kind, name: edit.name, description: edit.description, deadlineDate: edit.deadlineDate || null, details: { ...(project.details || {}), themeAngle: edit.themeAngle, possiblePartnership: edit.possiblePartnership } });
      toast.success('Project updated.'); setEditOpen(false); load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };
  const assignSection = async (section, userId) => {
    if (!userId) return;
    setBusy(true);
    try {
      // One call so the assignee gets a single email listing the section, not one per question.
      const r = await api.put(`/api/projects/${id}/assign-section`, { section: section || null, assignedToId: userId });
      toast.success(`Assigned ${r.data.assigned} question${r.data.assigned === 1 ? '' : 's'} to ${displayName(users.find(u => u.id === userId))}.`);
      load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };
  const addQuestion = async () => {
    if (!newQ.text.trim()) return;
    setBusy(true);
    try {
      await api.post(`/api/projects/${id}/questions`, { text: newQ.text, section: newQ.section || null, type: newQ.type, assignedToId: newQ.assignedToId || null, maxLimit: newQ.type === 'text' ? (newQ.maxLimit || null) : null, limitUnit: newQ.limitUnit, numberUnit: newQ.numberUnit });
      toast.success('Question added.'); setAddOpen(false); setNewQ({ text: '', section: '', type: 'text', assignedToId: '', maxLimit: '', limitUnit: 'words', numberUnit: 'number' }); load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };
  const requestApproval = async () => {
    if (!approverId) return;
    setBusy(true);
    try {
      await api.post(`/api/projects/${id}/request-approval`, { approverId, secondApproverId: secondApproverId || undefined });
      toast.success(secondApproverId ? 'Sent for the first of two approvals.' : 'Approval requested.');
      setApprovalOpen(false); load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };
  const act = async (label, fn, opts) => {
    if (opts && !(await confirm(opts))) return;
    setBusy(true);
    try { await fn(); toast.success(label); load(); } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };
  const exportDoc = async (format) => {
    try {
      const res = await api.get(`/api/projects/${id}/export/${format}`, { responseType: 'blob' });
      const url = window.URL.createObjectURL(res.data);
      const a = document.createElement('a'); a.href = url; a.download = `${project.name.replace(/[^a-z0-9]+/gi, '-')}.${format}`; document.body.appendChild(a); a.click(); a.remove(); window.URL.revokeObjectURL(url);
    } catch (err) {
      const d = err && err.response && err.response.data;
      toast.error(d && d.detail ? `Could not build the document. ${d.detail}` : errorMessage(err, 'Could not build the document.'));
    }
  };
  const saveNarrative = async () => {
    setBusy(true);
    try { await api.put(`/api/projects/${id}/narrative`, { content: narrativeEdit }); toast.success('Narrative saved. The previous text is in version history.'); setNarrativeEdit(null); load(); }
    catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };
  const restoreVersion = (v) => act(`Restored version ${v.versionNumber}.`, () => api.post(`/api/projects/${id}/narrative/restore/${v.id}`), { title: `Restore version ${v.versionNumber}`, message: 'The current text will be saved as a new version before restoring.', confirmLabel: 'Restore' });
  const canEditNarrative = has('narrative_editing') && canManage && !project?.isCompleted;
  // Merging only becomes possible once every answer is in, so it does not have to wait on the
  // owner. Approval is still its own step.
  const canMerge = (isOwner || isAdmin || ['editor', 'approver'].includes(user?.role)) && !project?.isCompleted;
  const approved = project?.status === 'approved';
  const merged = Boolean(project?.narrative);
  const resolveNote = async (n) => {
    try { await api.put(`/api/projects/${id}/review-comments/${n.id}`, { resolved: !n.resolved }); load(); } catch (err) { toast.error(errorMessage(err)); }
  };
  const sendForReview = async () => {
    setBusy(true);
    try {
      const res = await api.post(`/api/projects/${id}/review-link`, reviewForm);
      setReviewResult(res.data);
      toast.success(res.data.emailed ? 'Review request emailed.' : 'Review link ready.');
      load();
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };
  const merge = () => act('Narrative merged from all answers.', () => api.post(`/api/projects/${id}/compile`), project.narrative ? { title: 'Re-merge narrative', message: 'This replaces the existing narrative with the current answers.', confirmLabel: 'Re-merge' } : null);

  const tabs = [
    { id: 'questions', label: 'Questions', count: prog.total },
    { id: 'kickoff', label: 'Kickoff' },
    { id: 'narrative', label: 'Merged narrative' },
    { id: 'compliance', label: 'Compliance' },
    ...(writerMode ? [] : [{ id: 'approvals', label: 'Approvals', count: project.approvalRequests?.length || 0 }]),
    { id: 'reviews', label: 'AI reviews', count: reviews.length },
    { id: 'versions', label: 'History', count: versions.length },
  ];

  return (
    <div>
      {confirmDialog}
      <div className="mb-2"><Link to="/app/projects" className="small">← All projects</Link></div>
      <div className="page-header">
        <div className="grow">
          <div className="row wrap"><h1 className="mb-0">{project.name}</h1>{project.kind === 'rfp' && <Badge tone="navy">RFP</Badge>}<Badge tone={st.tone}>{st.label}</Badge>{due && !project.isCompleted && <Badge tone={due.tone}>{due.text}</Badge>}{project.isArchived && <Badge tone="gray">Archived</Badge>}</div>
          <p>Owned by {displayName(project.owner)}{project.deadlineDate && ` · Due ${formatDate(project.deadlineDate)}`} · Created {formatDate(project.createdAt)}{project.deadlineDate && <> · <a href={googleCalendarUrl(project)} target="_blank" rel="noopener noreferrer">Add due date to Google Calendar</a></>}</p>
        </div>
        <div className="row wrap">
          {canManage && !project.isCompleted && <Button variant="secondary" onClick={openEdit}>Edit details</Button>}
          {canManage && !project.isCompleted && (writerMode || !has('approvals')) && project.reviewStatus !== 'pending' && <Button variant="accent" disabled={!allSubmitted} title={allSubmitted ? '' : 'Every answer must be submitted first'} onClick={() => { setReviewResult(null); setReviewForm({ reviewerName: project.reviewerName || '', reviewerEmail: project.reviewerEmail || '', message: '' }); setReviewOpen(true); }}>Send for review</Button>}
          {canManage && project.reviewStatus === 'pending' && <Button variant="secondary" onClick={() => act('Review request withdrawn.', () => api.delete(`/api/projects/${id}/review-link`))}>Withdraw review</Button>}
          {canManage && !project.isCompleted && !writerMode && has('approvals') && project.status !== 'pending_approval' && <Button variant="accent" disabled={!allSubmitted || !merged} title={!allSubmitted ? 'Every answer must be submitted first' : !merged ? 'Merge the answers into one document first: that is what your approver reads' : ''} onClick={() => { setApproverId(approvers[0]?.id || ''); setSecondApproverId(''); setApprovalOpen(true); }}>Request approval</Button>}
          {isAdmin && !writerMode && project.status === 'pending_approval' && !project.reviewToken && <Button variant="secondary" onClick={() => act('Approval request withdrawn.', () => api.put(`/api/projects/${id}/rescind-approval`))}>Withdraw request</Button>}
          <Button variant="secondary" onClick={() => setNotesOpen(o => !o)}>{notesOpen ? 'Hide notes' : 'Notes'}</Button>
          {canManage && !project.isCompleted && <Button variant="secondary" onClick={() => act('Project marked complete.', () => api.put(`/api/projects/${id}`, { isCompleted: true }), { title: 'Mark as completed', message: 'Completed projects move to Past proposals and become read-only for answers.', confirmLabel: 'Mark complete' })}>Mark complete</Button>}
          {canManage && (project.isArchived
            ? <Button variant="secondary" onClick={() => act('Project restored.', () => api.put(`/api/projects/${id}/unarchive`))}>Restore</Button>
            : <Button variant="secondary" onClick={() => act('Project archived.', () => api.put(`/api/projects/${id}/archive`), { title: 'Archive project', message: 'Archived projects are hidden from the main list but can be restored.', confirmLabel: 'Archive' })}>Archive</Button>)}
          {isAdmin && <Button variant="danger" onClick={() => act('Project removed. Find it under Settings → Removed.', async () => { await api.delete(`/api/projects/${id}`); navigate('/app/projects'); }, { title: 'Remove project', message: 'This takes the project off the portal for everyone. Its questions and answers are kept under Settings → Removed, where you can restore it or delete it for good.', confirmLabel: 'Remove', danger: true })}>Remove</Button>}
        </div>
      </div>

      {allSubmitted && !writerMode && project.status !== 'pending_approval' && !approved && !project.isCompleted && (
        <div className="callout callout-green mb-3 row-between">
          <span>
            <strong>All answers are in.</strong>{' '}
            {merged
              ? (canManage ? 'Request approval when you are ready.' : 'The owner can now request approval.')
              : 'Merge them into one document next. That merged document is what your approver reads and signs off, so it has to exist before this can go for approval.'}
          </span>
          {!merged && canMerge && <Button size="sm" onClick={merge} loading={busy}>Merge answers</Button>}
        </div>
      )}
      {approved && !merged && !project.isCompleted && (
        <div className="callout callout-green mb-3 row-between"><span><strong>Approved.</strong> {canMerge ? 'Merge the answers into one narrative, make final edits, and download.' : 'The project owner will merge and finalize.'}</span>{canMerge && <Button size="sm" onClick={merge} loading={busy}>Merge answers</Button>}</div>
      )}
      {!allSubmitted && prog.total > 0 && !project.isCompleted && !writerMode && (
        <div className="callout mb-3 small">{prog.total - prog.done} of {prog.total} answers still open. Approval unlocks once every answer is submitted.</div>
      )}
      {project.reviewStatus === 'pending' && (
        <div className="callout callout-gold mb-3 row-between"><span>Sent for review{project.reviewerName ? ` to ${project.reviewerName}` : ''} {project.reviewSentAt && `on ${formatDateTime(project.reviewSentAt)}`}. Waiting for a response.</span><CopyButton text={`${window.location.origin}/review/${project.reviewToken}`} label="Copy review link" /></div>
      )}
      {project.reviewStatus === 'approved' && (
        <div className="callout callout-green mb-3"><strong>Approved{project.reviewerName ? ` by ${project.reviewerName}` : ''}</strong>{project.reviewRespondedAt && ` on ${formatDateTime(project.reviewRespondedAt)}`}.{project.reviewComments && <div className="mt-1 pre-wrap">{project.reviewComments}</div>}</div>
      )}
      {project.reviewStatus === 'changes' && (
        <div className="callout callout-danger mb-3"><strong>Changes requested{project.reviewerName ? ` by ${project.reviewerName}` : ''}:</strong> <span className="pre-wrap">{project.reviewComments}</span>{(project.reviewComments2 || []).filter(n => !n.questionId && !n.resolved).map(n => <div key={n.id} className="mt-1 small">• {n.body}</div>)}{(project.reviewComments2 || []).some(n => n.questionId && !n.resolved) && <div className="tiny mt-1">Open the questions marked with reviewer notes below.</div>}</div>
      )}
      {!writerMode && project.status === 'rejected' && !project.reviewToken && decidedApproval?.comments && (
        <div className="callout callout-danger mb-3"><strong>Changes requested by {displayName(decidedApproval.approver)}:</strong> {decidedApproval.comments}</div>
      )}
      {!writerMode && project.status === 'pending_approval' && !project.reviewToken && currentApproval && (
        <div className="callout callout-gold mb-3">
          Waiting on {displayName(currentApproval.approver)} to approve. Requested {formatDateTime(currentApproval.requestedAt)}.
          {queuedApproval && <> Then it goes to {displayName(queuedApproval.approver)} for the second and final approval.</>}
          {!queuedApproval && currentApproval.level > 1 && <> This is the second and final approval.</>}
        </div>
      )}

      <div className="project-overview mb-3">
        <div className="project-overview-side">
        <Card className="stat"><div className="stat-label">Progress</div><div className="row mt-1"><div className="grow"><Progress value={prog.pct} /></div><span className="small strong">{prog.pct}%</span></div><div className="stat-sub">{prog.done} of {prog.total} answers {writerMode ? 'written' : 'submitted'}</div></Card>
        <Card className="stat">
          <div className="row-between"><div className="stat-label">Your angle for this grant</div>{canManage && !project.isCompleted && <Button variant="secondary" size="sm" onClick={openEdit}>{project.details?.themeAngle ? 'Edit' : 'Add'}</Button>}</div>
          <div className="small mt-1 pre-wrap">{project.details?.themeAngle || <span className="faint">Nothing yet. This is required: write what this proposal is arguing and every drafted answer will follow it.</span>}</div>
          {project.details?.possiblePartnership && <div className="small muted mt-1">Possible partnership: {project.details.possiblePartnership}</div>}
        </Card>
        </div>
        <Card className="stat"><div className="stat-label">Description</div><div className="small mt-1 pre-wrap">{project.description || <span className="faint">No description</span>}</div></Card>
      </div>

      <AnswerSummary projectId={id} onOpenKickoff={() => setTab('kickoff')} />

      <Tabs tabs={tabs} active={tab} onChange={setTab} />

      {tab === 'questions' && (
        <div>
          <div className="row-between mb-2">
            <span className="small muted">{writerMode ? 'Click a question to write its answer. Answers save when you click Save.' : 'Click a question to read or write its answer.'}</span>
            {canManage && !project.isCompleted && <Button size="sm" onClick={() => setAddOpen(true)}>+ Add question</Button>}
          </div>
          {project.questions.length === 0 ? (
            <Card><EmptyState icon="✎" title="No questions yet" action={canManage && <Button size="sm" onClick={() => setAddOpen(true)}>Add the first question</Button>}>Add the questions from the funder's application so teammates can start writing.</EmptyState></Card>
          ) : project.questions.map((q, i) => <React.Fragment key={q.id}>{q.section && (i === 0 || project.questions[i - 1].section !== q.section) && <div className="q-section-head"><span>{q.section}</span>{canManage && !writerMode && !project.isCompleted && <Select className="select-xs q-section-assign" value="" onChange={e => assignSection(q.section, e.target.value)} aria-label="Assign every question in this section"><option value="">Assign all in section…</option>{users.map(u => <option key={u.id} value={u.id}>{displayName(u)}</option>)}</Select>}</div>}<QuestionRow q={q} project={project} users={users} canManage={canManage && !project.isCompleted} isAdmin={isAdmin} me={user} onChanged={load} writerMode={writerMode} reviewNotes={(project.reviewComments2 || []).filter(n => n.questionId === q.id)} onResolveNote={resolveNote} initiallyOpen={params.get('open') === q.id} /></React.Fragment>)}
        </div>
      )}

      {tab === 'narrative' && (
        <Card>
          <div className="card-header">
            <div><h3>Merged narrative</h3><div className="tiny muted">{project.narrative ? `Merged ${formatDateTime(project.narrative.updatedAt || project.narrative.createdAt)}. Only the owner or an admin edits from here.` : 'Every answer, in question order, as one document.'}</div></div>
            <div className="row wrap">
              {prog.total > 0 && <Button variant="secondary" size="sm" onClick={() => exportDoc('pdf')}>{project.kind === 'rfp' ? 'Download proposal PDF' : 'Download PDF'}</Button>}
              {prog.total > 0 && <Button variant="secondary" size="sm" onClick={() => exportDoc('docx')}>Download Word</Button>}
              {project.narrative && <CopyButton text={project.narrative.content} label="Copy text" />}
              {canMerge && <Button size="sm" onClick={merge} loading={busy} disabled={prog.total === 0 || !allSubmitted} title={allSubmitted ? '' : 'Every answer must be submitted first'}>{project.narrative ? 'Re-merge' : 'Merge answers'}</Button>}
            </div>
          </div>
          <div className="card-body">
            {!allSubmitted && prog.total > 0 && !project.narrative && <div className="callout callout-gold mb-2 small">{prog.total - prog.done} answer{prog.total - prog.done === 1 ? ' is' : 's are'} not submitted yet. Merge unlocks when everything is in.</div>}
            {project.narrative && narrativeEdit === null && (
              <div className="row-between mb-2">
                <span className="small muted">{has('narrative_editing') ? (canEditNarrative ? 'Edit this as one document. Every save keeps the previous version.' : 'Only the project owner or an admin can edit the merged narrative.') : <>{FEATURE_COPY.narrative_editing.title} is a Premium feature. {isAdmin ? <Link to="/app/settings#plan">See plans</Link> : 'Ask an admin to upgrade.'}</>}</span>
                <div className="row">
                  {narrativeVersions.length > 0 && <Button variant="ghost" size="sm" onClick={() => setShowNarrativeHistory(h => !h)}>{showNarrativeHistory ? 'Hide history' : `History (${narrativeVersions.length})`}</Button>}
                  {canEditNarrative && <Button variant="accent" size="sm" onClick={() => setNarrativeEdit(project.narrative.content)}>Edit narrative</Button>}
                </div>
              </div>
            )}
            {showNarrativeHistory && narrativeEdit === null && narrativeVersions.length > 0 && (
              <div className="table-wrap mb-3"><table className="table"><tbody>{narrativeVersions.map(v => (
                <tr key={v.id}><td><span className="badge badge-navy">v{v.versionNumber}</span></td><td className="small">{v.note || 'Edited'}</td><td className="small muted">{formatDateTime(v.createdAt)} · {displayName(v.createdBy)}</td><td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}><Button variant="ghost" size="sm" onClick={() => setViewVersion(v)}>View</Button>{canEditNarrative && <Button variant="secondary" size="sm" onClick={() => restoreVersion(v)}>Restore</Button>}</td></tr>
              ))}</tbody></table></div>
            )}
            {narrativeEdit !== null ? (
              <div>
                <Textarea className="narrative-editor" value={narrativeEdit} onChange={e => setNarrativeEdit(e.target.value)} />
                <div className="count-hint">{narrativeEdit.trim().split(/\s+/).filter(Boolean).length} words</div>
                <div className="form-actions"><Button variant="secondary" onClick={() => setNarrativeEdit(null)} disabled={busy}>Cancel</Button><Button onClick={saveNarrative} loading={busy} disabled={narrativeEdit === project.narrative.content}>Save narrative</Button></div>
              </div>
            ) : project.narrative ? <div className="pre-wrap" style={{ lineHeight: 1.7 }}>{project.narrative.content}</div> : <EmptyState icon="▤" title="Nothing merged yet">{writerMode ? 'Merge your answers into one document, then edit, finalize, and download.' : 'After approval, the project owner merges the answers here, edits the narrative as one document, and downloads it.'}</EmptyState>}
          </div>
        </Card>
      )}

      {tab === 'kickoff' && <Kickoff project={project} canManage={canManage} />}

      {tab === 'compliance' && (
        <Card>
          <div className="card-header"><h3>Limit check</h3><span className="small muted">{project.questions.filter(q => limitCheck(q.answer, q.maxLimit, q.limitUnit).over).length} over limit</span></div>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Question</th><th>Limit</th><th>Current</th><th>Status</th></tr></thead>
            <tbody>
              {project.questions.map(q => { const c = limitCheck(q.answer, q.maxLimit, q.limitUnit); return (
                <tr key={q.id}><td className="strong" style={{ color: 'var(--navy)', maxWidth: 420 }}>{q.text}</td><td>{c.limit ? `${c.limit} ${c.unit}` : <span className="faint">none</span>}</td><td>{c.count} {c.unit}</td><td>{!q.answer ? <Badge tone="gray">No answer</Badge> : c.over ? <Badge tone="danger">Over by {c.count - c.limit}</Badge> : <Badge tone="green">Within limit</Badge>}</td></tr>
              ); })}
            </tbody>
          </table></div>
        </Card>
      )}

      {tab === 'approvals' && (
        <Card>
          <div className="card-header"><h3>Approval history</h3></div>
          {!project.approvalRequests?.length ? <EmptyState icon="✓" title="No approval requests yet">When the proposal is ready, request approval from an approver on your team.</EmptyState> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Requested</th><th>By</th><th>Approver</th><th>Level</th><th>Outcome</th><th>Comments</th></tr></thead>
              <tbody>{project.approvalRequests.map(a => (
                <tr key={a.id}><td>{formatDateTime(a.requestedAt)}</td><td>{displayName(a.requestedBy)}</td><td>{displayName(a.approver)}</td><td className="small muted">{a.level > 1 ? 'Second' : 'First'}</td><td><Badge tone={a.status === 'approved' ? 'green' : a.status === 'rejected' ? 'danger' : a.status === 'pending' ? 'gold' : 'gray'}>{a.status === 'waiting' ? 'queued' : a.status}</Badge></td><td className="small">{a.comments || '—'}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </Card>
      )}

      {tab === 'reviews' && (
        <Card>
          <div className="card-header"><h3>AI reviews</h3><Button size="sm" to={`/app/ai-review?project=${id}`}>Run a new review</Button></div>
          {reviews.length === 0 ? <EmptyState icon="✦" title="No reviews yet">Point the AI reviewer at the funder's website to get strengths, weaknesses, and recommendations.</EmptyState> : (
            <div className="table-wrap"><table className="table"><tbody>{reviews.map(r => (
              <tr key={r.id} className="clickable" onClick={() => navigate(`/app/ai-review/${r.id}`)}><td><div className="strong" style={{ color: 'var(--navy)' }}>{formatDateTime(r.reviewedAt)}</div><div className="tiny muted">by {displayName(r.reviewedBy)}</div></td><td className="small muted truncate" style={{ maxWidth: 360 }}>{r.grantWebsite}</td></tr>
            ))}</tbody></table></div>
          )}
        </Card>
      )}

      {tab === 'versions' && (
        <Card>
          <div className="card-header"><h3>Change history</h3><span className="small muted">A snapshot is saved each time project details change.</span></div>
          {versions.length === 0 ? <EmptyState icon="◷" title="No history yet" /> : (
            <div className="table-wrap"><table className="table"><tbody>{versions.map(v => (
              <tr key={v.id}><td><span className="badge badge-navy">v{v.versionNumber}</span></td><td>{formatDateTime(v.createdAt)}</td><td>{displayName(v.createdBy)}</td><td style={{ textAlign: 'right' }}><Button variant="ghost" size="sm" onClick={() => setSnapshot(v)}>View</Button></td></tr>
            ))}</tbody></table></div>
          )}
        </Card>
      )}

      <Modal open={editOpen} onClose={() => setEditOpen(false)} title="Edit project details" footer={<><Button variant="secondary" onClick={() => setEditOpen(false)}>Cancel</Button><Button onClick={saveEdit} loading={busy}>Save changes</Button></>}>
        {canRfp && <Field label="What are you responding to?" hint={edit.kind === 'rfp' ? 'Downloads as a presentable document: cover page, contents page, numbered sections.' : 'Downloads as the plain document a program officer expects.'}>
          <Select value={edit.kind || 'grant'} onChange={e => setEdit({ ...edit, kind: e.target.value })}>
            <option value="grant">A grant application</option>
            <option value="rfp">An RFP or solicitation</option>
          </Select>
        </Field>}
        <Field label="Project name"><Input value={edit.name || ''} onChange={e => setEdit({ ...edit, name: e.target.value })} /></Field>
        <Field label="Description"><Textarea rows={3} value={edit.description || ''} onChange={e => setEdit({ ...edit, description: e.target.value })} /></Field>
        <div className="grid-2">
          <Field label="Due date"><Input type="date" value={edit.deadlineDate || ''} onChange={e => setEdit({ ...edit, deadlineDate: e.target.value })} /></Field>
          <Field label="Possible partnership"><Input value={edit.possiblePartnership || ''} onChange={e => setEdit({ ...edit, possiblePartnership: e.target.value })} /></Field>
        </div>
        <Field label="Your angle for this grant" error={angleErr} hint="Required. What is this proposal arguing? Themes, the story you want told, what this funder cares about, anything you are already thinking. Every answer Merge drafts for this grant follows what you write here, so the application reads as one argument instead of a set of separate replies.">
          <Textarea rows={8} value={edit.themeAngle || ''} onChange={e => { setEdit({ ...edit, themeAngle: e.target.value }); if (angleErr) setAngleErr(''); }} placeholder="e.g. This is about keeping the after-school programme open through the move. The funder gives to capacity, not programmes, so lead with the staffing we already have and the six sites we run, and treat the move as the reason the capacity matters." />
        </Field>
      </Modal>

      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add a question" footer={<><Button variant="secondary" onClick={() => setAddOpen(false)}>Cancel</Button><Button onClick={addQuestion} loading={busy} disabled={!newQ.text.trim()}>Add question</Button></>}>
        <Field label={newQ.type === 'upload' ? 'Document to upload' : 'Question'}><Textarea rows={3} value={newQ.text} onChange={e => setNewQ({ ...newQ, text: e.target.value })} autoFocus placeholder={newQ.type === 'upload' ? 'e.g. IRS determination letter' : newQ.type === 'number' ? 'e.g. Total amount requested' : ''} /></Field>
        <div className="grid-2">
          <Field label="Type"><Select value={newQ.type} onChange={e => setNewQ({ ...newQ, type: e.target.value })}><option value="text">Written answer</option><option value="number">A number</option><option value="upload">Upload a file</option></Select></Field>
          <Field label="Section" hint="Optional"><Select value={newQ.section} onChange={e => setNewQ({ ...newQ, section: e.target.value })}><option value="">None</option>{[...new Set(project.questions.map(x => x.section).filter(Boolean))].map(sec => <option key={sec} value={sec}>{sec}</option>)}</Select></Field>
          {!writerMode && <Field label="Assign to"><Select value={newQ.assignedToId} onChange={e => setNewQ({ ...newQ, assignedToId: e.target.value })}><option value="">Unassigned</option>{users.map(u => <option key={u.id} value={u.id}>{displayName(u)}</option>)}</Select></Field>}
          {newQ.type === 'number' && <Field label="What the number is" hint="Only changes how it reads back.">
            <Select value={newQ.numberUnit} onChange={e => setNewQ({ ...newQ, numberUnit: e.target.value })}>
              {Object.entries(NUMBER_UNITS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </Select>
          </Field>}
          {newQ.type === 'text' && <Field label="Limit"><div className="row"><Input type="number" min="0" value={newQ.maxLimit} onChange={e => setNewQ({ ...newQ, maxLimit: e.target.value })} placeholder="None" /><Select value={newQ.limitUnit} onChange={e => setNewQ({ ...newQ, limitUnit: e.target.value })}><option value="words">words</option><option value="characters">characters</option></Select></div></Field>}
        </div>
      </Modal>

      <Modal open={approvalOpen} onClose={() => setApprovalOpen(false)} title="Request approval" footer={<><Button variant="secondary" onClick={() => setApprovalOpen(false)}>Cancel</Button><Button variant="accent" onClick={requestApproval} loading={busy} disabled={!approverId}>Send request</Button></>}>
        {approvers.length === 0 ? (
          <div className="callout callout-gold">Nobody on your team has the <strong>approver</strong> role yet. {isAdmin ? <>Assign one on the <Link to="/app/team">Team</Link> page.</> : 'Ask an admin to assign one.'}</div>
        ) : (
          <>
            {!allSubmitted && <div className="callout callout-gold mb-2 small">Not every answer is submitted yet. The approver will see the proposal as it is now.</div>}
            <Field label="Approver" hint={secondApproverId ? 'They read it first.' : undefined}><Select value={approverId} onChange={e => { setApproverId(e.target.value); if (e.target.value === secondApproverId) setSecondApproverId(''); }}>{approvers.map(u => <option key={u.id} value={u.id}>{displayName(u)}</option>)}</Select></Field>
            {/* Two levels is a choice per grant, not a workspace rule: a small letter of interest
                does not need the executive director, and a six-figure application does. */}
            <Field label="Second approver" hint="Optional. They only see it once the first approver has signed off, and theirs is the final word.">
              <Select value={secondApproverId} onChange={e => setSecondApproverId(e.target.value)} disabled={approvers.length < 2}>
                <option value="">No second approval needed</option>
                {approvers.filter(u => u.id !== approverId).map(u => <option key={u.id} value={u.id}>{displayName(u)}</option>)}
              </Select>
            </Field>
            {approvers.length < 2 && <div className="tiny muted">A second level needs another person with the approver role on your team.</div>}
          </>
        )}
      </Modal>

      <Modal open={Boolean(viewVersion)} onClose={() => setViewVersion(null)} title={viewVersion ? `Narrative version ${viewVersion.versionNumber}` : ''} size="lg" footer={viewVersion && canEditNarrative && <Button onClick={() => { const v = viewVersion; setViewVersion(null); restoreVersion(v); }}>Restore this version</Button>}>
        {viewVersion && <div className="pre-wrap" style={{ lineHeight: 1.7 }}>{viewVersion.content}</div>}
      </Modal>

      <Modal open={reviewOpen} onClose={() => setReviewOpen(false)} title="Send for review" footer={reviewResult ? <Button onClick={() => setReviewOpen(false)}>Done</Button> : <><Button variant="secondary" onClick={() => setReviewOpen(false)}>Cancel</Button><Button variant="accent" onClick={sendForReview} loading={busy}>Create review link</Button></>}>
        {reviewResult ? (
          <div>
            <div className="form-success">{reviewResult.emailed ? `Emailed to ${reviewResult.reviewerEmail}.` : 'Review link created.'}</div>
            <p className="small muted">Anyone with this link can read the proposal and approve it or send it back with notes. No account needed.</p>
            <div className="callout row-between"><code className="truncate" style={{ maxWidth: 360 }}>{reviewResult.link}</code><CopyButton text={reviewResult.link} /></div>
          </div>
        ) : (
          <>
            <p className="small muted">Share the proposal with your executive director, a board member, or anyone who signs off. They'll get a read-only page with Approve and Request changes buttons.</p>
            {!allSubmitted && prog.total > 0 && <div className="callout callout-gold mb-2 small">Not every answer is written yet. The reviewer will see the proposal as it is now.</div>}
            <div className="grid-2">
              <Field label="Reviewer name"><Input value={reviewForm.reviewerName} onChange={e => setReviewForm({ ...reviewForm, reviewerName: e.target.value })} /></Field>
              <Field label="Reviewer email" hint="Optional. We'll email the link if email is set up."><Input type="email" value={reviewForm.reviewerEmail} onChange={e => setReviewForm({ ...reviewForm, reviewerEmail: e.target.value })} /></Field>
            </div>
            <Field label="Message"><Textarea rows={3} value={reviewForm.message} onChange={e => setReviewForm({ ...reviewForm, message: e.target.value })} placeholder="Anything they should focus on?" /></Field>
          </>
        )}
      </Modal>

      <NotesDrawer projectId={id} initialNotes={project.notes} open={notesOpen} onClose={() => setNotesOpen(false)} canEdit={canManage || user.role === 'editor'} />
      {!notesOpen && <button className="notes-toggle" onClick={() => setNotesOpen(true)}>Notes</button>}

      <Modal open={Boolean(snapshot)} onClose={() => setSnapshot(null)} title={snapshot ? `Version ${snapshot.versionNumber}` : ''} size="lg">
        {snapshot && (
          <div className="stack">
            <div><span className="label">Name</span><div>{snapshot.snapshot.name}</div></div>
            <div><span className="label">Description</span><div className="pre-wrap">{snapshot.snapshot.description || <span className="faint">None</span>}</div></div>
            <div><span className="label">Due date</span><div>{snapshot.snapshot.deadlineDate ? formatDate(snapshot.snapshot.deadlineDate) : <span className="faint">None</span>}</div></div>
            <div><span className="label">Details</span><pre className="callout pre-wrap" style={{ margin: 0 }}>{JSON.stringify(snapshot.snapshot.details || {}, null, 2)}</pre></div>
          </div>
        )}
      </Modal>
    </div>
  );
}

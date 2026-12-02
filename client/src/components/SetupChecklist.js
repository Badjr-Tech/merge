import React from 'react';
import { Link } from 'react-router-dom';
import { Check } from 'lucide-react';
import { Button, Card, Progress } from './ui';

// What a new workspace should do first, measured from what it has actually done.
//
// Every step is checked against real data on the server, so this is not a tour that can be
// clicked through without the work happening, and not a banner that hides itself after a week
// whether or not anyone got started. It appears while a step is outstanding and goes away for
// good once they are all done.
//
// The organization profile comes first on purpose. It is the step people skip, and it is the one
// that decides whether every answer Merge drafts afterwards sounds like them or like nobody.
function steps(setup) {
  const writer = setup.kind === 'writer';
  return [
    {
      key: 'profile',
      done: setup.profile,
      title: 'Tell Merge about your organization',
      body: 'Paste your website address and Merge reads it to draft your mission, programs, who you serve and your impact. Correct what it got wrong, add the numbers you can back up, and every answer it writes from then on uses your real details instead of generic filler.',
      to: '/app/organization',
      cta: 'Fill in the profile',
      minutes: '5 minutes, once',
    },
    {
      key: 'project',
      done: setup.project,
      title: 'Create your first project',
      body: "A project is one application. Paste the funder's whole question list in at once: Merge splits it into separate questions and picks up the word limits as it goes, so you are not retyping any of it.",
      to: '/app/projects/new',
      cta: 'Create a project',
      minutes: '2 minutes',
    },
    {
      key: 'answer',
      done: setup.answer,
      title: 'Write your first answer',
      body: 'Open a question and write. The limit is counted as you type, and Ask Merge will draft one for you from your profile if you would rather start from something than from nothing.',
      to: '/app/projects',
      cta: 'Open a project',
      minutes: '10 minutes',
    },
    writer
      ? {
        key: 'file',
        done: setup.file,
        title: 'Put your documents in the file cabinet',
        body: 'Your 501(c)(3) letter, budgets, boilerplate, past applications. Once they are here you attach them to an application instead of hunting through email for them, and past applications feed the answer bank.',
        to: '/app/files',
        cta: 'Open the file cabinet',
        minutes: '5 minutes',
      }
      : {
        key: 'team',
        done: setup.team,
        title: 'Invite the people who write with you',
        body: 'Once they are in you assign each question to a person, everyone sees their own list, and the whole proposal goes through approval in one read before it is submitted.',
        to: '/app/team',
        cta: 'Invite teammates',
        minutes: '1 minute',
      },
  ];
}

export default function SetupChecklist({ setup }) {
  if (!setup || setup.done) return null;
  const list = steps(setup);
  const doneCount = list.filter(s => s.done).length;
  // The first thing still outstanding. Everything else stays readable but out of the way, so
  // there is one obvious thing to do rather than four competing ones.
  const nextKey = (list.find(s => !s.done) || {}).key;

  return (
    <Card pad className="mb-3">
      <div className="card-header">
        <h3 className="mb-0">Getting started</h3>
        <span className="tiny muted">{doneCount} of {list.length} done</span>
      </div>
      <Progress value={Math.round((doneCount / list.length) * 100)} />
      <div className="stack mt-3">
        {list.map((s, i) => {
          const isNext = s.key === nextKey;
          return (
            <div key={s.key} className="row" style={{ alignItems: 'flex-start', gap: 12, opacity: s.done ? 0.55 : 1 }}>
              <div aria-hidden="true" style={{
                flex: '0 0 26px', height: 26, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 13, fontWeight: 600, marginTop: 2,
                background: s.done ? 'var(--green, #2f7d53)' : isNext ? 'var(--navy, #1f2a4a)' : 'var(--line, #e6e6e9)',
                color: s.done || isNext ? '#fff' : 'var(--ink, #1f1f23)',
              }}>
                {s.done ? <Check size={14} strokeWidth={3} /> : i + 1}
              </div>
              <div className="grow">
                <div className="row wrap" style={{ gap: 8 }}>
                  <span className="strong" style={{ textDecoration: s.done ? 'line-through' : 'none' }}>{s.title}</span>
                  {!s.done && <span className="tiny faint">{s.minutes}</span>}
                </div>
                {!s.done && <p className="small muted mt-1 mb-0">{s.body}</p>}
                {!s.done && (
                  <div className="mt-2">
                    <Button to={s.to} size="sm" variant={isNext ? 'primary' : 'secondary'}>{s.cta}</Button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <p className="tiny faint mt-3 mb-0">This list disappears once you have done all four. Stuck on any of it? <Link to="/app/support">Ask us</Link>.</p>
    </Card>
  );
}

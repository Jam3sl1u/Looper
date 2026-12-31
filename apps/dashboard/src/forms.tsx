import { approvalName, approvalText, remedyName, shortRef, unitOf } from '@reviewloop/api-client';
import type { JobApproval, JobDetails, JobQuestion } from '@reviewloop/contracts';
import type { JSX } from 'preact';
import { Choice, Form } from './parts.js';
import { client } from './session.js';

export const QuestionForm = ({
  job,
  question,
}: {
  readonly job: string;
  readonly question: JobQuestion;
}): JSX.Element => (
  <Form
    title={question.question}
    onSend={(value) => {
      const [choiceId, text] = [value('choice'), value('text')];
      if (!choiceId && !text) throw new Error('Choose or write an answer.');
      return client.answer(job, question.id, {
        ...(choiceId && { choiceId }),
        ...(text && { text }),
      });
    }}
  >
    <p>{question.whyItMatters}</p>
    {question.context && <p>{question.context}</p>}
    {question.choices.map(({ id, label, consequence }) => (
      <Choice key={id} name="choice" value={id}>
        <strong>{label}</strong>
        {id === question.recommendedChoiceId && ' (recommended)'} {consequence}
      </Choice>
    ))}
    <label>
      Another answer, or more about it
      <textarea name="text" rows={2} maxLength={10_000} />
    </label>
    <button>Answer</button>
  </Form>
);

export const ApprovalForm = ({
  job,
  approval,
}: {
  readonly job: string;
  readonly approval: JobApproval;
}): JSX.Element => (
  <Form
    title={`${approvalName(approval)}?`}
    onSend={(value, button) => {
      const decision = button === 'GRANT' ? 'GRANT' : 'DENY';
      const reason = value('reason');
      if (decision === 'GRANT' && approval.kind === 'WAIVER' && !reason) {
        throw new Error('Say why this is acceptable.');
      }
      const { subjectHash } = approval;
      return client.decide(job, approval.id, { decision, subjectHash, ...(reason && { reason }) });
    }}
  >
    <pre tabIndex={0}>{approvalText(approval)}</pre>
    <label>
      Reason
      <input name="reason" maxLength={2000} autocomplete="off" />
    </label>
    <button value="GRANT">Allow</button>{' '}
    <button value="DENY" class="plain">
      Refuse
    </button>
  </Form>
);

export const ResumeForm = ({ job }: { readonly job: JobDetails }): JSX.Element => (
  <Form
    title="Continue"
    onSend={(value) => {
      const option = job.remedies.find(({ kind }) => kind === value('kind'));
      if (!option) throw new Error('Choose how to go on.');
      const text = value('text');
      const { kind, limit, needsGuidance } = option;
      if (kind === 'RAISE_LIMIT') {
        if (!limit) throw new Error('This limit cannot be changed.');
        const number = Number(text) * unitOf(limit);
        if (!Number.isInteger(number) || number <= limit.value) {
          throw new Error(`Write a number above ${limit.value / unitOf(limit)}.`);
        }
        return client.resume(job.id, { remedy: { kind, limit: limit.name, value: number } });
      }
      if (needsGuidance && !text) throw new Error('Write advice for the model.');
      return client.resume(job.id, {
        remedy: { kind, ...(kind === 'RETRY' && text && { guidance: text }) },
      });
    }}
  >
    {job.remedies.map((option, index) => (
      <Choice key={option.kind} name="kind" value={option.kind} checked={index === 0}>
        {remedyName(option)}
      </Choice>
    ))}
    {job.remedies.some(({ needsGuidance, limit }) => needsGuidance || limit) && (
      <label>
        {job.remedies.some(({ limit }) => limit) ? 'New limit, or advice' : 'Advice for the model'}
        <input name="text" maxLength={10_000} autocomplete="off" />
      </label>
    )}
    <button>Continue</button>
  </Form>
);

export const ApplyForm = ({ job }: { readonly job: JobDetails }): JSX.Element => {
  const own = shortRef(job.sourceRef);
  return (
    <Form
      title="Apply the result"
      onSend={(value) => {
        const isOwn = value('target') === 'own';
        const branch = value('branch');
        if (!isOwn && !branch) throw new Error('Which branch?');
        return client.apply(job.id, {
          mode: isOwn ? 'fast-forward' : 'cherry-pick',
          targetRef: isOwn ? job.sourceRef : `refs/heads/${branch}`,
          confirm: true,
        });
      }}
    >
      <p>
        In <code>{job.repositoryPath}</code>. Your files change too, if the branch is checked out.
        Nothing is pushed.
      </p>
      <Choice name="target" value="own" checked>
        Move <strong>{own}</strong> to the reviewed result
      </Choice>
      <Choice name="target" value="other">
        Add the fixes to another branch. That combination was not reviewed
      </Choice>
      <label>
        Other branch
        <input name="branch" autocomplete="off" spellcheck={false} />
      </label>
      <button>Apply</button>
    </Form>
  );
};

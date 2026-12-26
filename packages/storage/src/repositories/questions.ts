import { Answer } from '@reviewloop/contracts';
import { QuestionRecord, type QuestionRepository, StorageError } from '@reviewloop/core/ports';
import type { Db } from '../db.js';
import { decode, decodeOptional, requireTx, withFlags } from '../rows.js';

export function createQuestionRepository(db: Db): QuestionRepository {
  const insert = db.prepare(
    `INSERT INTO questions (id, job_id, attempt_id, finding_id, topic_key, blocking, status,
       question_json, created_at)
     VALUES (@id, @jobId, @attemptId, @findingId, @topicKey, @blocking, 'OPEN', @question,
       @createdAt)
     RETURNING *`,
  );
  const byId = db.prepare('SELECT * FROM questions WHERE id = ?');
  const byJob = db.prepare('SELECT * FROM questions WHERE job_id = ? ORDER BY created_at, id');
  const answerOf = db.prepare('SELECT * FROM answers WHERE question_id = ?');
  const close = db.prepare(
    "UPDATE questions SET status = 'ANSWERED' WHERE id = ? AND status = 'OPEN' RETURNING *",
  );
  const withdraw = db.prepare(
    "UPDATE questions SET status = 'WITHDRAWN' WHERE id = ? AND status = 'OPEN'",
  );
  const insertAnswer = db.prepare(
    `INSERT INTO answers (id, question_id, choice_id, text, actor, client, created_at)
     VALUES (@id, @questionId, @choiceId, @text, @actor, @client, @createdAt)`,
  );
  const toQuestion = (row: unknown): QuestionRecord => {
    const { id } = row as { id: string };
    const answer = decodeOptional(Answer, answerOf.get(id), 'answers') ?? null;
    return decode(
      QuestionRecord,
      { ...(withFlags(row, 'blocking') as object), answer },
      'questions',
    );
  };
  return {
    insert: (question) =>
      toQuestion(
        insert.get({
          ...question,
          blocking: Number(question.blocking),
          question: JSON.stringify(question.question),
        }),
      ),
    get(id) {
      const row = byId.get(id);
      return row === undefined ? undefined : toQuestion(row);
    },
    listByJob: (jobId) => byJob.all(jobId).map(toQuestion),
    withdraw(id) {
      if (withdraw.run(id).changes === 0) {
        throw new StorageError('VERSION_CONFLICT', `question ${id} is not open`);
      }
    },
    answer(answer) {
      requireTx(db, 'questions.answer');
      const row = close.get(answer.questionId);
      if (row === undefined) {
        const known = byId.get(answer.questionId) !== undefined;
        throw known
          ? new StorageError('VERSION_CONFLICT', `question ${answer.questionId} is not open`)
          : new StorageError('NOT_FOUND', `no question ${answer.questionId}`);
      }
      insertAnswer.run(answer);
      return toQuestion(row);
    },
  };
}

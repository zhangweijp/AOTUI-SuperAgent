import { randomUUID } from 'node:crypto';
import { conflict, id, invalid, json } from './validation.mjs';

function active(db, agentId) {
  const row = db
    .prepare(
      'SELECT c.* FROM checkpoints c JOIN sessions s ON s.activeCheckpointId=c.checkpointId WHERE s.agentId=?',
    )
    .get(id(agentId));
  return row ? { ...row, messages: JSON.parse(row.messages) } : null;
}

export function checkpointMethods({ read, write }) {
  return {
    getActiveCheckpoint(agentId) {
      return read((db) => active(db, agentId));
    },
    commitCheckpoint({
      agentId,
      sessionId,
      expectedPublicationSeq,
      coveredThroughSeq,
      messages,
      baseCheckpointId = null,
      requestId = null,
      controlRevision,
      profileRevision,
    }) {
      if (
        !Number.isSafeInteger(expectedPublicationSeq) ||
        !Number.isSafeInteger(coveredThroughSeq) ||
        coveredThroughSeq < 1 ||
        coveredThroughSeq > expectedPublicationSeq ||
        !Array.isArray(messages) ||
        !messages.length
      )
        invalid('Invalid cognitive checkpoint range.');
      const body = json(messages, 512 * 1024);
      const pairs = new Map();
      for (const message of messages) {
        if (
          !['assistant', 'user', 'system', 'tool'].includes(message?.role) ||
          !(typeof message.content === 'string' || Array.isArray(message.content))
        )
          invalid('Invalid checkpoint message.');
        if (pairs.size && message.role !== 'tool') invalid('A checkpoint cannot split a Tool exchange.');
        if (message.role === 'tool' && !Array.isArray(message.content))
          invalid('Invalid checkpoint Tool result group.');
        if (Array.isArray(message.content))
          for (const part of message.content) {
            if (part.type === 'tool-call') {
              if (message.role !== 'assistant' || !part.toolName || !part.toolCallId || pairs.has(part.toolCallId))
                invalid('Invalid checkpoint Tool call.');
              pairs.set(part.toolCallId, part.toolName);
            }
            if (part.type === 'tool-result') {
              if (message.role !== 'tool' || pairs.get(part.toolCallId) !== part.toolName)
                invalid('Invalid checkpoint Tool result pairing.');
              pairs.delete(part.toolCallId);
            }
          }
      }
      if (pairs.size) invalid('An unresolved Tool exchange cannot be checkpointed.');
      return write((db) => {
        const s = db
          .prepare(
            'SELECT s.*,a.controlRevision,a.enabled,p.revision AS profileRevision FROM sessions s JOIN agents a USING(agentId) JOIN modelProfiles p ON p.profileId=a.modelProfileId WHERE s.agentId=? AND s.sessionId=?',
          )
          .get(id(agentId), id(sessionId));
        if (
          !s?.enabled ||
          s.publicationSeq !== expectedPublicationSeq ||
          s.activeCheckpointId !== baseCheckpointId ||
          (controlRevision !== undefined && s.controlRevision !== controlRevision) ||
          (profileRevision !== undefined && s.profileRevision !== profileRevision)
        )
          conflict('Checkpoint source or effective pointer changed.');
        if (requestId !== null) {
          const r = db.prepare('SELECT * FROM modelRequests WHERE requestId=?').get(id(requestId));
          if (
            !r ||
            r.sessionId !== sessionId ||
            r.controlRevision !== s.controlRevision ||
            r.profileRevision !== s.profileRevision ||
            r.checkpointId !== baseCheckpointId ||
            r.purpose !== 'compaction' ||
            r.status !== 'accepted'
          )
            conflict('No original accepted compaction request owns this checkpoint.');
        }
        if (
          db
            .prepare(
              `SELECT 1 FROM interactionUnits u JOIN operations o USING(requestId)
          WHERE u.sessionId=? AND u.publicationSeq<=? AND o.status IN('unknown','intended','armed','interrupted_before_arm') LIMIT 1`,
            )
            .get(sessionId, coveredThroughSeq)
        )
          conflict('The checkpoint prefix still protects an unresolved original operation.');
        const old = active(db, agentId);
        if (old && coveredThroughSeq <= old.coveredThroughSeq)
          conflict('A new checkpoint must advance its covered prefix.');
        const checkpointId = randomUUID();
        db.prepare('INSERT INTO checkpoints VALUES(?,?,?,?,?,?,?,?)').run(
          checkpointId,
          sessionId,
          baseCheckpointId,
          coveredThroughSeq,
          expectedPublicationSeq,
          s.controlRevision,
          Date.now(),
          body,
        );
        db.prepare('UPDATE sessions SET activeCheckpointId=? WHERE sessionId=?').run(checkpointId, sessionId);
        return active(db, agentId);
      });
    },
  };
}

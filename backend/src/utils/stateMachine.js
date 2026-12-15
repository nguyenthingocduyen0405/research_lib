import { Errors } from './errors.js';

/**
 * Rule R10: Explicit state machine for document processing lifecycle.
 * Strictly separated from user's reading status (UNREAD / READING / COMPLETED).
 */
export const PROCESSING_TRANSITIONS = Object.freeze({
  METADATA_ONLY: ['UPLOADING'],
  UPLOADING: ['PENDING', 'FAILED'],
  PENDING: ['PROCESSING', 'FAILED'],
  PROCESSING: ['READY', 'FAILED'],
  FAILED: ['PENDING', 'UPLOADING'],
  READY: ['UPLOADING'], // Only when uploading a new paper version
});

export const READING_STATUSES = Object.freeze(['UNREAD', 'READING', 'COMPLETED']);

export const RELATION_TYPES = Object.freeze([
  'CITES',
  'EXTENDS',
  'CONTRADICTS',
  'SURVEYS',
  'RELATED',
]);

export function assertProcessingTransition(from, to) {
  const allowed = PROCESSING_TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    throw Errors.invalidStateTransition(
      from,
      to,
      `Processing state transition ${from} -> ${to} is not permitted.`
    );
  }
}

export function assertReadingStatus(status) {
  if (!READING_STATUSES.includes(status)) {
    throw Errors.validation(
      `Invalid reading status "${status}". Allowed values: ${READING_STATUSES.join(', ')}.`
    );
  }
}

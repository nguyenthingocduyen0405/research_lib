export class AppError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const Errors = {
  validation: (message, details) => new AppError(400, 'VALIDATION', message, details),
  invalidPdf: (message = 'Uploaded file is not a valid PDF document.') =>
    new AppError(400, 'INVALID_PDF', message),
  fileTooLarge: (maxBytes) =>
    new AppError(
      413,
      'FILE_TOO_LARGE',
      `File exceeds the maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`
    ),
  unauthenticated: (message = 'Authentication is required.') =>
    new AppError(401, 'UNAUTHENTICATED', message),
  tokenExpired: () => new AppError(401, 'TOKEN_EXPIRED', 'Authentication token has expired.'),
  invalidCredentials: () =>
    new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.'),
  forbidden: (message = 'You do not have permission to access this resource.') =>
    new AppError(403, 'FORBIDDEN', message),
  notFound: (message = 'The requested resource was not found.') =>
    new AppError(404, 'NOT_FOUND', message),
  duplicateEmail: () =>
    new AppError(409, 'DUPLICATE_EMAIL', 'An account with this email already exists.'),
  duplicatePaper: (reason = 'This paper already exists in your library.') =>
    new AppError(409, 'DUPLICATE_PAPER', reason),
  quotaExceeded: (usedBytes, quotaBytes, fileBytes) =>
    new AppError(
      409,
      'QUOTA_EXCEEDED',
      `Storage quota exceeded (${usedBytes} + ${fileBytes} > ${quotaBytes} bytes).`,
      { usedBytes, quotaBytes, fileBytes }
    ),
  versionConflict: (currentVersion, serverResource) =>
    new AppError(
      409,
      'VERSION_CONFLICT',
      'This resource was modified by another session. Reload the latest version before saving.',
      { currentVersion, serverResource }
    ),
  invalidStateTransition: (from, to, message) =>
    new AppError(
      409,
      'INVALID_STATE_TRANSITION',
      message || `Transition from ${from} to ${to} is not allowed.`,
      { from, to }
    ),
  collectionCycle: () =>
    new AppError(
      409,
      'COLLECTION_CYCLE',
      'Cannot move a collection into itself or one of its descendants.'
    ),
  duplicateCollection: () =>
    new AppError(409, 'DUPLICATE_COLLECTION', 'A collection with this name already exists here.'),
  duplicateTag: () =>
    new AppError(409, 'DUPLICATE_TAG', 'A tag with this name already exists.'),
  duplicateRelation: () =>
    new AppError(409, 'DUPLICATE_RELATION', 'These papers are already linked.'),
  externalLookupFailed: (message) =>
    new AppError(502, 'EXTERNAL_LOOKUP_FAILED', message),
  llmDailyLimitExceeded: (details) =>
    new AppError(
      429,
      'LLM_DAILY_LIMIT_EXCEEDED',
      'Daily AI summary limit reached for this account. Cached summaries remain available.',
      details
    ),
  llmQuotaExhausted: (details) =>
    new AppError(
      429,
      'LLM_QUOTA_EXHAUSTED',
      'Gemini API quota or rate limit is temporarily exhausted. Please retry after cooldown.',
      details
    ),
  llmUnavailable: (message = 'AI summary service is temporarily unavailable.') =>
    new AppError(503, 'LLM_UNAVAILABLE', message),
};

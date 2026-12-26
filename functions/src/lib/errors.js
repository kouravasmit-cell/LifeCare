'use strict';

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

function sendError(res, error, correlationId) {
  if (error instanceof HttpError) {
    return res.status(error.status).json({
      error: {
        code: error.code,
        message: error.message,
        correlationId,
      },
    });
  }

  // Never leak stack traces, internal error messages, or PHI.
  console.error('Unhandled API error', {
    correlationId,
    name: error?.name,
    code: error?.code,
  });

  return res.status(500).json({
    error: {
      code: 'internal_error',
      message: 'An unexpected error occurred. Please try again later.',
      correlationId,
    },
  });
}

module.exports = {
  HttpError,
  sendError,
};

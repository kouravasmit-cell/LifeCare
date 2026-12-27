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

  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: {
        code: 'invalid_json',
        message: 'Request body must be valid JSON.',
        correlationId,
      },
    });
  }

  if (error?.type === 'entity.too.large') {
    return res.status(413).json({
      error: {
        code: 'payload_too_large',
        message: 'Request body exceeds the maximum allowed size.',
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

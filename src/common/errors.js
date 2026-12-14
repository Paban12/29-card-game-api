'use strict';
const { HttpException } = require('@nestjs/common');

/** Application error: carries HTTP status and a stable machine-readable code. */
class AppError extends HttpException {
  constructor(code, message, status = 400, errors) {
    super({ code, message, errors }, status);
    this.code = code;
  }
}
const badRequest = (message, code = 'BAD_REQUEST', errors) => new AppError(code, message, 400, errors);
const unauthorized = (message = 'Unauthorized', code = 'UNAUTHORIZED') => new AppError(code, message, 401);
const forbidden = (message = 'Forbidden', code = 'FORBIDDEN') => new AppError(code, message, 403);
const notFound = (message = 'Not found', code = 'NOT_FOUND') => new AppError(code, message, 404);
const conflict = (message, code = 'CONFLICT') => new AppError(code, message, 409);

module.exports = { AppError, badRequest, unauthorized, forbidden, notFound, conflict };

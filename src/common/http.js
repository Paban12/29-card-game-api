'use strict';
const { Catch, HttpException, HttpStatus, Injectable, Logger } = require('@nestjs/common');
const { map } = require('rxjs/operators');

/** Wrap successful responses in { success, data, meta? }. Services return { __meta, data } for paginated lists. */
class EnvelopeInterceptor {
  intercept(context, next) {
    if (context.getType() !== 'http') return next.handle();
    return next.handle().pipe(
      map((payload) => {
        const res = context.switchToHttp().getResponse();
        if (res.getHeader && res.getHeader('content-type') && String(res.getHeader('content-type')).includes('text/csv')) return payload;
        if (payload && payload.__raw) return payload.__raw;
        if (payload && payload.__paged) return { success: true, data: payload.items, meta: payload.meta };
        return { success: true, data: payload === undefined ? null : payload };
      }),
    );
  }
}
const paged = (items, page, limit, total) => ({ __paged: true, items, meta: { page, limit, total } });

/** Global exception filter producing { success:false, message, code, errors? }. */
class AllExceptionsFilter {
  constructor() { this.logger = new Logger('HTTP'); }
  catch(exception, host) {
    if (host.getType() !== 'http') throw exception;
    const res = host.switchToHttp().getResponse();
    const req = host.switchToHttp().getRequest();
    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let code = 'INTERNAL_ERROR';
    let errors;
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') message = body;
      else {
        message = Array.isArray(body.message) ? body.message.join(', ') : body.message || exception.message;
        code = body.code || codeForStatus(status);
        errors = body.errors;
      }
      if (!exception.code && !(body && body.code)) code = codeForStatus(status);
    } else {
      this.logger.error(`${req.method} ${req.url} ${exception && exception.stack ? exception.stack : exception}`);
    }
    const out = { success: false, message, code };
    if (errors) out.errors = errors;
    res.status(status).json(out);
  }
}
function codeForStatus(s) {
  return ({ 400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT', 429: 'RATE_LIMITED' })[s] || 'ERROR';
}
Catch()(AllExceptionsFilter);

/** Structured JSON logger. */
class StructuredLogger {
  constructor(level = 'debug') { this.level = level; }
  write(level, message, context) {
    const line = { ts: new Date().toISOString(), level, context, message: typeof message === 'string' ? message : JSON.stringify(message) };
    (level === 'error' ? process.stderr : process.stdout).write(JSON.stringify(line) + '\n');
  }
  log(m, c) { this.write('info', m, c); }
  error(m, t, c) { this.write('error', m, typeof t === 'string' && !c ? c : c); if (t && typeof t === 'string' && t.includes('\n')) this.write('error', t, c); }
  warn(m, c) { this.write('warn', m, c); }
  debug(m, c) { if (this.level === 'debug') this.write('debug', m, c); }
  verbose() {}
}

module.exports = { EnvelopeInterceptor, AllExceptionsFilter, StructuredLogger, paged };

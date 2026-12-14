'use strict';
const { badRequest } = require('./errors');

/**
 * Tiny schema validator used as a pipe: Body(v({ name: { type:'string', min:1, max:80 } })).
 * Rules: type string|int|number|boolean|array|object, required (default true), min/max (length or value),
 * pattern (RegExp), enum, trim (default for strings).
 */
function validateValue(key, rule, raw, errors) {
  const required = rule.required !== false;
  if (raw === undefined || raw === null || raw === '') {
    if (required && !('default' in rule)) errors.push({ field: key, message: `${key} is required` });
    return 'default' in rule ? rule.default : undefined;
  }
  let val = raw;
  switch (rule.type || 'string') {
    case 'string':
      if (typeof val !== 'string') { errors.push({ field: key, message: `${key} must be a string` }); return undefined; }
      val = val.trim();
      if (rule.min != null && val.length < rule.min) errors.push({ field: key, message: `${key} must be at least ${rule.min} characters` });
      if (rule.max != null && val.length > rule.max) errors.push({ field: key, message: `${key} must be at most ${rule.max} characters` });
      if (rule.pattern && !rule.pattern.test(val)) errors.push({ field: key, message: rule.patternMessage || `${key} is invalid` });
      if (rule.lower) val = val.toLowerCase();
      break;
    case 'int':
    case 'number': {
      const n = typeof val === 'string' && val.trim() !== '' ? Number(val) : val;
      if (typeof n !== 'number' || Number.isNaN(n) || (rule.type === 'int' && !Number.isInteger(n))) {
        errors.push({ field: key, message: `${key} must be ${rule.type === 'int' ? 'an integer' : 'a number'}` });
        return undefined;
      }
      if (rule.min != null && n < rule.min) errors.push({ field: key, message: `${key} must be >= ${rule.min}` });
      if (rule.max != null && n > rule.max) errors.push({ field: key, message: `${key} must be <= ${rule.max}` });
      val = n;
      break;
    }
    case 'boolean':
      if (val === 'true') val = true;
      else if (val === 'false') val = false;
      if (typeof val !== 'boolean') errors.push({ field: key, message: `${key} must be a boolean` });
      break;
    case 'array':
      if (!Array.isArray(val)) errors.push({ field: key, message: `${key} must be an array` });
      break;
    case 'object':
      if (typeof val !== 'object' || Array.isArray(val)) errors.push({ field: key, message: `${key} must be an object` });
      break;
    default:
  }
  if (rule.enum && !rule.enum.includes(val)) errors.push({ field: key, message: `${key} must be one of ${rule.enum.join(', ')}` });
  return val;
}

function validateObject(schema, input) {
  const errors = [];
  const out = {};
  const src = input && typeof input === 'object' ? input : {};
  for (const [key, rule] of Object.entries(schema)) {
    const val = validateValue(key, rule, src[key], errors);
    if (val !== undefined) out[key] = val;
  }
  if (errors.length) throw badRequest('Validation failed', 'VALIDATION_ERROR', errors);
  return out;
}

class SchemaPipe {
  constructor(schema) { this.schema = schema; }
  transform(value) { return validateObject(this.schema, value); }
}
const v = (schema) => new SchemaPipe(schema);

/** Pagination helper from query params. */
function paging(q = {}) {
  const page = Math.max(1, parseInt(q.page || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(q.limit || '20', 10) || 20));
  return { page, limit, skip: (page - 1) * limit };
}

module.exports = { v, validateObject, SchemaPipe, paging };

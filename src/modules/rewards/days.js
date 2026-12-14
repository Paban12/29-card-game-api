'use strict';
/** Calendar-day helpers in a configurable IANA timezone (default Asia/Kolkata). */

function safeTz(tz) {
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return tz; } catch (e) { return 'Asia/Kolkata'; }
}

/** 'YYYY-MM-DD' of the instant `ms` in `tz`. */
function dayKey(ms, tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: safeTz(tz), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

/** The calendar day before `key`. */
function prevDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/** Epoch ms of the next local midnight in `tz`. */
function nextMidnightMs(ms, tz) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: safeTz(tz), hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
  const get = (t) => Number((parts.find((p) => p.type === t) || { value: 0 }).value);
  const secs = (get('hour') % 24) * 3600 + get('minute') * 60 + get('second');
  return ms - (ms % 1000) + (86400 - secs) * 1000;
}

module.exports = { dayKey, prevDay, nextMidnightMs, safeTz };

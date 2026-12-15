'use strict';
const path = require('path');
try {
  require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });
} catch (e) {
  /* dotenv optional */
}

/** Read configuration lazily so tests can mutate process.env before creating the app. */
function env() {
  const e = process.env;
  const prod = e.NODE_ENV === 'production';
  return {
    nodeEnv: e.NODE_ENV || 'development',
    isProd: prod,
    port: parseInt(e.PORT || '4000', 10),
    dbType: (e.DB_TYPE || (e.DATABASE_URL || e.DB_HOST ? 'postgres' : 'sqlite')).toLowerCase(),
    databaseUrl: e.DATABASE_URL || '',
    dbHost: e.DB_HOST || 'localhost',
    dbPort: parseInt(e.DB_PORT || '5432', 10),
    dbUser: e.DB_USER || 'postgres',
    dbPass: e.DB_PASS || 'postgres',
    dbName: e.DB_NAME || 'cards29',
    sqliteFile: e.SQLITE_FILE || path.resolve(__dirname, '..', '..', 'data', 'cards29.sqlite'),
    redisUrl: e.REDIS_URL || '',
    jwtSecret: e.JWT_SECRET || 'dev-jwt-secret-change-me',
    jwtRefreshSecret: e.JWT_REFRESH_SECRET || 'dev-jwt-refresh-secret-change-me',
    accessTtl: e.JWT_ACCESS_TTL || '15m',
    refreshTtlDays: parseInt(e.JWT_REFRESH_TTL_DAYS || '30', 10),
    devOtp: e.DEV_OTP || '123456',
    corsOrigin: e.CORS_ORIGIN || '*',
    throttleLimit: parseInt(e.THROTTLE_LIMIT || '300', 10),
    throttleTtlMs: parseInt(e.THROTTLE_TTL_MS || '60000', 10),
    // game timing (ms); overridable for tests
    robotWaitSeconds: parseInt(e.ROBOT_WAIT_SECONDS || '30', 10),
    robotThinkMinMs: parseInt(e.ROBOT_THINK_MIN_MS || '1000', 10),
    robotThinkMaxMs: parseInt(e.ROBOT_THINK_MAX_MS || '5000', 10),
    turnTimeoutSeconds: parseInt(e.TURN_TIMEOUT_SECONDS || '30', 10),
    reconnectWindowSeconds: parseInt(e.RECONNECT_WINDOW_SECONDS || '60', 10),
    doubleTimeoutSeconds: parseInt(e.DOUBLE_TIMEOUT_SECONDS || '10', 10),
    roundDelayMs: parseInt(e.ROUND_DELAY_MS === undefined ? '0' : e.ROUND_DELAY_MS, 10),
    eventDelayMs: parseInt(e.EVENT_DELAY_MS === undefined ? '5000' : e.EVENT_DELAY_MS, 10),
    winTarget: parseInt(e.WIN_TARGET || e.MATCH_TARGET || '6', 10),
    maxRounds: parseInt(e.MAX_ROUNDS || '50', 10),
    trickPauseMs: parseInt(e.TRICK_PAUSE_MS === undefined ? '7000' : e.TRICK_PAUSE_MS, 10),
    matchTarget: parseInt(e.MATCH_TARGET || '6', 10),
    logLevel: e.LOG_LEVEL || (prod ? 'log' : 'debug'),
    synchronize: e.DB_SYNCHRONIZE
      ? e.DB_SYNCHRONIZE === 'true'
      : (e.DB_TYPE || '').toLowerCase() === 'sqlite' || (!(e.DATABASE_URL || e.DB_HOST) && !prod),
  };
}

module.exports = { env };


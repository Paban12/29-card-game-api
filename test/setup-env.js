'use strict';
require('reflect-metadata');
// Safe defaults for every test file; integration tests override timing knobs per suite.
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DB_TYPE = 'sqlite';
process.env.SQLITE_FILE = ':memory:';
process.env.THROTTLE_LIMIT = '100000';
process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
delete process.env.REDIS_URL;
delete process.env.DATABASE_URL;
delete process.env.DB_HOST;

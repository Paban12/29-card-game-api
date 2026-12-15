'use strict';
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { DocumentBuilder, SwaggerModule } = require('@nestjs/swagger');
const express = require('express');
const { env } = require('./config/env');
const { buildAppModule } = require('./app.module');
const { StructuredLogger } = require('./common/http');
const { runSeed } = require('./seed/seed-data');
const { MaintenanceService } = require('./modules/maintenance');

/** Create (but do not listen) the configured Nest app. Used by main and by integration tests. */
async function createApp(opts = {}) {
  const c = env();
  const app = await NestFactory.create(buildAppModule(opts.db), {
    logger: opts.silent ? ['error', 'warn'] : new StructuredLogger(c.logLevel),
    cors: false,
    bodyParser: false,
  });
  const list = c.corsOrigin === '*' ? null : c.corsOrigin.split(',').map((s) => s.trim());
  // Outside production, also allow the dev apps opened from a LAN IP (phone testing), e.g. http://10.16.122.248:5173.
  const lan = /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/;
  const devLan = process.env.NODE_ENV !== 'production';
  const origins = list === null ? true : (origin, cb) => {
    if (!origin || list.includes(origin) || (devLan && lan.test(origin))) return cb(null, true);
    return cb(null, false);
  };
  app.enableCors({ origin: origins, credentials: true });
  app.use(express.json({ limit: '200kb' }));
  app.use(express.urlencoded({ extended: true, limit: '200kb' }));
  app.use(app.get(MaintenanceService).middleware()); // 503 MAINTENANCE for player API calls while maintenance mode is on
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.removeHeader('X-Powered-By');
    next();
  });
  if (c.isProd) app.getHttpAdapter().getInstance().set('trust proxy', 1);
  app.setGlobalPrefix('api');
  // Plain JS has no `design:paramtypes`; give Swagger an empty list for handlers instead of undefined.
  const origGet = Reflect.getMetadata;
  Reflect.getMetadata = function patched(key, ...rest) {
    const r = origGet.call(this, key, ...rest);
    return r === undefined && key === 'design:paramtypes' ? [] : r;
  };
  let doc;
  try {
    doc = SwaggerModule.createDocument(app, new DocumentBuilder()
      .setTitle('29 Card Game API').setDescription('REST + Socket.IO backend for the 29 card game').setVersion('1.0')
      .addBearerAuth().build());
  } finally { Reflect.getMetadata = origGet; }
  SwaggerModule.setup('api/docs', app, doc);
  app.enableShutdownHooks();
  return app;
}

async function bootstrap() {
  const c = env();
  const app = await createApp();
  if (process.env.AUTO_SEED !== 'false' && c.dbType === 'sqlite') {
    // first run on a fresh SQLite file: make sure roles + super admin exist
    const { DataSource } = require('typeorm');
    await runSeed(app.get(DataSource), { quiet: true, minimal: true });
  }
  await app.listen(c.port, '0.0.0.0');
  new (require('@nestjs/common').Logger)('Bootstrap').log(`API http://localhost:${c.port}/api  Swagger http://localhost:${c.port}/api/docs  (db=${c.dbType})`);
}

if (require.main === module) {
  bootstrap().catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { createApp, bootstrap };

'use strict';
const { Module, Controller, Get, Dependencies } = require('@nestjs/common');
const { ApiTags } = require('@nestjs/swagger');
const { SkipThrottle } = require('@nestjs/throttler');
const { DataSource } = require('typeorm');

@ApiTags('health')
@Controller('health')
@SkipThrottle()
@Dependencies(DataSource)
class HealthController {
  constructor(ds) { this.ds = ds; }
  @Get()
  async health() {
    let db = 'up';
    try { await this.ds.query('SELECT 1'); } catch (e) { db = 'down'; }
    return { status: db === 'up' ? 'ok' : 'degraded', db, uptime: Math.round(process.uptime()), time: new Date().toISOString() };
  }
}

@Module({ controllers: [HealthController] })
class HealthModule {}

module.exports = { HealthModule };

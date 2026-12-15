'use strict';
const { Module, Injectable, Dependencies, Controller, Get, Bind, Query } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource, Between, MoreThanOrEqual, LessThanOrEqual, Like } = require('typeorm');
const { badRequest } = require('../../common/errors');
const { Secured } = require('../../core/core.module');
const { paging } = require('../../common/validate');
const { paged } = require('../../common/http');

/** Read-only access to the append-only admin / game / user audit trails. */
@Injectable()
@Dependencies(DataSource)
class AuditLogsService {
  constructor(ds) { this.ds = ds; }
  async list(q) {
    const { page, limit, skip } = paging(q);
    const type = q.type || 'admin';
    const entity = ({ admin: 'AdminActivityLog', game: 'GameAuditLog', user: 'UserActivityLog' })[type] || 'AdminActivityLog';
    const where = {};
    if (q.action) where.action = q.action;
    else if (q.search) where.action = Like(`%${String(q.search).replace(/[%_]/g, '')}%`);
    if (q.adminId && entity === 'AdminActivityLog') where.adminId = String(q.adminId);
    if (q.userId && entity !== 'AdminActivityLog') where.userId = String(q.userId);
    const day = (val, end) => { if (!val) return null; const s = String(val); const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T${end ? '23:59:59.999' : '00:00:00.000'}Z` : s); if (Number.isNaN(d.getTime())) throw badRequest('Invalid date', 'INVALID_DATE'); return d; };
    const from = day(q.from, false); const to = day(q.to, true);
    if (from && to && to < from) throw badRequest('to must not be before from', 'INVALID_RANGE');
    if (from || to) where.createdAt = from && to ? Between(from, to) : from ? MoreThanOrEqual(from) : LessThanOrEqual(to);
    const [rows, total] = await this.ds.getRepository(entity).findAndCount({ where, order: { createdAt: 'DESC' }, skip, take: limit });
    let items = rows;
    if (entity === 'AdminActivityLog') {
      const ids = [...new Set(rows.map((r) => r.adminId).filter(Boolean))];
      const admins = ids.length ? await this.ds.getRepository('Admin').find() : [];
      items = rows.map((r) => ({ ...r, adminEmail: (admins.find((a) => a.id === r.adminId) || {}).email || null }));
    }
    return paged(items, page, limit, total);
  }
}

@ApiTags('admin-audit')
@ApiBearerAuth()
@Controller('admin/audit-logs')
@Secured({ type: 'admin', perms: ['audit.view'] })
@Dependencies(AuditLogsService)
class AuditLogsController {
  constructor(svc) { this.svc = svc; }
  @Get()
  @Bind(Query())
  list(q) { return this.svc.list(q); }
}

@Module({ controllers: [AuditLogsController], providers: [AuditLogsService] })
class AuditLogsModule {}

module.exports = { AuditLogsModule };

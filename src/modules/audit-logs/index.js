'use strict';
const { Module, Injectable, Dependencies, Controller, Get, Bind, Query } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource } = require('typeorm');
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

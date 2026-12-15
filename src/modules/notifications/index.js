'use strict';
const { Module, Injectable, Dependencies, Controller, Get, Post, Bind, Req, Param, Query } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource, IsNull } = require('typeorm');
const { Secured, EventBus } = require('../../core/core.module');
const { paging } = require('../../common/validate');
const { paged } = require('../../common/http');
const { notFound } = require('../../common/errors');

@Injectable()
@Dependencies(DataSource, EventBus)
class NotificationsService {
  constructor(ds, bus) { this.ds = ds; this.bus = bus; }
  get repo() { return this.ds.getRepository('Notification'); }

  async create(userId, { type, title, body, data, broadcastId }) {
    const n = await this.repo.save({ userId, type, title, body: body || null, data: data || null, broadcastId: broadcastId || null });
    this.bus.publish('notification', { userId, notification: n });
    return n;
  }
  async list(userId, q) {
    const { page, limit, skip } = paging(q);
    const [items, total] = await this.repo.findAndCount({ where: { userId }, order: { createdAt: 'DESC' }, skip, take: limit });
    const unread = await this.repo.count({ where: { userId, readAt: IsNull() } });
    return { ...paged(items, page, limit, total), meta: { page, limit, total, unread } };
  }
  async markRead(userId, id) {
    const n = await this.repo.findOne({ where: { id, userId } });
    if (!n) throw notFound('Notification not found');
    await this.repo.update({ id }, { readAt: new Date() });
    return { ...n, readAt: new Date() };
  }
}

@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
@Secured({ type: 'user' })
@Dependencies(NotificationsService)
class NotificationsController {
  constructor(svc) { this.svc = svc; }
  @Get()
  @Bind(Req(), Query())
  list(req, q) { return this.svc.list(req.auth.sub, q); }
  @Post(':id/read')
  @Bind(Req(), Param('id'))
  read(req, id) { return this.svc.markRead(req.auth.sub, id); }
}

@Module({ controllers: [NotificationsController], providers: [NotificationsService], exports: [NotificationsService] })
class NotificationsModule {}

module.exports = { NotificationsModule, NotificationsService };

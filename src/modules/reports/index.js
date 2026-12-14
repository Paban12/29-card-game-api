'use strict';
const { Module, Injectable, Dependencies, Controller, Get, Bind, Param, Query, Req, Res } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource, MoreThanOrEqual } = require('typeorm');
const { Secured, AuditService } = require('../../core/core.module');
const { badRequest } = require('../../common/errors');

const TYPES = ['daily', 'weekly', 'monthly', 'users', 'rooms', 'games', 'robots'];
const day = (d) => new Date(d).toISOString().slice(0, 10);
const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`; // neutralise spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

@Injectable()
@Dependencies(DataSource)
class ReportsService {
  constructor(ds) { this.ds = ds; }

  async period(days, label) {
    const since = new Date(); since.setUTCHours(0, 0, 0, 0); since.setUTCDate(since.getUTCDate() - (days - 1));
    const [users, games, rooms, robot] = await Promise.all([
      this.ds.getRepository('User').find({ where: { createdAt: MoreThanOrEqual(since) }, select: ['id', 'createdAt'] }),
      this.ds.getRepository('Game').find({ where: { startedAt: MoreThanOrEqual(since) }, select: ['id', 'startedAt', 'status'] }),
      this.ds.getRepository('GameRoom').find({ where: { createdAt: MoreThanOrEqual(since) }, select: ['id', 'createdAt'] }),
      this.ds.getRepository('RobotActivityLog').find({ where: { createdAt: MoreThanOrEqual(since) }, select: ['id', 'createdAt'] }),
    ]);
    const rows = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(since); d.setUTCDate(since.getUTCDate() + i);
      const k = day(d);
      rows.push({
        [label]: k, newUsers: users.filter((u) => day(u.createdAt) === k).length, roomsCreated: rooms.filter((r) => day(r.createdAt) === k).length,
        gamesStarted: games.filter((g) => day(g.startedAt) === k).length, gamesCompleted: games.filter((g) => day(g.startedAt) === k && g.status === 'COMPLETED').length,
        robotActions: robot.filter((r) => day(r.createdAt) === k).length,
      });
    }
    return rows;
  }

  async build(type) {
    if (!TYPES.includes(type)) throw badRequest(`Unknown report type. Use one of ${TYPES.join(', ')}`, 'UNKNOWN_REPORT');
    let rows;
    switch (type) {
      case 'daily': rows = await this.period(7, 'date'); break;
      case 'weekly': rows = await this.period(28, 'date'); break;
      case 'monthly': rows = await this.period(90, 'date'); break;
      case 'users': {
        const us = await this.ds.getRepository('User').find({ order: { createdAt: 'DESC' }, take: 5000 });
        const ps = await this.ds.getRepository('UserProfile').find();
        rows = us.map((u) => { const p = ps.find((x) => x.userId === u.id) || {}; return { id: u.id, username: u.username, email: u.email, status: u.status, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt, gamesPlayed: p.gamesPlayed || 0, gamesWon: p.gamesWon || 0, totalPoints: p.totalPoints || 0 }; });
        break;
      }
      case 'rooms': {
        const rs = await this.ds.getRepository('GameRoom').find({ order: { createdAt: 'DESC' }, take: 5000 });
        rows = rs.map((r) => ({ id: r.id, code: r.code, name: r.name, status: r.status, mode: r.mode, isPrivate: r.isPrivate, robotsAllowed: r.robotsAllowed, createdAt: r.createdAt }));
        break;
      }
      case 'games': {
        const gs = await this.ds.getRepository('Game').find({ order: { createdAt: 'DESC' }, take: 5000 });
        const res = await this.ds.getRepository('GameResult').find();
        const gps = await this.ds.getRepository('GamePlayer').find();
        rows = gs.map((g) => { const r = res.find((x) => x.gameId === g.id); const pl = gps.filter((p) => p.gameId === g.id); return { id: g.id, status: g.status, startedAt: g.startedAt, endedAt: g.endedAt, humans: pl.filter((p) => !p.isRobot).length, robots: pl.filter((p) => p.isRobot).length, winnerTeam: r ? r.winnerTeam : '', scoreA: r ? r.scoreA : '', scoreB: r ? r.scoreB : '' }; });
        break;
      }
      default: {
        const ls = await this.ds.getRepository('RobotActivityLog').find({ order: { createdAt: 'DESC' }, take: 5000 });
        rows = ls.map((l) => ({ id: l.id, gameId: l.gameId, seat: l.seat, robotName: l.robotName, difficulty: l.difficulty, actionType: l.actionType, delayMs: l.delayMs, success: l.success, createdAt: l.createdAt }));
      }
    }
    return { type, generatedAt: new Date(), columns: rows.length ? Object.keys(rows[0]) : [], rows };
  }

  toCsv(report) {
    const cols = report.columns;
    return [cols.join(','), ...report.rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n';
  }
}

@ApiTags('admin-reports')
@ApiBearerAuth()
@Controller('admin/reports')
@Dependencies(ReportsService, AuditService)
class ReportsController {
  constructor(svc, audit) { this.svc = svc; this.audit = audit; }

  @Get(':type')
  @Secured({ type: 'admin', perms: ['reports.view'] })
  @Bind(Param('type'))
  report(type) { return this.svc.build(type); }

  @Get(':type/export')
  @Secured({ type: 'admin', perms: ['reports.export'] })
  @Bind(Req(), Param('type'), Res({ passthrough: true }))
  async export(req, type, res) {
    const csv = this.svc.toCsv(await this.svc.build(type));
    await this.audit.admin(req, 'report.export', 'Report', type);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${type}-report.csv"`);
    return csv;
  }
}

@Module({ controllers: [ReportsController], providers: [ReportsService], exports: [ReportsService] })
class ReportsModule {}

module.exports = { ReportsModule, ReportsService };

'use strict';
const { Module } = require('@nestjs/common');
const { APP_GUARD, APP_INTERCEPTOR, APP_FILTER } = require('@nestjs/core');
const { ThrottlerModule, ThrottlerGuard } = require('@nestjs/throttler');
const { TypeOrmModule } = require('@nestjs/typeorm');
const { env } = require('./config/env');
const { buildDbOptions } = require('./config/database');
const { EnvelopeInterceptor, AllExceptionsFilter } = require('./common/http');
const { CoreModule } = require('./core/core.module');
const { SettingsModule } = require('./modules/settings');
const { AuthModule } = require('./modules/auth');
const { UsersModule } = require('./modules/users');
const { ProfilesModule } = require('./modules/profiles');
const { AdminModule } = require('./modules/admin');
const { RolesModule } = require('./modules/roles');
const { PermissionsModule } = require('./modules/permissions');
const { RoomsModule } = require('./modules/rooms');
const { GameModule } = require('./modules/game');
const { CardsModule, BiddingModule, TrumpModule, TricksModule, ScoringModule } = require('./modules/recorders');
const { RobotModule } = require('./modules/robot');
const { SocketModule } = require('./modules/socket');
const { ChatModule } = require('./modules/chat');
const { NotificationsModule } = require('./modules/notifications');
const { LeaderboardModule } = require('./modules/leaderboard');
const { ReportsModule } = require('./modules/reports');
const { AuditLogsModule } = require('./modules/audit-logs');
const { HealthModule } = require('./modules/health');
const { RewardsModule } = require('./modules/rewards');
const { StoreModule } = require('./modules/store');
const { AdminHistoryModule } = require('./modules/admin-history');
const { MaintenanceModule } = require('./modules/maintenance');
const { StaffModule } = require('./modules/staff');
const { BroadcastModule } = require('./modules/broadcast');

/** Built per call so environment overrides (tests, CLI) are honoured. */
function buildAppModule(dbOverrides = {}) {
  const c = env();
  class AppModule {}
  Module({
    imports: [
      ThrottlerModule.forRoot([{ ttl: c.throttleTtlMs, limit: c.throttleLimit }]),
      TypeOrmModule.forRoot({ ...buildDbOptions(dbOverrides), retryAttempts: 1, retryDelay: 500 }),
      CoreModule, SettingsModule, ProfilesModule, AuthModule, UsersModule, AdminModule, RolesModule, PermissionsModule,
      RoomsModule, GameModule, CardsModule, BiddingModule, TrumpModule, TricksModule, ScoringModule, RobotModule, SocketModule,
      ChatModule, NotificationsModule, LeaderboardModule, ReportsModule, AuditLogsModule, HealthModule, RewardsModule, StoreModule, AdminHistoryModule, MaintenanceModule, StaffModule, BroadcastModule,
    ],
    providers: [
      { provide: APP_GUARD, useClass: ThrottlerGuard },
      { provide: APP_INTERCEPTOR, useClass: EnvelopeInterceptor },
      { provide: APP_FILTER, useClass: AllExceptionsFilter },
    ],
  })(AppModule);
  return AppModule;
}

module.exports = { buildAppModule };


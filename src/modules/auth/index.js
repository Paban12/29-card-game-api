'use strict';
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { Module, Injectable, Dependencies, Controller, Post, Body, Bind, Req, HttpCode } = require('@nestjs/common');
const { ApiTags } = require('@nestjs/swagger');
const { Throttle } = require('@nestjs/throttler');
const { DataSource } = require('typeorm');
const { env } = require('../../config/env');
const { TokenService, AuditService, sha256 } = require('../../core/core.module');
const { v } = require('../../common/validate');
const { badRequest, unauthorized, forbidden, conflict } = require('../../common/errors');
const { ProfilesModule, ProfilesService } = require('../profiles');
const { publicUser } = require('../users');
const { RewardsModule, WalletService } = require('../rewards');

const ctxOf = (req) => ({ ip: req.ip, userAgent: req.headers['user-agent'] });
const hashPw = (pw) => bcrypt.hash(pw, 10);
const strong = { type: 'string', min: 8, max: 100, pattern: /^(?=.*[A-Za-z])(?=.*\d).+$/, patternMessage: 'password must contain a letter and a number' };

@Injectable()
@Dependencies(DataSource, TokenService, ProfilesService, AuditService, WalletService)
class AuthService {
  constructor(ds, tokens, profiles, audit, wallet) {
    this.ds = ds; this.tokens = tokens; this.profiles = profiles; this.audit = audit; this.wallet = wallet;
    this.otps = new Map(); // mobile -> { code, expires, attempts }
  }
  get users() { return this.ds.getRepository('User'); }

  async register(dto, ctx) {
    const username = dto.username;
    const email = dto.email.toLowerCase();
    if (await this.users.findOne({ where: { username } })) throw conflict('Username already taken', 'USERNAME_TAKEN');
    if (await this.users.findOne({ where: { email } })) throw conflict('Email already registered', 'EMAIL_TAKEN');
    if (dto.mobile && (await this.users.findOne({ where: { mobile: dto.mobile } }))) throw conflict('Mobile already registered', 'MOBILE_TAKEN');
    const user = await this.users.save({ username, email, mobile: dto.mobile || null, passwordHash: await hashPw(dto.password) });
    await this.profiles.ensure(user.id, { displayName: username });
    await this.wallet.ensure(user.id).catch(() => null);
    await this.audit.user(user.id, 'register', null, ctx.ip);
    return this.session(user, ctx);
  }

  async session(user, ctx) {
    await this.users.update({ id: user.id }, { lastLoginAt: new Date() });
    const profile = await this.profiles.ensure(user.id);
    const tokens = await this.tokens.issue({ id: user.id, type: 'user' }, ctx);
    return { user: publicUser(user, profile), ...tokens };
  }

  assertActive(user) {
    if (user.status === 'BLOCKED') throw forbidden('Account blocked', 'ACCOUNT_BLOCKED');
    if (user.status === 'INACTIVE') throw forbidden('Account deactivated', 'ACCOUNT_INACTIVE');
  }

  async login(dto, ctx) {
    const id = dto.identifier.trim();
    const user = await this.users.findOne({ where: [{ email: id.toLowerCase() }, { username: id }, { mobile: id }] });
    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash))) {
      await this.audit.user(user && user.id, 'login_failed', { identifier: id }, ctx.ip);
      throw unauthorized('Invalid credentials', 'INVALID_CREDENTIALS');
    }
    this.assertActive(user);
    await this.audit.user(user.id, 'login', null, ctx.ip);
    return this.session(user, ctx);
  }

  async otpRequest({ mobile }) {
    const c = env();
    const code = c.isProd ? String(crypto.randomInt(100000, 999999)) : c.devOtp;
    this.otps.set(mobile, { code, expires: Date.now() + 5 * 60000, attempts: 0 });
    // Production would hand `code` to an SMS provider here; none is configured so it is only logged server-side.
    if (c.isProd) console.log(JSON.stringify({ level: 'info', context: 'OTP', mobile, note: 'configure an SMS provider to deliver codes' }));
    return { sent: true, expiresInSeconds: 300, ...(c.isProd ? {} : { devHint: 'Use the fixed DEV_OTP' }) };
  }

  async otpVerify({ mobile, otp }, ctx) {
    const c = env();
    const rec = this.otps.get(mobile);
    const dev = !c.isProd && otp === c.devOtp;
    if (!dev) {
      if (!rec || rec.expires < Date.now()) throw badRequest('OTP expired or not requested', 'OTP_INVALID');
      if (++rec.attempts > 5) { this.otps.delete(mobile); throw badRequest('Too many attempts', 'OTP_LOCKED'); }
      if (rec.code !== otp) throw badRequest('Invalid OTP', 'OTP_INVALID');
    }
    this.otps.delete(mobile);
    let user = await this.users.findOne({ where: { mobile } });
    if (!user) {
      const base = `player${mobile.replace(/\D/g, '').slice(-6)}`;
      user = await this.users.save({
        username: base, email: `${base}@mobile.29cards.local`, mobile, passwordHash: await hashPw(crypto.randomBytes(12).toString('hex')),
      });
      await this.profiles.ensure(user.id, { displayName: base });
      await this.wallet.ensure(user.id).catch(() => null);
    }
    this.assertActive(user);
    return this.session(user, ctx);
  }

  async refresh({ refreshToken }, ctx) {
    const { payload } = await this.tokens.consume(refreshToken, 'user');
    const user = await this.users.findOne({ where: { id: payload.sub } });
    if (!user) throw unauthorized('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    this.assertActive(user);
    return this.tokens.issue({ id: user.id, type: 'user' }, ctx, payload.fam);
  }

  async logout({ refreshToken }) {
    await this.tokens.revoke(refreshToken);
    return { loggedOut: true };
  }

  async forgotPassword({ email }) {
    const user = await this.users.findOne({ where: { email: email.toLowerCase() } });
    const out = { sent: true };
    if (!user) return out; // do not reveal account existence
    const token = crypto.randomBytes(24).toString('hex');
    await this.ds.getRepository('UserSession').save({
      subjectType: 'reset', subjectId: user.id, refreshTokenHash: sha256(token), familyId: 'reset',
      expiresAt: new Date(Date.now() + 3600000),
    });
    if (!env().isProd) out.devResetToken = token; // no mail provider configured; dev convenience only
    return out;
  }

  async resetPassword({ token, password }) {
    const repo = this.ds.getRepository('UserSession');
    const s = await repo.findOne({ where: { refreshTokenHash: sha256(token), subjectType: 'reset' } });
    if (!s || s.revokedAt || new Date(s.expiresAt) < new Date()) throw badRequest('Invalid or expired reset token', 'INVALID_RESET_TOKEN');
    await repo.update({ id: s.id }, { revokedAt: new Date() });
    await this.users.update({ id: s.subjectId }, { passwordHash: await hashPw(password) });
    await repo.createQueryBuilder().update().set({ revokedAt: new Date() })
      .where(`"subjectId" = :id AND "subjectType" = 'user' AND "revokedAt" IS NULL`, { id: s.subjectId }).execute();
    return { reset: true };
  }

  // ---- admin ----
  async adminPermissions(admin) {
    const role = await this.ds.getRepository('Role').findOne({ where: { id: admin.roleId } });
    const rps = await this.ds.getRepository('RolePermission').find({ where: { roleId: admin.roleId }, relations: ['permission'] });
    return { role: role.key, permissions: rps.map((r) => r.permission.key) };
  }
  async adminLogin({ email, password }, ctx) {
    const repo = this.ds.getRepository('Admin');
    const admin = await repo.findOne({ where: { email: email.toLowerCase() } });
    if (!admin || !(await bcrypt.compare(password, admin.passwordHash))) throw unauthorized('Invalid credentials', 'INVALID_CREDENTIALS');
    if (admin.status !== 'ACTIVE') throw forbidden('Admin account disabled', 'ACCOUNT_INACTIVE');
    const { role, permissions } = await this.adminPermissions(admin);
    await repo.update({ id: admin.id }, { lastLoginAt: new Date() });
    const tokens = await this.tokens.issue({ id: admin.id, type: 'admin', role, permissions }, ctx);
    await this.audit.admin({ auth: { type: 'admin', sub: admin.id }, ip: ctx.ip }, 'admin.login', 'Admin', admin.id);
    return { admin: { id: admin.id, email: admin.email, name: admin.name, role }, permissions, ...tokens };
  }
  async adminRefresh({ refreshToken }, ctx) {
    const { payload } = await this.tokens.consume(refreshToken, 'admin');
    const admin = await this.ds.getRepository('Admin').findOne({ where: { id: payload.sub } });
    if (!admin || admin.status !== 'ACTIVE') throw unauthorized('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    const { role, permissions } = await this.adminPermissions(admin);
    const tokens = await this.tokens.issue({ id: admin.id, type: 'admin', role, permissions }, ctx, payload.fam);
    return { permissions, ...tokens };
  }
}

const auth = (n = 20) => Throttle({ default: { limit: env().isProd ? n : 1000, ttl: 60000 } });

@ApiTags('auth')
@Controller('auth')
@Dependencies(AuthService)
class AuthController {
  constructor(auth) { this.auth = auth; }

  @Post('register') @auth(10)
  @Bind(Body(v({
    username: { min: 3, max: 30, pattern: /^[A-Za-z0-9_.-]+$/, patternMessage: 'username may contain letters, digits, _ . -' },
    email: { max: 160, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/, patternMessage: 'email is invalid', lower: true },
    password: strong,
    mobile: { required: false, pattern: /^\+?[0-9]{8,15}$/, patternMessage: 'mobile is invalid' },
  })), Req())
  register(body, req) { return this.auth.register(body, ctxOf(req)); }

  @Post('login') @HttpCode(200) @auth(20)
  @Bind(Body(v({ identifier: { min: 2, max: 160 }, password: { min: 1, max: 100 } })), Req())
  login(body, req) { return this.auth.login(body, ctxOf(req)); }

  @Post('otp/request') @HttpCode(200) @auth(5)
  @Bind(Body(v({ mobile: { pattern: /^\+?[0-9]{8,15}$/, patternMessage: 'mobile is invalid' } })))
  otpRequest(body) { return this.auth.otpRequest(body); }

  @Post('otp/verify') @HttpCode(200) @auth(10)
  @Bind(Body(v({ mobile: { pattern: /^\+?[0-9]{8,15}$/, patternMessage: 'mobile is invalid' }, otp: { min: 4, max: 8 } })), Req())
  otpVerify(body, req) { return this.auth.otpVerify(body, ctxOf(req)); }

  @Post('refresh') @HttpCode(200)
  @Bind(Body(v({ refreshToken: { min: 10, max: 2000 } })), Req())
  refresh(body, req) { return this.auth.refresh(body, ctxOf(req)); }

  @Post('logout') @HttpCode(200)
  @Bind(Body(v({ refreshToken: { min: 10, max: 2000 } })))
  logout(body) { return this.auth.logout(body); }

  @Post('forgot-password') @HttpCode(200) @auth(5)
  @Bind(Body(v({ email: { max: 160, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/, lower: true } })))
  forgot(body) { return this.auth.forgotPassword(body); }

  @Post('reset-password') @HttpCode(200) @auth(5)
  @Bind(Body(v({ token: { min: 10, max: 200 }, password: strong })))
  reset(body) { return this.auth.resetPassword(body); }
}

@ApiTags('admin-auth')
@Controller('admin/auth')
@Dependencies(AuthService)
class AdminAuthController {
  constructor(auth) { this.auth = auth; }

  @Post('login') @HttpCode(200) @auth(10)
  @Bind(Body(v({ email: { max: 160, lower: true }, password: { min: 1, max: 100 } })), Req())
  login(body, req) { return this.auth.adminLogin(body, ctxOf(req)); }

  @Post('refresh') @HttpCode(200)
  @Bind(Body(v({ refreshToken: { min: 10, max: 2000 } })), Req())
  refresh(body, req) { return this.auth.adminRefresh(body, ctxOf(req)); }

  @Post('logout') @HttpCode(200)
  @Bind(Body(v({ refreshToken: { min: 10, max: 2000 } })))
  logout(body) { return this.auth.logout(body); }
}

@Module({ imports: [ProfilesModule, RewardsModule], controllers: [AuthController, AdminAuthController], providers: [AuthService], exports: [AuthService] })
class AuthModule {}

module.exports = { AuthModule, AuthService, hashPw };

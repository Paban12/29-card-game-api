# 29 Card Game: Backend

NestJS 10 + TypeORM + Socket.IO, written in **plain JavaScript (CommonJS, no TypeScript)**.

## How decorators work without TypeScript
Nest relies on decorators. The sources use standard legacy decorator syntax (`@Controller()`, `@Get()`, `@Injectable()`) and are compiled by **SWC** (`.swcrc`, `legacyDecorator: true`).
Because plain JS has no type metadata, constructor injection uses `@Dependencies(ServiceA, ServiceB)` and route params use `@Bind(Req(), Body(v({...})))`.
Jest uses `@swc/jest` with the same settings, so tests run against `src/` directly. `npm run start` builds to `dist/` and runs `node dist/main.js`.

## Run
```bash
cd backend
npm install
cp .env.example .env         # optional; defaults work for local dev
npm run seed                 # roles, permissions, super admin, demo users, rule profile, settings
npm run start                # http://localhost:4000/api , Swagger http://localhost:4000/api/docs
npm test                     # engine unit tests + integration tests
npm run test:integration     # only the integration suite (SQLite in memory)
```
Seeded accounts: admin `admin@29cards.local` / `Admin@12345`; players `alice|bob|carol|dave|erin|frank` / `Demo@12345`. Dev OTP is always `123456` (when `NODE_ENV != production`).

## Database
* `DB_TYPE=sqlite` (default when no `DATABASE_URL`/`DB_HOST`): file `data/cards29.sqlite` (`SQLITE_FILE`, or `:memory:`), `synchronize`. Uses `better-sqlite3` when its native binary is installed, otherwise falls back to `sql.js` (pure WASM, no build tools needed).
* `DB_TYPE=postgres` with `DATABASE_URL` or `DB_HOST/DB_PORT/DB_USER/DB_PASS/DB_NAME`: JSONB/timestamptz/uuid columns and migrations (`npm run migration:run`, auto-run at boot unless `DB_SYNCHRONIZE=true`). The baseline migration in `src/database/migrations` is generated from the entity metadata; add new timestamped files for later schema changes.
* 31 required entities plus `Friendship` live in `src/entities/index.js` (PK, FKs, indexes, timestamps, status fields, unique seat per room and card play per round/card).

## Environment
`PORT, DB_TYPE, DATABASE_URL | DB_*, SQLITE_FILE, REDIS_URL, JWT_SECRET, JWT_REFRESH_SECRET, JWT_ACCESS_TTL, JWT_REFRESH_TTL_DAYS, DEV_OTP, CORS_ORIGIN, THROTTLE_LIMIT, ROBOT_WAIT_SECONDS, ROBOT_THINK_MIN_MS, ROBOT_THINK_MAX_MS, TURN_TIMEOUT_SECONDS, RECONNECT_WINDOW_SECONDS, DISCONNECT_GRACE_MS`. See `.env.example`.
Redis is optional: with `REDIS_URL` the Socket.IO Redis adapter and a shared idempotency cache are used; without it everything runs in memory (single node).

## Architecture
```
src/game-engine/        pure rules + robot AI (no I/O)
src/entities/           EntitySchemas
src/core/               EventBus, KV (Redis|memory), TokenService (JWT + hashed rotating refresh), guards, audit
src/modules/
  auth users profiles admin roles permissions audit-logs reports settings health
  rooms      room lifecycle, robot fill timer (quick = immediate, robotsAllowed=false = never)
  game       GameService: lock -> actionId idempotency -> engine -> transaction -> event bus
  recorders  cards bidding trump tricks scoring: normalized rows written in the same transaction
  robot      RobotTurnService / Decision / Bidding / Trump / CardPlay / Timeout wrapping the engine robot API
  socket     JWT gateway, per-user private `gameState`, admin channel
  chat notifications leaderboard
```
Rules of the road:
* Humans (REST or socket), robots and timeout autoplay all call `GameService.applyAction`, so validation, locking, idempotency and persistence are identical.
* `actionId` is mandatory; replays return `409 DUPLICATE_ACTION`. Rejected actions are written to `game_audit_logs`.
* Game state is a JSONB snapshot (`games.snapshot`) with optimistic `version`, plus normalized rows (`bid_history`, `card_plays`, `tricks`, `game_scores`, `game_results`, `game_history`, ...).
* Hands are only ever sent to their owner (`gameState`, `reconnectState`, `GET /games/:id/state`). Admin sockets/REST get the public state; the hidden trump suit is only visible to the declarer until revealed.
* Disconnect keeps the seat and state; `reconnectState` is sent on reconnect. An idle or disconnected player is auto-played after `TURN_TIMEOUT_SECONDS`.
* Timers for robot filling and turn timeouts are rebuilt from the database on boot.

See `../CONTRACT.md` for the REST and socket contract.

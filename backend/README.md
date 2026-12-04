# Moto Discovery — Backend API

REST + WebSocket backend for **Moto Discovery**, a platform that connects passengers with nearby motorcycle-taxi drivers in Rwanda.

**Stack:** Node.js 20+, Express 5, TypeScript, PostgreSQL 16, Prisma ORM, Socket.IO, Zod, JWT, Swagger.

---

## 1. Quick start

### Easiest: one command, nothing else to install

Needs only Node.js 20+. No PostgreSQL install, no Docker, no database password.

```bash
npm install                     # once
copy .env.example .env          # once (macOS/Linux: cp .env.example .env)
npm run local                   # every time you want to run the backend
```

`npm run local` starts a private PostgreSQL inside the project (folder `.local-db/`, port 5433), creates the tables, loads the demo data the first time, refreshes the demo drivers' GPS, and starts the API on http://localhost:4000. The very first run takes a few minutes; after that about 40 seconds. Press **Ctrl+C** to stop everything. Delete `.local-db/` to start again from empty demo data.

For tests or Prisma Studio, run `npm run local -- --db-only` in one terminal and `npm test` / `npm run db:studio` in another.

> With `npm run local`, set `DATABASE_URL` in `.env` to `postgresql://moto:moto@localhost:5433/moto_discovery?schema=public` so the other commands (`db:studio`, `demo:locations`...) use the same database.

### Or: Docker / your own PostgreSQL

```bash
# 1. install dependencies (also generates the Prisma client)
npm install

# 2. configure
cp .env.example .env            # Windows: copy .env.example .env

# 3. start PostgreSQL (Docker), or use your own and edit DATABASE_URL in .env
docker compose up -d

# 4. create the tables and load demo data
npx prisma migrate deploy
npm run db:seed

# 5. run the API
npm run dev
```

| URL | What |
|---|---|
| http://localhost:4000/health | Server + database check |
| http://localhost:4000/docs | **Swagger UI** — try every endpoint in the browser |
| http://localhost:4000/api/v1 | API base URL |

**Demo accounts** (from the seed — password `Password123` unless noted; dev OTP is `123456`):

| Who | Login |
|---|---|
| Super admin | `superadmin@motodiscovery.rw` / `SuperAdmin#2026` |
| Admin | `admin@motodiscovery.rw` |
| Passenger (Alice) | `+250700000001` |
| Driver (Eric, verified) | `+250700000101` |
| Search point (Kigali) | `lat=-1.9536`, `lng=30.0927` |

> Seeded GPS positions go **stale after 5 minutes** (a business rule). Run `npm run demo:locations` right before demonstrating discovery.

## 2. Scripts

| Command | Does |
|---|---|
| `npm run local` | **Everything in one command**: built-in database + migrations + demo data + API |
| `npm run dev` | Start the API with auto-reload (database must already be running) |
| `npm run build` / `npm start` | Compile to `dist/` and run in production |
| `npm test` | Unit + integration tests (Jest + Supertest) |
| `npm run db:migrate` | Create a new migration after editing `schema.prisma` |
| `npm run db:deploy` | Apply migrations |
| `npm run db:seed` | Reset demo data |
| `npm run db:studio` | Open Prisma Studio (visual DB browser) |
| `npm run demo:locations` | Make seeded drivers' GPS fresh again |
| `npm run demo:socket` | Live real-time messaging demo in the terminal |

### Tests

Unit tests need no database. The integration test needs an empty, migrated test database:

```bash
docker exec moto-discovery-db createdb -U moto moto_discovery_test   # or pgAdmin
# macOS/Linux:
DATABASE_URL=postgresql://moto:moto@localhost:5432/moto_discovery_test npx prisma migrate deploy
# Windows PowerShell:
#   $env:DATABASE_URL="postgresql://moto:moto@localhost:5432/moto_discovery_test"; npx prisma migrate deploy
npm test
```

Tests always use `moto_discovery_test` (or `TEST_DATABASE_URL`), never your dev database. If it is unreachable, the integration tests are skipped and the unit tests still run.

### Postman

Import `docs/Moto-Discovery.postman_collection.json`. Run the folders in order: tokens and ids are saved automatically, and each request has a pass/fail test.

## 3. Project structure

```
prisma/
  schema.prisma              database models (the single source of truth)
  migrations/                SQL that creates/changes tables
  seed.ts                    demo data
src/
  server.ts                  entry point: HTTP server + WebSocket
  app.ts                     Express app: middleware order + route mounting
  config/env.ts              validated environment variables
  config/permissions.ts      admin roles → permissions (RBAC)
  middleware/                auth, validation, rate-limit, error handler
  lib/                       prisma client, JWT, geo maths, crypto, phone, pagination
  services/                  SMS/e-mail delivery, encrypted KYC storage
  realtime/                  Socket.IO server + emitter
  docs/openapi.ts            Swagger specification
  modules/                   one folder per feature:
    auth/  users/  drivers/  discovery/  passengers/
    reports/  messaging/  notifications/  admin/
tests/unit, tests/integration
scripts/                     demo helpers
docs/                        Postman collection + STUDY_GUIDE.md
```

Each module follows **routes → service → database**: routes handle HTTP (validation, permissions), services hold the business rules, Prisma talks to PostgreSQL.

## 4. API overview (`/api/v1`)

| Module | Endpoints |
|---|---|
| Auth | `POST /auth/register`, `/auth/otp/request`, `/auth/otp/verify`, `/auth/login`, `/auth/google`, `/auth/refresh`, `/auth/logout`, `/auth/password/forgot`, `/auth/password/reset`, `/auth/password/change`, `GET /auth/me` |
| Users | `PATCH /users/me`, `POST /users/me/roles` |
| Driver (self) | `POST/GET/PATCH /drivers/me`, `PUT /drivers/me/motorcycle`, `PATCH /drivers/me/availability`, `PUT /drivers/me/location`, `PATCH /drivers/me/location-sharing`, `POST/GET /drivers/me/kyc`, `GET /drivers/me/kyc/documents/:id`, `GET /drivers/me/contacts`, `GET /drivers/me/passengers` |
| Discovery (guests allowed) | `GET /discovery/drivers/nearby`, `GET /discovery/drivers`, `GET /drivers/:id` |
| Passenger | `GET/PATCH /passengers/me`, `POST /passengers/me/contacts`, `GET /passengers/me/recent`, `PUT /passengers/me/location`, `PATCH /passengers/me/location-sharing` |
| Reports | `POST /reports`, `GET /reports/mine` |
| Messaging | `POST/GET /conversations`, `GET/POST /conversations/:id/messages`, `POST /conversations/:id/read` |
| Notifications | `GET /notifications`, `PATCH /notifications/:id/read`, `POST /notifications/read-all` |
| Admin | `GET /admin/dashboard`, `GET /admin/drivers[/:id]`, `POST /admin/drivers/:id/approve|reject`, `GET /admin/kyc/documents/:id`, `POST /admin/users/:id/suspend|reactivate`, `GET /admin/passengers[/:id]`, `GET /admin/reports[/:id]`, `PATCH /admin/reports/:id/status`, `POST /admin/reports/:id/notes`, `GET /admin/audit-logs`, `GET/POST /admin/admins` |

**WebSocket** (Socket.IO, same port, `auth: { token }`): client sends `message:send`, `conversation:read`, `typing`, `driver:location`, `passenger:location`; server pushes `message:new`, `message:delivered`, `message:read`, `typing`, `notification:new`, `account:suspended`, `passenger:location`, `passenger:location:stopped`.

**Response format:** success → `{ "data": ..., "meta"?: ... }` · error → `{ "error": { "code", "message", "details"? } }`.

## 5. Business rules and where they are enforced

| Rule | Where |
|---|---|
| Verification status ≠ account status | Separate columns: `drivers.verificationStatus`, `users.accountStatus` |
| Unverified drivers discoverable but flagged | `trustFor()` in `driver.presenter.ts` adds `trustLevel` to every result |
| Suspended drivers never discoverable | `WHERE u."accountStatus" = 'ACTIVE'` in `discovery.service.ts`; suspension also sets `isOnline=false` |
| Only online + recent location = available | `isOnline`, `lastLocationAt >= now − 5 min` in the discovery query |
| Driver controls location sharing | `PATCH /drivers/me/location-sharing`; when off, the position is erased and updates are refused |
| Conversation privacy | `getConversationForParticipant()`: every chat query includes "I am the passenger OR the driver" |
| Admin actions permission-controlled + audited | `requirePermission()` on every admin route; `audit()` in the same DB transaction |
| Guests can browse, not contact | `optionalAuthenticate` on discovery + public driver profile; calling/messaging/reporting still use `authenticate` |
| Passenger location shared only with drivers they contacted (last 2 h) | `driversToShareWith()` in `passengers.service.ts`; passenger can switch it off (position erased) |
| Password reset needs a fresh code and signs out every old session | `resetPassword()` in `auth.service.ts` (`PASSWORD_RESET` OTP + `revokeAllForUser`) |
| Backend enforces everything | All checks are server-side; suspension is checked on every request and socket event |

## 6. Production notes

- Set `NODE_ENV=production`, strong random `JWT_*` secrets and `KYC_ENCRYPTION_KEY`, and **leave `OTP_DEV_CODE` empty** (the server refuses to start otherwise).
- Plug a real SMS/e-mail provider into `src/services/delivery.ts`.
- For very large fleets, the discovery query can switch to PostGIS (`ST_DWithin` + GiST index) without changing the API.

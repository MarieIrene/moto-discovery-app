# Moto Discovery Backend — Study Guide & Live-Session Script

This guide assumes you know **nothing** about backend. Read it top to bottom once, then use **Part 7** as your script during the live session and **Part 8** to prepare for questions.

---

## Part 1 — Backend in 5 minutes

Your mobile app (the frontend) currently keeps all data **on the phone**. That's why each phone only sees its own fake drivers. A **backend** is a program running on a server that:

1. **stores the shared data** (all drivers, passengers, messages) in a **database**;
2. **answers requests** from every phone ("give me drivers near me");
3. **enforces the rules** (a suspended driver must never appear, even if someone hacks the app).

### The words you need

| Word | Meaning | In our project |
|---|---|---|
| **Server** | A program that waits for requests and answers them | `src/server.ts`, listens on port 4000 |
| **API** | The list of questions the server can answer | everything under `/api/v1/...` |
| **Endpoint** | One specific question: a **method + a path** | `GET /api/v1/discovery/drivers/nearby` |
| **HTTP method** | The kind of action | `GET` read · `POST` create · `PUT` replace · `PATCH` modify · `DELETE` remove |
| **JSON** | The text format requests and answers use | `{ "isOnline": true }` |
| **Status code** | A number saying how it went | 200 OK · 201 Created · 204 No content · 400 bad input · 401 not logged in · 403 not allowed · 404 not found · 409 conflict · 429 too many requests · 500 server bug |
| **Database** | Where data lives permanently, in **tables** (like Excel sheets) | PostgreSQL |
| **ORM** | A library that lets us talk to the database with TypeScript instead of raw SQL | Prisma |
| **Middleware** | A function that runs *before* the endpoint (a security guard at the door) | `authenticate`, `validate`, `requirePermission` |
| **Token (JWT)** | A signed "badge" the app receives after login and shows with every request | `Authorization: Bearer eyJhbGci...` |
| **WebSocket** | A connection that stays open so the server can *push* messages instantly | Socket.IO, for chat |

### What happens when a passenger opens the "Nearby" tab

```
Phone                                Server                                   Database
  │  GET /api/v1/discovery/drivers/nearby?lat=-1.95&lng=30.09                    │
  │  Authorization: Bearer <token>                                               │
  │ ───────────────────────────────▶ helmet  (adds security headers)             │
  │                                  cors    (is this app allowed to call?)      │
  │                                  rate limit (not spamming?)                  │
  │                                  authenticate (valid token? suspended?) ───▶ │ SELECT user
  │                                  validate (lat/lng are real numbers?)        │
  │                                  route handler → discovery.service ────────▶ │ geo SQL query
  │ ◀─────────────────────────────── 200 { data: [ drivers sorted by distance ] }│
```

If anything fails on the way (bad token, bad input…), the request jumps straight to the **error handler**, which answers with one consistent format:
```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Some fields are missing or invalid", "details": [...] } }
```

---

## Part 2 — Architecture and project structure

```
moto-discovery-backend/
├── prisma/
│   ├── schema.prisma        ← THE DATABASE DESIGN (read this first)
│   ├── migrations/          ← SQL files that create the tables
│   └── seed.ts              ← demo data
├── src/
│   ├── server.ts            ← starts everything (HTTP + WebSocket)
│   ├── app.ts               ← Express app: middleware order + which router handles which URL
│   ├── config/              ← env.ts (settings, validated) · permissions.ts (who may do what)
│   ├── middleware/          ← auth.ts · validate.ts · rateLimit.ts · errorHandler.ts
│   ├── lib/                 ← small reusable tools: prisma client, jwt, geo maths, crypto, phone, pagination
│   ├── services/            ← talking to the outside: SMS/e-mail, encrypted file storage
│   ├── realtime/            ← WebSocket server (socket.ts) + emitter.ts
│   ├── docs/openapi.ts      ← Swagger documentation
│   └── modules/             ← ONE FOLDER PER FEATURE
│       ├── auth/            register, OTP, login, Google, tokens
│       ├── users/           edit my account, add a role
│       ├── drivers/         driver profile, motorcycle, online/offline, location, KYC
│       ├── discovery/       find nearby drivers
│       ├── passengers/      passenger profile, call a driver, recent
│       ├── reports/         report a driver
│       ├── messaging/       conversations + messages
│       ├── notifications/   the bell icon
│       └── admin/           dashboard, verification, suspension, reports, audit logs
└── tests/                   unit tests + full end-to-end test
```

### The layered architecture (say this in the session)

Every module has the same three layers:

| Layer | File | Job | Analogy |
|---|---|---|---|
| **Route** | `*.routes.ts` | Receives HTTP, runs guards (auth, permissions, validation), calls the service, sends JSON back | Receptionist |
| **Service** | `*.service.ts` | The **business rules** ("only PENDING drivers can be approved") | Manager |
| **Data** | Prisma (`lib/prisma.ts`) | Reads/writes PostgreSQL | Archive room |

**Why:** each layer has one job, so code is easy to find, test and change. The messaging service, for example, is used by both the REST routes and the WebSocket — the rules are written once.

### Key technical decisions (and why)

| Decision | Why |
|---|---|
| **Express 5 + TypeScript** | Express is the most common Node framework (simple to explain). TypeScript catches mistakes before running. Express 5 automatically forwards errors from `async` handlers to the error handler. |
| **PostgreSQL + Prisma** | Relational data (users → drivers → motorcycles) fits SQL. Prisma gives typed queries and versioned migrations. |
| **Haversine + bounding box instead of PostGIS** | Works on *any* PostgreSQL (no extension to install), fast thanks to an index, and easy to explain. The brief allows "PostGIS **or an appropriate geographical querying solution**". Switching to PostGIS later only changes one function. |
| **Zod validation** | Each endpoint declares the exact data it accepts; everything else is rejected with 400 before our code runs. |
| **Short access token (15 min) + rotating refresh token (30 days)** | A stolen access token is useless quickly; refresh tokens are stored hashed and can be revoked. |
| **Socket.IO for chat** | Real-time push, automatic reconnection, rooms per user. |
| **Roles AND permissions** | Routes ask for a *permission* (`drivers:verify`), not a role. Changing who can do what = edit one file (`config/permissions.ts`). |
| **Audit log in the same transaction** | An admin action can't happen without being recorded. |
| **Separate `verificationStatus` and `accountStatus`** | Required by the brief: "verified?" and "allowed to use the app?" are different questions. |

---

## Part 3 — Every module explained

### 3.1 Authentication (`modules/auth`)

**Register** — `POST /auth/register`
- Body: `fullName`, `phone` and/or `email`, optional `password`, `accountType` = PASSENGER / DRIVER / BOTH.
- The phone is cleaned to one format (`0788 123 456` → `+250788123456`) by `lib/phone.ts`.
- Password is **hashed with bcrypt** (we never store the real password; even we can't read it).
- In ONE **transaction**, we create the user + passenger profile and/or driver profile.
- A 6-digit **OTP** is sent to the phone to prove it's really theirs.

**OTP** — `POST /auth/otp/request`, `POST /auth/otp/verify` (`otp.service.ts`)
- Code stored **hashed**, expires in 5 minutes, max 5 wrong tries, new code cancels the old one, 1 code per 30 s.
- In development every code is `123456` (`OTP_DEV_CODE`) and the "SMS" is printed in the terminal. In production the server *refuses to start* if that dev code is set.
- `request` answers the same message whether the account exists or not → attackers can't discover who is registered.
- Correct code → phone marked verified → user receives **tokens**.

**Password login** — `POST /auth/login` with phone or e-mail. Same error for "unknown user" and "wrong password" (no hints to attackers). Requires a verified phone or e-mail.

**Google (Gmail) login** — `POST /auth/google` with the `idToken` the app gets from Google. We verify Google's signature with `google-auth-library`, then find or create the user. Needs `GOOGLE_CLIENT_ID` in `.env`.

**Tokens** (`token.service.ts`)
- **Access token** = JWT, 15 min, contains the user id. Sent on every request.
- **Refresh token** = long random string, 30 days, stored **hashed** in `refresh_tokens`. Used only at `POST /auth/refresh` to get a new pair.
- **Rotation:** each refresh token works once. If an *already used* token comes back, someone probably stole it → we revoke **all** sessions of that user.
- `POST /auth/logout` revokes the refresh token.

**Auth middleware** (`middleware/auth.ts`)
- `authenticate`: checks the token, then **loads the user from the database on every request**. So if an admin suspends someone, they are blocked on their very next request (not 15 minutes later).
- `requireRole('DRIVER')`: only drivers pass.
- `requirePermission('drivers:verify')`: only admins with that permission pass.

**Roles:** `PASSENGER`, `DRIVER`, `ADMIN`, `SUPER_ADMIN`. A user can have several (the app's "Both" option). Users can add PASSENGER/DRIVER to themselves (`POST /users/me/roles`) but **never** ADMIN — only a super admin creates admins.

### 3.2 Drivers (`modules/drivers`)

| Endpoint | What it does | Rules enforced |
|---|---|---|
| `POST /drivers/me` | Become a driver + add motorcycle | Plate must look like `RC 123 A`; plate is unique |
| `GET /drivers/me` | My profile, incl. `visibleToPassengers: true/false` | — |
| `PATCH /drivers/me/availability` | Go online/offline | Can't go online if REJECTED, without motorcycle, or with location sharing off |
| `PUT /drivers/me/location` | Send GPS position | **Refused** if location sharing is off (privacy) |
| `PATCH /drivers/me/location-sharing` | Turn sharing on/off | OFF = position **erased** and driver goes offline |
| `POST /drivers/me/kyc` | Upload documents (ID, licence, selfie required) | JPEG/PNG/PDF only, max 5 MB, checked by real file bytes |
| `GET /drivers/me/kyc` | My submissions + status | — |
| `GET /drivers/me/contacts` | Passengers who called me ("Activity" tab) | — |

**KYC security** (`services/kycStorage.ts`): files are **encrypted (AES-256-GCM)** before being written to a **private** folder, with **random file names**. They're never public URLs; they can only be downloaded through an authenticated endpoint by the owner or an admin with `kyc:read` — and every admin view is written to the audit log.

**Verification flow:**
```
UNVERIFIED ──(driver uploads KYC)──▶ PENDING ──(admin approves)──▶ APPROVED
                                        └────(admin rejects + reason)──▶ REJECTED ──(re-upload)──▶ PENDING
```

### 3.3 Discovery (`modules/discovery`) — the heart of the app

`GET /discovery/drivers/nearby?lat=-1.9536&lng=30.0927&radiusKm=3`

It runs **one SQL query** in two steps:
1. **Bounding box** — keep drivers whose latitude/longitude is inside a square around the passenger. There is an **index** on `(latitude, longitude)`, so the database finds them without reading the whole table.
2. **Haversine formula** — calculate the exact distance on the Earth's surface for those few drivers, keep those inside the circle, **sort by distance**.

The WHERE clause applies every business rule:
```sql
WHERE u."accountStatus" = 'ACTIVE'           -- suspended drivers never appear
  AND d."isOnline" = true                    -- offline drivers never appear
  AND d."locationSharingEnabled" = true      -- the driver controls visibility
  AND d."lastLocationAt" >= now - 5 minutes  -- stale positions never appear
```
Unverified drivers **do** appear, but each result carries `trustLevel` (`VERIFIED` / `PENDING_VERIFICATION` / `UNVERIFIED`) and a `trustLabel` like *"Unverified driver — low trust"*, computed on the server so the app can't forget it. `verifiedOnly=true` hides them.

Also: radius is configurable (default 3 km, max 20 km in `.env`), `search` filters by name/area/plate, each result has `distanceKm` and an `etaMinutes` estimate, and the user never sees themself.

`GET /discovery/drivers` = the "All" tab: every non-suspended driver, paginated, with `isAvailable`.
`GET /drivers/:id` = one driver's public profile (no phone number; distance if you pass lat/lng).

### 3.4 Passengers (`modules/passengers`)

- `GET/PATCH /passengers/me` — home area, preferred radius.
- `POST /passengers/me/contacts` — the **Call** button. Returns the driver's phone and records the contact. Phone numbers appear **only here**, never in lists → it's hard to scrape every driver's number, and every reveal is logged.
- `GET /passengers/me/recent` — the **Recent** tab: last contact with each driver.

### 3.5 Reports (`modules/reports` + admin)

- `POST /reports` — reason (`UNSAFE_DRIVING`, `HARASSMENT`, `OVERCHARGING`, `NO_SHOW`, `FAKE_PROFILE`, `OTHER`) + description (≥10 chars). Only one open report per passenger per driver (anti-spam → 409).
- Lifecycle, enforced as a **state machine** (`REPORT_TRANSITIONS` in `admin.service.ts`):
```
OPEN ──▶ UNDER_REVIEW ──▶ RESOLVED
  └──────────┴──────────▶ DISMISSED          (closing requires a note)
```
- The reporter gets a notification on every status change.

### 3.6 Messaging (`modules/messaging` + `realtime/socket.ts`)

- One **conversation** per passenger–driver pair (unique in the database). Passengers start it (`POST /conversations`), both can write.
- **Privacy:** every function first calls `getConversationForParticipant(id, me)`, which only finds the conversation if I'm the passenger or the driver in it. Otherwise → **404** (we don't even confirm it exists).
- **Status tracking:** `createdAt` = sent · `deliveredAt` = reached the other device (set immediately if they're connected, or when they load the chat) · `readAt` = they opened it (`POST /conversations/:id/read`).
- **Real-time:** the phone connects with Socket.IO using its token. Every user joins a room `user:<id>`. When a message is saved, the server emits `message:new` to the recipient's room → it appears instantly. Read receipts (`message:read`), delivery (`message:delivered`) and `typing` work the same way.
- If the recipient is offline, a `NEW_MESSAGE` **notification** is stored for them.
- History is **cursor-paginated** (`?before=<messageId>`) — the right way for chats that grow forever.

### 3.7 Notifications (`modules/notifications`)

Stored in the `notifications` table **and** pushed live (`notification:new`). Types: `VERIFICATION_UPDATE`, `ACCOUNT_STATUS`, `NEW_MESSAGE`, `REPORT_STATUS`. OTP codes go by SMS/e-mail through `services/delivery.ts` (console in dev; plug Africa's Talking/Twilio/SMTP in production — only that file changes). Endpoints: list (with unread count), mark one read, mark all read.

### 3.8 Administration (`modules/admin`)

| Feature | Endpoint | Permission |
|---|---|---|
| Dashboard numbers | `GET /admin/dashboard` | `dashboard:read` |
| Driver list (filters: verification, account, online, search) + detail | `GET /admin/drivers`, `/admin/drivers/:id` | `users:read` |
| Approve / reject KYC (reason required) | `POST /admin/drivers/:id/approve` · `/reject` | `drivers:verify` |
| View a KYC document (audited) | `GET /admin/kyc/documents/:id` | `kyc:read` |
| Suspend / reactivate any user | `POST /admin/users/:id/suspend` · `/reactivate` | `users:suspend` |
| Passengers list + detail | `GET /admin/passengers`, `/admin/passengers/:id` | `users:read` |
| Reports: list, detail, status, notes | `/admin/reports...` | `reports:read` / `reports:manage` |
| Audit log | `GET /admin/audit-logs` | `audit:read` |
| Manage admins | `GET/POST /admin/admins` | `admins:manage` (super admin only) |

Every state-changing admin action does 4 things **inside one transaction**: check the current state is valid → change it → write an **audit log** row → notify the affected user.

**Suspending** a user: status → SUSPENDED, driver → offline, all refresh tokens revoked, user notified, socket told `account:suspended`. Effects are immediate because `authenticate` checks status on every request. Safety rules: you can't suspend yourself, nobody can suspend a super admin, only a super admin can suspend an admin.

---

## Part 4 — The database

### 4.1 Tables (15)

| Table | Stores | Key columns |
|---|---|---|
| `users` | Every person (passenger, driver, admin) | phone (unique), email (unique), passwordHash, roles[], **accountStatus** |
| `passenger_profiles` | Passenger settings | userId (1-to-1), preferredRadiusKm |
| `drivers` | Driver profile + live state | userId (1-to-1), **verificationStatus**, isOnline, locationSharingEnabled, latitude, longitude, lastLocationAt |
| `motorcycles` | The bike | driverId (1-to-1), plateNumber (unique) |
| `kyc_submissions` | One upload batch | driverId, status, reviewedBy, reviewNote |
| `kyc_documents` | One file's metadata | type, storageKey (random), mimeType, sha256 |
| `otp_codes` | Pending codes | target, codeHash, attempts, expiresAt |
| `refresh_tokens` | Login sessions | tokenHash, expiresAt, revokedAt, replacedById |
| `contact_history` | Calls/messages to drivers | passengerId, driverId, type |
| `reports` | Complaints | reporterId, driverId, reason, status |
| `report_notes` | Admin notes on reports | reportId, authorId, body |
| `conversations` | Chat between 2 people | passengerId, driverUserId (unique pair), lastMessageAt |
| `messages` | Chat messages | body, deliveredAt, readAt |
| `notifications` | In-app notifications | userId, type, readAt |
| `audit_logs` | Every admin action | actorId, action, targetType, targetId, reason |

### 4.2 Relationships (draw this if asked)

```
users 1──1 passenger_profiles
users 1──1 drivers 1──1 motorcycles
                drivers 1──* kyc_submissions 1──* kyc_documents
users 1──* refresh_tokens        users 1──* notifications        users 1──* audit_logs (as actor)
users(passenger) 1──* contact_history *──1 drivers
users(reporter)  1──* reports *──1 drivers        reports 1──* report_notes
users(passenger) 1──* conversations *──1 users(driver)        conversations 1──* messages
```

### 4.3 Design choices to mention

- **UUID ids** — can't be guessed (`/drivers/1`, `/drivers/2`… would let anyone enumerate).
- **Enums** (`AccountStatus`, `VerificationStatus`, `ReportStatus`…) — the database itself refuses invalid values like `'banned'`.
- **Unique constraints** — phone, e-mail, plate, one conversation per pair → duplicates are impossible even if two requests arrive at the same time.
- **Foreign keys with `ON DELETE CASCADE`** — deleting a user removes their profile, tokens, notifications…; no orphan rows.
- **CHECK constraints** — latitude must be −90…90, longitude −180…180 (in the migration).
- **Indexes** (lookup shortcuts, like a book index):
  - `drivers(isOnline, locationSharingEnabled, lastLocationAt)` and `drivers(latitude, longitude)` → discovery
  - `messages(conversationId, createdAt)` → chat history
  - `notifications(userId, readAt, createdAt)` → unread badge
  - `reports(status, createdAt)`, `audit_logs(createdAt)` → admin lists
- **Sensitive data hashed/encrypted:** passwords (bcrypt), OTPs and refresh tokens (SHA-256), KYC files (AES-256-GCM).
- **Transactions** — several writes that must succeed or fail together (register user + profile; approve driver + audit + notification; send message + update conversation).
- **Migrations** — `prisma/migrations/.../migration.sql` is the exact SQL that builds the schema; anyone can recreate the identical database with `npx prisma migrate deploy`. Changing the schema = edit `schema.prisma` → `npm run db:migrate` → new migration file.
- **Pagination** — lists return `{ data, meta: { page, limit, total, totalPages } }`, max 100 per page.

---

## Part 5 — Security summary (one slide's worth)

1. Passwords bcrypt-hashed; OTP and refresh tokens SHA-256-hashed; KYC files AES-encrypted.
2. Short JWT + rotating, revocable refresh tokens with reuse detection.
3. Account status checked on **every** request and socket event.
4. Role + permission checks on every protected route; users can't self-promote to admin.
5. Zod validation on every input; Prisma parameters → no SQL injection.
6. Rate limiting on login/OTP (brute force and SMS abuse).
7. Helmet security headers, CORS whitelist, 100 kB JSON limit.
8. Conversation privacy; phone numbers only revealed on "Call", and logged.
9. No account enumeration (same answers for existing/non-existing accounts).
10. Admin actions audited in the same transaction.

---

## Part 6 — Running it on your laptop (step by step)

You need: **Node.js 20+**, **Docker Desktop** (easiest way to get PostgreSQL) — or PostgreSQL installed directly — and **Postman**.

```bash
cd moto-discovery-backend
npm install                       # downloads libraries, generates Prisma client
cp .env.example .env              # Windows CMD: copy .env.example .env
docker compose up -d              # starts PostgreSQL in Docker
npx prisma migrate deploy         # creates the 15 tables
npm run db:seed                   # loads demo data
npm run dev                       # → "Moto Discovery API running on http://localhost:4000"
```

Open http://localhost:4000/docs and http://localhost:4000/health. Done.

**No Docker?** Install PostgreSQL, create a user `moto` / password `moto` and database `moto_discovery` (pgAdmin can do it), or change `DATABASE_URL` in `.env` to match yours.

**Common problems**

| Message | Fix |
|---|---|
| `Invalid environment configuration` | `.env` missing → `cp .env.example .env` |
| `Can't reach database server` | Docker not running → open Docker Desktop, `docker compose up -d` |
| `Port 5432 already in use` | You already have PostgreSQL installed: stop it, or use it directly |
| Discovery returns `[]` | Seeded GPS is older than 5 min → `npm run demo:locations` |
| `@prisma/client did not initialize` | `npx prisma generate` |

**Rehearse once the evening before:** `npm run db:seed`, run the whole Postman collection (Runner), run `npm test`.

---

## Part 7 — LIVE SESSION SCRIPT

### Before they join (5 min)
1. `docker compose up -d` → `npm run db:seed` → `npm run demo:locations` → `npm run dev`.
2. Open: VS Code (project), browser tabs for `/docs` and `/health`, Postman with the collection imported, a terminal.
3. Optional second terminal: `npm run db:studio` (opens Prisma Studio at http://localhost:5555).

### Task 1 — "Explain your codebase" (≈5–7 min)

Say, while clicking through the folders in VS Code:

> "It's a Node.js + Express 5 + TypeScript REST API with PostgreSQL through Prisma, plus Socket.IO for real-time chat.
>
> `server.ts` starts the HTTP server and the WebSocket on the same port. `app.ts` sets up the middleware chain — Helmet, CORS, JSON parsing, logging, rate limiting — mounts the routers under `/api/v1`, and ends with a 404 handler and a global error handler so every error has the same JSON shape.
>
> The code is organised **by feature** in `src/modules`: auth, users, drivers, discovery, passengers, reports, messaging, notifications and admin. Each module has the same layers: the **routes** file handles HTTP — authentication, permission checks and Zod validation — and calls a **service**, which contains the business rules and talks to the database through Prisma.
>
> Cross-cutting things live outside modules: `middleware/` for auth, validation, rate-limit and errors; `config/` for validated environment variables and the role-to-permission map; `lib/` for small helpers like JWT, the Haversine distance and crypto; `services/` for SMS/e-mail and encrypted KYC storage; `realtime/` for the socket server."

Then pick **one request and follow it end-to-end** — this impresses reviewers most. Use discovery:
`discovery.routes.ts` (authenticate → validate lat/lng → handler) → `discovery.service.ts` (show the SQL and the WHERE clause with the 4 rules) → `driver.presenter.ts` (`trustFor`).

Finish with 3–4 **key decisions** from the table in Part 2: separate verification vs account status; status checked on every request; Haversine + bounding box with an index; audit log inside the same transaction.

### Task 2 — "Test and demonstrate your APIs" (≈10 min)

Use Postman, folders in order (each request shows a green test result):

1. **Health** → 200 (server + DB up).
2. **Auth:** register a new passenger → terminal shows the "SMS" → verify OTP `123456` → tokens. Show a wrong OTP → 400, invalid input → 400 with `details`, no token → 401. Login Alice, Eric, admin, super admin. Refresh → new tokens; reuse old refresh → 401 `REFRESH_REUSED` (explain theft detection).
3. **Driver:** go online, update location; passenger calling a driver endpoint → 403.
4. **Discovery (the star):** nearby → point out: sorted by distance, `trustLevel` on Patrick (unverified) and Diane (pending), and that Claude (suspended), Jean-Paul (offline), Olivier (stale GPS), Grace (sharing off) and Samuel (Musanze, too far) are **absent** — each one demonstrates a rule. Then `verifiedOnly=true`, 1 km radius, search by plate.
5. **Passenger:** call driver → phone returned → Recent.
6. **Reports:** create → duplicate → 409.
7. **Messaging:** start conversation, send, driver inbox shows `unreadCount`, driver loads → delivered, marks read; **admin reading the chat → 404** (privacy). Then in a terminal: `npm run demo:socket` to show messages arriving **in real time** and the read receipt.
8. **Admin:** passenger → 403; dashboard; pending drivers → approve Diane → approve again → 409; suspend Eric → **Eric disappears from discovery** → Eric's own token → 403 `ACCOUNT_SUSPENDED` → reactivate. Report OPEN → UNDER_REVIEW → note → RESOLVED → reopen → 409. Audit logs show everything. Admin → `/admin/admins` → 403; super admin → 200.
9. Optionally Swagger (`/docs`): "Authorize", paste a token, call an endpoint — shows the API is documented.
10. Terminal: `npm test` (unit + full journey test).

### Task 3 — "Check your database" (≈5 min)

Open **Prisma Studio** (`npm run db:studio`) or `psql`, and show:

1. `prisma/schema.prisma` — models, enums, relations, indexes (explain Part 4.3).
2. `prisma/migrations/.../migration.sql` — the real SQL, including the CHECK constraints.
3. Live data, proving the APIs really write to the database:
   - `users`: Eric's `accountStatus` after suspend/reactivate; Claude is SUSPENDED.
   - `drivers`: `verificationStatus` vs `isOnline` vs `lastLocationAt` — two separate statuses.
   - `refresh_tokens`: `tokenHash` (no plain tokens), `revokedAt`, `replacedById` chain.
   - `messages`: `deliveredAt`, `readAt`.
   - `audit_logs`: every admin action with actor and reason.
   - `kyc_documents`: only metadata + random `storageKey`.

Useful SQL for `psql` (`docker exec -it moto-discovery-db psql -U moto moto_discovery`):
```sql
\dt                                   -- list tables
\d drivers                            -- columns + indexes of a table
SELECT "fullName", "accountStatus", roles FROM users;
SELECT u."fullName", d."verificationStatus", d."isOnline", d."lastLocationAt"
  FROM drivers d JOIN users u ON u.id = d."userId";
SELECT action, "targetType", reason, "createdAt" FROM audit_logs ORDER BY "createdAt" DESC;
EXPLAIN SELECT id FROM drivers WHERE latitude BETWEEN -2 AND -1.9;   -- shows the index is used
```

---

## Part 8 — Questions they may ask (with answers)

**Why Express and not NestJS?** Both were allowed. Express is lighter and every step is explicit, which made it easier to control and explain. I still used a NestJS-like structure: modules, a service layer, validation and guard-style middleware.

**Why Prisma?** Type-safe queries (TypeScript knows every column), a readable schema file, and versioned migrations. For the geo query I used Prisma's `$queryRaw` with tagged templates, so values are still sent as parameters — no SQL injection.

**Why not PostGIS?** The brief accepts "an appropriate geographical querying solution". Haversine with a bounding-box pre-filter on an indexed lat/lng runs on any PostgreSQL, is fast at city scale, and I verified with `EXPLAIN` that it uses the index. If the fleet grows to hundreds of thousands, I'd switch to PostGIS `geography` + GiST index + `ST_DWithin` — only `findNearbyDrivers` changes.

**How do you stop a suspended driver from appearing?** Three layers: the discovery SQL filters `accountStatus = 'ACTIVE'`; suspension sets `isOnline = false`; and `authenticate` checks status on every request, so the driver can't even send location updates.

**What is "stale location"?** If a driver's last GPS update is older than `LOCATION_STALE_MINUTES` (5 min), we treat their position as unreliable (phone off, no network) and hide them, even if `isOnline` is still true.

**How do drivers control location sharing?** `PATCH /drivers/me/location-sharing`. When off, the stored position is deleted, the driver goes offline, and the server *rejects* any location update.

**Why is the access token short and what is refresh-token rotation?** A JWT can't be cancelled once issued, so we keep it short (15 min). The refresh token lives in the DB (hashed), so it can be revoked. Each refresh token works once; reusing an old one means theft, so we revoke all the user's sessions.

**If the access token is still valid for 15 min, can a suspended user keep working?** No — `authenticate` reloads the user from the database on every request and rejects SUSPENDED accounts immediately. Sockets are also re-checked on every event.

**How do you guarantee users only see their own conversations?** Every messaging query includes `OR: [{ passengerId: me }, { driverUserId: me }]`. If you're not a participant, the conversation "doesn't exist" (404). Same function is used by REST and WebSocket.

**How are messages delivered in real time?** Socket.IO. On connection the token is verified in the handshake and the socket joins room `user:<id>`. After a message is saved, we emit to the recipient's room. If they're offline, a notification is stored instead and they get the message when they load the chat.

**What is a transaction and where do you use it?** A group of database writes that all succeed or all fail. Registration (user + profile), KYC submission (documents + status), approve/reject/suspend (change + audit + notification), sending a message (message + conversation timestamp), token rotation (new token + revoke old).

**How do you make admin actions auditable?** `audit()` writes to `audit_logs` inside the same transaction as the action — if the log fails, the action is rolled back. Even *viewing* a KYC document is logged. Reasons are mandatory for reject/suspend.

**How do permissions work?** `config/permissions.ts` maps each role to permissions; routes call `requirePermission('drivers:verify')`. ADMIN has everything except `admins:manage`, which only SUPER_ADMIN has.

**How are KYC documents secured?** Type checked by real bytes, 5 MB max, encrypted with AES-256-GCM, random filenames in a private folder, only downloadable through authenticated endpoints, admin views audited. In production I'd move them to a private S3 bucket — only `kycStorage.ts` changes.

**How do you validate input?** Zod schemas per endpoint, applied by the `validate` middleware. Wrong input → 400 `VALIDATION_ERROR` with the exact field and message. Phones are normalised to `+250…`, plates to `RC 123 A`.

**How do you handle errors?** Services throw `AppError(status, code, message)`. The global error handler turns those, Prisma errors (e.g. duplicate → 409), upload errors and bad JSON into the same JSON format. Unknown errors become 500 without leaking internals in production.

**Why are drivers' phone numbers not in the nearby list?** Privacy and anti-scraping. The number is returned only when a passenger taps Call, and that action is recorded (it also powers the Recent tab).

**How did you optimise queries?** Indexes for every frequent filter (listed in Part 4.3), pagination on all lists (max 100), bounding box before distance, `groupBy` for unread counts in one query instead of one per conversation, `$transaction([...])` to run count + list together.

**How did you test it?** Unit tests for pure rules (distance, phone/plate validation, availability, report transitions, permissions, encryption, file sniffing) and an end-to-end test with Supertest against a real test database that walks through register → OTP → driver online → discovery → chat privacy → report → admin suspension → token-reuse detection. Plus a Postman collection with 65 requests, each with assertions.

**What would you improve next?** PostGIS for very large scale; Redis adapter for Socket.IO when running several servers; push notifications (FCM) to phones; a real SMS provider; S3 for KYC files; CI pipeline running tests on every push.

**What happens to "Both" users?** One user, two roles, one passenger profile and one driver profile. Discovery excludes yourself, and you can't call, message or report yourself.

---

## Part 9 — Glossary

- **bcrypt** — slow, salted password hashing; designed to resist guessing.
- **Bounding box** — a rectangle around a point used to quickly pre-filter locations.
- **CORS** — browser rule about which websites may call the API.
- **Cursor pagination** — "give me messages before message X" (stable when new rows arrive).
- **E.164** — international phone format, e.g. `+250788123456`.
- **Haversine** — formula for distance between two GPS points on a sphere.
- **Helmet** — middleware adding HTTP security headers.
- **Index** — database structure that makes searching a column fast.
- **JWT** — JSON Web Token; signed data that proves who you are.
- **KYC** — "Know Your Customer"; identity verification documents.
- **Migration** — versioned SQL file that changes the database structure.
- **OTP** — one-time password (the 6-digit SMS code).
- **RBAC** — role-based access control.
- **Seed** — script that fills the database with demo data.
- **Transaction** — several writes treated as one (all or nothing).
- **Upsert** — "update if it exists, otherwise insert".

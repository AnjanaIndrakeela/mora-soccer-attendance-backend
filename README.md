# Mora Football — Backend

REST API for the Mora Football team attendance system: players check in by scanning a session QR code, admins and managers review attendance, and the API serves squad stats, tournaments, matches and rule-based squad recommendations. Built with Node.js, Express 5, TypeScript, PostgreSQL and Prisma. The web app lives in the separate `MoraSoccer-Frontend` repository (Next.js).

## Tech stack

- [Node.js](https://nodejs.org) 20+ (ES modules), [Express](https://expressjs.com) 5, [TypeScript](https://www.typescriptlang.org)
- [PostgreSQL](https://www.postgresql.org) 17 + [Prisma](https://www.prisma.io) 7 (`@prisma/adapter-pg`)
- Auth: JWT in an httpOnly cookie (`jsonwebtoken`), `bcrypt` password hashing, `express-rate-limit`
- Validation: [Zod](https://zod.dev)
- `qrcode` for session QR codes, `multer` + [Cloudinary](https://cloudinary.com) for profile pictures, [Resend](https://resend.com) for password-reset emails
- Tests: [Vitest](https://vitest.dev) + [Supertest](https://github.com/ladjs/supertest)

## Getting started

Prerequisites: Node.js 20+, npm, and Docker (for the local database).

```bash
npm install                 # also runs `prisma generate`
cp .env.example .env        # then fill in JWT_SECRET and QR_TOKEN_SECRET (see below)
npm run db:up               # start PostgreSQL in Docker
npm run db:migrate          # apply migrations
npm run db:seed             # optional: demo data
npm run dev
```

Generate the two secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

The API starts on http://localhost:8000 (`curl http://localhost:8000/health`).

### Demo data

`npm run db:seed` **wipes the database** and creates 20 players, 8 weeks of finalized sessions, a session in progress right now (for trying QR check-in), an upcoming session, tournaments and matches. It refuses to run with `NODE_ENV=production`.

For adding a repeatable demo roster and rule-based squad examples without clearing existing records, run `npm run db:seed:demo`. It adds 20 demo players, past match performance, an upcoming match with availability examples, and set-piece events. The demo admin is `admin@morasoccer.lk` / `admin12345` when that account is newly created; an existing admin account keeps its current password.

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@morasoccer.lk` | `admin12345` |
| Player (confirmed) | `kasun@morasoccer.lk` | `player12345` |
| Player (awaiting confirmation) | `tharindu@morasoccer.lk` | `player12345` |
| Manager (confirmed) | `nuwan@morasoccer.lk` | `player12345` |

Override the admin with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`.

### Roles

- **Admin**: manages the roster, sessions, tournaments and matches, and confirms sign-ups.
- **Player**: submits attendance through that session's Google Form using their roster index number. They do not need a system account; submissions wait for manager/admin approval.
- **Manager**: approves or rejects check-ins for players in their own batch (the `batch` on their roster entry, compared case-insensitively). An admin assigns the manager role to a confirmed roster account. Managers can't review their own check-in, change finalized sessions, or end, finalize or "approve all".

### Google Forms attendance

When an admin opens a session's QR dialog, the backend creates a dedicated Google Form for that session. Each form contains exactly three questions: index number (short answer), present/absent (dropdown), and special note (optional paragraph). The session is associated with the form ID, so the form needs no fourth session-identification question. The QR code and copyable link both open that form.

The QR/link first opens a small access gate. It releases the Google Form at exactly 30 minutes before the session; Google Apps Script then opens that form for responses. It closes 15 minutes after the session ends. The private Google responder URL is not included in the QR, so players use the session gate link. Apps Script sends each submitted response to the backend as a pending attendance record. A manager or admin reviews it in the existing session review screen; approving an `Absent` response records it as absent, and approving a `Present` response records it as present. Special notes and the submitted choice appear with the pending record. Form responses must match an active roster index number.

To enable the integration:

1. Create a Google Apps Script project under the account that should own the session forms, and copy `google-apps-script/AttendanceForms.gs` into it. Run `authorizeAttendanceForms` once from the editor and approve the requested permissions.
2. In **Project Settings → Script Properties**, add `SHARED_SECRET` with a long random value.
3. Deploy the script as a **Web app**, executing as the owner and allowing access to anyone. Put the deployment URL in backend `GOOGLE_FORMS_SCRIPT_URL`; set the same secret in `GOOGLE_FORMS_WEBHOOK_SECRET` and set `PUBLIC_API_URL` to the public backend origin.
4. Restart the backend. Open a session's QR dialog to create its Google Form. Existing sessions can be provisioned the same way.

The backend must be reachable from Google's servers for response delivery. A local `localhost` backend needs a temporary HTTPS tunnel for end-to-end testing. A one-time close trigger stops each form from accepting responses after the session window.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Dev server with auto-reload |
| `npm run build` / `npm run start` | Compile to `dist/` / run the build |
| `npm run typecheck` | Type-check without emitting |
| `npm test` | Integration tests (needs the Docker database running) |
| `npm run db:up` / `db:down` | Start / stop local PostgreSQL |
| `npm run db:migrate` | Create and apply a migration after editing `schema.prisma` |
| `npm run db:deploy` | Apply pending migrations (production) |
| `npm run db:seed` | Reset and load demo data |
| `npm run db:reset` | Drop the database and re-apply migrations (**deletes data**) |
| `npm run db:studio` | Browse data in Prisma Studio |
| `npm run create-admin -- <email> <password>` | Create an admin, or promote an existing user |

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | ✓ | PostgreSQL connection string |
| `JWT_SECRET` | ✓ | Signs login tokens |
| `QR_TOKEN_SECRET` | ✓ | Signs session QR tokens |
| `CLIENT_URL` | | Frontend URL (default `http://localhost:3000`). Used for CORS, QR links and reset-email links. |
| `PUBLIC_API_URL` | Google Forms | Public backend origin reachable by Apps Script; needed for form response delivery. |
| `GOOGLE_FORMS_SCRIPT_URL` | Google Forms | Deployed Apps Script web-app URL. When set, session QR codes use Google Forms and legacy player QR submissions are disabled. |
| `GOOGLE_FORMS_WEBHOOK_SECRET` | Google Forms | Long random value shared with Apps Script Script Properties as `SHARED_SECRET`. |
| `GOOGLE_CLIENT_ID` | Google sign-in | OAuth 2.0 Web client ID used to verify "Sign in with Google" ID tokens. Must match the frontend's `NEXT_PUBLIC_GOOGLE_CLIENT_ID`. Google sign-in is off when unset. |
| `PORT` | | Default `8000` |
| `NODE_ENV` | | `production` enables secure cookies and disables the dev fallbacks below |
| `CLOUDINARY_CLOUD_NAME` / `_API_KEY` / `_API_SECRET` | | Profile picture uploads. Without them, images are stored inline in the database as data URLs (up to 300 KB each in production; the frontend shrinks photos before uploading). |
| `RESEND_API_KEY` | prod | Password-reset emails. Without it, emails are printed to the server log. |
| `MAIL_FROM` | | Sender, e.g. `Mora Football <noreply@yourdomain>` (must be a domain verified in Resend) |

## How it works

### Accounts
- **Player** is a roster entry created by an admin. **User** is a login account. They are separate tables.
- Admins and managers are players too. Managers are promoted from confirmed players, so they are already linked to a roster entry; an admin links their own with `PUT /me/player`. Their dashboard then shows their personal stats.
- Sign-up asks for the whole player profile: photo, name, index number, batch, jersey number, position, birthday, contact number, height, weight, faculty and department. All of them are required. The index number must not be claimed already; if an admin already added it to the roster, sign-up only fills the details that are still empty. The account can log in straight away, but can't check in until an admin confirms the claim (`GET /users/pending`, `POST /users/:id/confirm`). Rejecting deletes the account so the entry can be claimed again. Admins can also delete a confirmed account from the player's page. The roster entry becomes inactive and gives up its index number (`…-DELETED-…`), so past team records stay correct while signing up again with the same email and index number starts a completely new account. Admin accounts can't be deleted this way.
- **Google sign-in:** the frontend's Google button returns an ID token (`credential`), which the backend verifies with `google-auth-library` against `GOOGLE_CLIENT_ID`. Signing up with Google still needs a claimable index number and admin confirmation; the email comes from the Google account, which must be verified, and no password is stored (the user can set one later with "Forgot password"). Logging in with Google matches the linked Google account, or links Google to an existing account with the same verified email the first time. Unknown Google accounts get a 404 asking them to sign up first.
- Login sets an httpOnly `token` cookie (JWT, 7 days, `SameSite=Lax`, `Secure` in production). The frontend proxies `/api/*` here, so the cookie is first-party.

### Sessions and QR check-in
1. **Create:** an admin creates a session. The server signs a legacy QR token; when the admin opens the QR dialog with Google Forms configured, it instead creates and stores a dedicated three-question Google Form.
2. **Show the QR:** `GET /sessions/:id/qr` returns a PNG data URL and SVG for the Google responder URL. The form accepts responses from 30 minutes before the start until 15 minutes after the end.
3. **Submit and review:** an Apps Script form-submit trigger posts the response to `/attendance/google-form-webhook`. An active roster index is matched and saved as `PENDING`; managers/admins approve or reject it. Approval of an `Absent` response records the player as absent. Finalizing still marks roster players with no attendance record absent.
4. **End:** `POST /sessions/:id/end` closes check-in. A session whose window has passed is treated as ended automatically.
5. **Review:** admins approve or reject each record (`PATCH /attendance/:id`) or use `POST /sessions/:id/approve-all`. They can also add a record by hand (`POST /sessions/:id/attendance`).
6. **Finalize:** `POST /sessions/:id/finalize` requires no pending records. It marks every active player without a record `ABSENT`, but only players who had joined by the session's end. Only finalized sessions count in stats.

**Attendance %** = approved records ÷ finalized sessions that ended after the player's `joinedAt`.

### Match reports and points
After a match, an admin saves its report with `PUT /matches/:id/report`: who played, each player's cards (0–2 yellow, 0–1 red) and the man of the match, who must be one of the players. Saving replaces the whole report, so corrections are simple.

Points are calculated from match reports and practice attendance whenever they're requested, never stored, so editing or deleting a report, match or session updates them straight away. The values live in `POINTS` in [src/services/points.service.ts](src/services/points.service.ts).

| Event | Points |
| --- | --- |
| Played a match | +3 |
| Man of the match | +7 |
| Each yellow card | −1 |
| Each red card | −2 |
| Attended a practice session | +1 |
| Missed a practice session | 0 |

A practice counts once its session is finalized and the player's record is approved. Fitness, match prep and other sessions count towards attendance % but earn no points.

## API

Public routes: `/health`, `/auth/register|login|logout|forgot-password|reset-password`, `GET /attendance/form-access/:sessionId` (the Google Form gate) and `POST /attendance/google-form-webhook` (authenticated by the `X-Google-Forms-Secret` header). The player, session, tournament, match and stats routes require an **admin or manager** login; players only submit attendance through the session's Google Form. 🔒 = admin only.

| Area | Endpoints |
| --- | --- |
| Health | `GET /health` |
| Auth | `POST /auth/register`, `POST /auth/login`, `POST /auth/google` `{ credential }`, `POST /auth/google/register` `{ credential, indexNo }`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/forgot-password`, `POST /auth/reset-password` |
| Me | `GET /me/profile`, `PATCH /me/profile` (multipart, `profilePic`; any role edits their own details, except index number and batch), `GET /me/home`, `GET /me/notifications`, `POST /me/notifications/read-all`, `POST /me/notifications/:id/read`, 🔒 `GET /me/player-options` (roster entries without an account), 🔒 `PUT /me/player` `{ playerId }` (the entry this admin plays as; `null` unlinks) |
| Sign-ups 🔒 | `GET /users/pending`, `POST /users/:id/confirm`, `DELETE /users/:id` (reject), `DELETE /users/:id/account` (admin: delete a confirmed player's or manager's login and retire their roster entry) |
| Players | `GET /players?sort=attendance\|points\|name\|number&limit=&search=&includeInactive=`, `GET /players/:id`, 🔒 `POST /players` (multipart, `profilePic`), 🔒 `PATCH /players/:id` (multipart), 🔒 `DELETE /players/:id` (soft delete) |
| Sessions | `GET /sessions?limit=&status=`, `GET /sessions/:id`, 🔒 `POST /sessions`, 🔒 `PATCH /sessions/:id`, 🔒 `DELETE /sessions/:id`, 🔒 `GET /sessions/:id/qr`, 🔒 `POST /sessions/:id/end`, 🔒 `GET /sessions/:id/attendance`, 🔒 `POST /sessions/:id/attendance`, 🔒 `POST /sessions/:id/approve-all`, 🔒 `POST /sessions/:id/finalize` |
| Attendance | `GET /attendance/form-access/:sessionId` (public gate: returns the form URL only inside the window), `POST /attendance/google-form-webhook` (Apps Script), `PATCH /attendance/:id` `{ status }` (admin, or manager for their batch), legacy `GET /attend/:sessionId?t=` and `POST /attend` `{ sessionId, token, present? }` (`present: false` reports an absence, which is recorded as `ABSENT` once approved) (disabled when `GOOGLE_FORMS_SCRIPT_URL` is set) |
| Tournaments | `GET /tournaments?upcoming=true\|false`, `GET /tournaments/:id`, 🔒 `POST /tournaments`, 🔒 `PATCH /tournaments/:id`, 🔒 `DELETE /tournaments/:id`, 🔒 `POST /tournaments/:id/matches` |
| Matches | `GET /matches?tournamentId=&friendlies=true`, `GET /matches/:id` (with report), 🔒 `POST /matches`, 🔒 `PATCH /matches/:id`, 🔒 `PUT /matches/:id/report` `{ appearances: [{ playerId, yellowCards, redCards }], manOfTheMatchId }`, 🔒 `DELETE /matches/:id` |
| Stats | `GET /stats/dashboard`, `GET /stats/attendance-trend?groupBy=session\|week&limit=&from=&to=`, `GET /stats/progress?from=&to=&atRiskThreshold=`, `GET /stats/points` (leaderboard + rules) |

- **Request formats:** session create/update takes `date` (`YYYY-MM-DD`) plus `startTime`/`endTime` as ISO datetimes with an offset. The frontend converts the team's local time to UTC.
- **Errors:** every error is JSON, `{ error, details? }`.
- **Rate limits:** login, register, forgot-password and reset-password are rate-limited per IP.
- **Private fields:** birthday, contact number and index number are only returned to admins and to the player themselves.

## Database

Schema: [prisma/schema.prisma](prisma/schema.prisma). Migrations are in `prisma/migrations/` and are committed. The generated client goes to `src/generated/prisma` (gitignored, regenerated on install and build). Import the shared client from `src/lib/prisma.ts`.

| Model | Purpose |
| --- | --- |
| `User` | Login account (`ADMIN` / `MANAGER` / `PLAYER`), optionally linked to one `Player`; `playerConfirmedAt` marks the admin's confirmation |
| `PasswordResetToken` | SHA-256 hash of a reset token, 45-minute expiry, single use |
| `Player`, `PlayerPosition` | Roster entry with physical profile fields and normalized primary/secondary positions; soft-deleted via `isActive` |
| `Session` | `SCHEDULED → ACTIVE → ENDED → FINALIZED`, with its signed `qrToken` |
| `AttendanceRecord` | One per player per session: `PENDING` / `APPROVED` / `REJECTED` / `ABSENT` |
| `Tournament`, `Match` | Match `result` is derived from the score when not given; `tournamentId` is null for friendlies; `manOfTheMatchId` links a player |
| `MatchAppearance` | One per player per match, with minutes, started/substitute status, goals, shots, coach rating and cards; cards and appearances continue to drive the existing points table |
| `PlayerAvailability` | Per-match availability and reason; injured, suspended and other unavailable players are excluded before recommendation scoring |
| `SetPieceEvent` | Our and opponent free kicks/penalties, always linked to one of our players (taker or goalkeeper), with normalized pitch coordinates or a penalty goal zone |
| `SquadPlan` | Coach-approved formation, starting XI, substitutes and override reason for a match |

All timestamps are `timestamptz` (UTC). Change the schema by editing `schema.prisma`, running `npm run db:migrate -- --name <what-changed>`, and committing the new migration folder.

## Rule-based squad recommendations

The Level 1 recommendation engine uses stored match records, role-specific performance weights, training attendance, availability and formation fit. It does not use machine learning. Starting weights are centralized in [src/config/recommendation.ts](src/config/recommendation.ts) so they can be calibrated with the team's match history. The score is separate from participation points. The recommendation response includes a score, reasons, strengths, concerns, position alternatives, and confidence/coverage information.

Supported formations are `4-3-3`, `4-4-2` and `4-2-3-1`. Available players can be recommended; doubtful players remain eligible with a score penalty and a visible warning. Injured, suspended, academic, personal and other unavailable statuses are excluded. Saving a coach-edited XI or substitute list requires an override reason when it differs from the recommendation.

Match performance is recorded per player and match through `MatchAppearance`, preserving the existing appearance/card-based points calculations. Training attendance is read from finalized session records and is used only as a supporting recommendation factor. Set-piece events use one `SetPieceEvent` table: for opponent events, `ourPlayerId` identifies our goalkeeper, so no opponent roster entries are created. Free kicks store X/Y coordinates from 0–100; penalties store one of nine goal zones.

| Endpoint | Access | Purpose |
| --- | --- | --- |
| `GET /matches/:id/recommendation?formation=4-3-3` | Admin, manager | Generate a recommendation and alternatives for a match and formation |
| `PUT /matches/:id/performances` | Admin, manager | Save match-by-match minutes, goals, shots, cards and coach ratings |
| `PUT /matches/:id/availability` | Admin, manager | Save each roster player's availability and reason for a match |
| `POST /matches/:id/set-pieces` | Admin, manager | Record one free-kick or penalty event |
| `PUT /matches/:id/squad` | Admin, manager | Save the coach-approved XI, up to 14 substitutes and any override reason |
| `PUT /players/:id/positions` | Admin, manager | Save normalized primary and secondary positions |
| `GET /players/:id/performance` | Admin, manager | Read season totals, recent form, coach-rating trend, attendance and set-piece events |
| `GET /stats/set-pieces` | Admin, manager | Read goalkeeper, specialist, pitch-location and penalty-zone analytics |

For an existing local database, apply the committed schema changes with `npm run db:deploy`. For a new database, `npm run db:deploy` applies all committed migrations before starting the API.

## Tests

`npm test` runs integration tests against a separate `mora_soccer_test` database, which is created and migrated automatically. The Docker Postgres must be running. The tests cover the attendance flow: the scan window, duplicate scans, invalid tokens, unconfirmed accounts, ending, review, finalize and the attendance % formula, plus access control. `tests/google-auth.test.ts` covers Google sign-up, login, account linking and that Google-only accounts can't log in with a password (Google token verification is mocked). `tests/google-forms.test.ts` covers the Google Forms webhook (secret, window, roster match, duplicates), approving Present/Absent responses, the public form gate, and rescheduling; Apps Script calls are mocked. Set `TEST_DATABASE_URL` to use another database.

## Project structure

```
prisma/
  schema.prisma, migrations/, seed.ts
src/
  server.ts          # Entry point
  app.ts             # Express app: security headers, CORS, JSON, cookies, routes, errors
  config/env.ts      # Environment loading
  routes/            # Route definitions (index.ts mounts them)
  controllers/       # HTTP in/out
  services/          # Business logic and stats queries
  schemas/           # Zod request schemas
  middleware/        # Auth/roles, validation, uploads, rate limits, errors
  lib/               # Prisma client, JWT, QR tokens, mailer, Cloudinary, HTTP errors
  generated/         # Prisma client (generated, gitignored)
tests/               # Vitest + Supertest integration tests
docker-compose.yml   # Local PostgreSQL
```

## Deploying

Step-by-step free setup (frontend and backend on Vercel, database on Neon): see [DEPLOY.md](DEPLOY.md).

- `vercel.json` deploys the API to Vercel as an Express app: build `npm run build && npm run db:deploy`, functions in `cle1` (next to Neon in us-east-2).

- `render.yaml` is an alternative Render Blueprint: build `npm ci --include=dev && npm run build && npm run db:deploy`, start `npm start`, health check `/health`.
- `--include=dev` matters: with `NODE_ENV=production`, a plain `npm ci` skips Prisma and TypeScript, which the build needs.
- `DIRECT_URL` (optional) is used for migrations instead of `DATABASE_URL`; set it to Neon's unpooled connection string.
- **Your local `.env` now points at Neon**, not the Docker database. So `npm run db:migrate`, `db:reset` and `db:seed` run against Neon: `db:reset` and `db:seed` wipe it. To work against Docker again, swap in the commented-out local `DATABASE_URL` in `.env` and blank `DIRECT_URL`. `npm test` always uses the local `mora_soccer_test` database.
- `CLIENT_URL` accepts a comma-separated list of origins for CORS; the first is used in QR and reset-email links.
- `TRUST_PROXY` is the number of proxies in front of the API (default `1`). Use `2` when the Vercel frontend proxies `/api` here, so rate limits apply per user, not per Vercel server.
- Create admins from your own machine with `DATABASE_URL` pointing at the hosted database: `npm run create-admin -- <email> <password>`.

**If you use Render instead:** its free service sleeps when idle, and the first request can take 30+ seconds.

# Deploying PitchLens on Vercel

The setup: **two Vercel projects**, one for the frontend and one for the backend API, plus **Neon** for Postgres. It costs nothing on the free (Hobby) plans. Free plans change often, so check the current limits when you sign up.

```
Browser ──► Vercel: frontend (Next.js) ──/api/*──► Vercel: backend (Express) ──► Neon (Postgres)
              pitchlens.vercel.app                  pitchlens-api.vercel.app        us-east-2 (Ohio)
```

The browser only ever talks to the frontend. It forwards `/api/*` to the backend, so the login cookie stays on the frontend's domain and works without cross-site cookie problems.

The backend's `vercel.json` runs its functions in `cle1` (Cleveland), next to the Neon database in AWS us-east-2 (Ohio), and runs the database migrations on every deploy.

> **Live (22 Dec 2026):** frontend https://morasoccertms.vercel.app (old address mora-soccer-attendance-frontend.vercel.app still works), backend https://mora-soccer-attendance-backend.vercel.app. Both projects deploy automatically when you push to `main`.

> Prefer Render for the backend? `render.yaml` still works: see "Alternative: backend on Render" at the end.

---

## 0. Before you start

1. Commit and push both repos (`Attendance-Backend` and `Attendance-Frontend`) to GitHub. Vercel deploys from GitHub.
2. Decide which branch is production. Your work is on `feat/ai-version-01`. Either merge it into `main` first, or after importing each project, set **Settings → Git → Production Branch** to `feat/ai-version-01`. (Any other branch you push gets a preview deployment, not production.)
3. Sign up at vercel.com with your GitHub account (free Hobby plan).

---

## 1. Database on Neon

**Done (13 Dec 2026).** The Neon project exists, all migrations are applied, and your local data (including your 2 admin accounts) was copied in. Your local `Attendance-Backend/.env` holds the two strings you need below:

- `DATABASE_URL`: the **pooled** string (host contains `-pooler`). The app uses it.
- `DIRECT_URL`: the **direct** string (no `-pooler`). Only migrations use it.

---

## 2. Backend on Vercel (about 10 minutes)

1. In Vercel, click **Add New → Project** and import the `mora-soccer-attendance-backend` repo.
2. **Framework Preset**: Vercel should detect **Express**. If it shows "Other", pick Express. Leave the build and output settings alone: `vercel.json` sets the build command (`npm run build && npm run db:deploy`).
3. Open **Environment Variables** and add these (apply to Production and Preview):

   | Key | Value |
   | --- | --- |
   | `DATABASE_URL` | Neon **pooled** string, copied from your `.env` |
   | `DIRECT_URL` | Neon **direct** string, copied from your `.env` |
   | `JWT_SECRET` | A new random value (command below) |
   | `QR_TOKEN_SECRET` | Another new random value |
   | `CLIENT_URL` | For now `https://placeholder.vercel.app`. You fix it in step 4. |
   | `TRUST_PROXY` | `2` |

   Generate each secret with:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

   Leave everything else empty for now. See step 6 for the optional extras.
4. Click **Deploy**. When it finishes, copy the production domain (e.g. `https://pitchlens-api.vercel.app`) and open `<that URL>/health`. You should see `"status":"ok","database":"up"`.

You don't need to create an admin: the two admin accounts from your local database are already in Neon. To add another one later, run this from `Attendance-Backend` on your computer (your `.env` already points at Neon):

```powershell
npm run create-admin -- you@example.com "a-strong-password"
```

Don't run `npm run db:seed` or `npm run db:reset` now: they wipe Neon. `npm run db:seed:demo` only adds data.

---

## 3. Frontend on Vercel (about 5 minutes)

1. In Vercel, click **Add New → Project** again and import the `mora-soccer-attendance-frontend` repo. Vercel detects Next.js. Leave the build settings alone.
2. Under **Environment Variables**, add:

   | Key | Value |
   | --- | --- |
   | `BACKEND_URL` | The backend URL from step 2, e.g. `https://pitchlens-api.vercel.app` (no trailing slash) |
   | `NEXT_PUBLIC_TEAM_TIMEZONE` | `Asia/Colombo` |
   | `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | Optional; see step 6 |

3. Click **Deploy**. If `BACKEND_URL` is missing, the build stops with a clear error instead of shipping a site that can't reach the API.
4. Copy the production domain, e.g. `https://pitchlens.vercel.app`.

`BACKEND_URL` and the `NEXT_PUBLIC_*` values are read at build time. If you change them, redeploy the frontend (**Deployments → ⋯ → Redeploy**).

---

## 4. Connect the two

1. In the **backend** project, go to **Settings → Environment Variables** and set `CLIENT_URL` to the frontend URL, with no trailing slash. To allow a second domain too (e.g. a custom domain), separate them with commas. The first one is used in QR links and reset emails.
2. Environment changes only apply to new deployments, so go to **Deployments → ⋯ → Redeploy** on the backend.

---

## 5. Check that it works

1. Open `https://<frontend-url>/api/health`. It should show `"status":"ok"`, which proves frontend → backend → Neon works.
2. Open the frontend URL and log in with one of your admin accounts.
3. Open a session's QR dialog. The QR link should start with the frontend URL.

---

## 6. Optional extras

| Feature | What to do |
| --- | --- |
| **Profile photos** (needed in production, or photo uploads fail) | Create a free Cloudinary account. Put `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` in the backend project, then redeploy it. |
| **Password-reset emails** | Create a free Resend account and set `RESEND_API_KEY` in the backend. Set `MAIL_FROM` to a sender on a domain you verified in Resend; without a domain, `onboarding@resend.dev` only delivers to your own Resend email. Without a key, reset links only appear in the backend's logs (**Logs** tab). |
| **Sign in with Google** | In Google Cloud Console, create an OAuth "Web application" client and add the frontend URL under **Authorized JavaScript origins**. Put the client ID in the backend (`GOOGLE_CLIENT_ID`) and the frontend (`NEXT_PUBLIC_GOOGLE_CLIENT_ID`), then redeploy both. |
| **Google Forms attendance** | Follow "Google Forms attendance" in the backend README. Set `PUBLIC_API_URL` to the **backend** URL, because Google calls the API directly, plus `GOOGLE_FORMS_SCRIPT_URL` and `GOOGLE_FORMS_WEBHOOK_SECRET`. |
| **Custom domain** | Add it to the frontend project (**Settings → Domains**), then put it first in the backend's `CLIENT_URL` and redeploy the backend. |

---

## 7. Free-plan notes

- **No sleeping server.** Vercel runs the backend as functions, so there's no 30-second wake-up like Render's free plan. The first request after a quiet spell takes a second or two while Neon and the function start.
- **Rate limits are per server instance.** The login limiter keeps its counts in memory and counts per IP and email, so it is a light brake rather than a strict limit on Vercel.
- **Uploads** are capped at 2 MB by the app, which is under Vercel's 4.5 MB request limit.
- **Neon** pauses the database when idle and wakes it in about a second. The free storage is plenty for this app.

---

## 8. Optional: copy your existing local data to Neon

> **Done on 13 Dec 2026.** The local data (3 users, 2 players, 1 session) was copied to Neon. A full dump of the local database from just before is in `db-backups\mora_soccer-before-neon-2026-12-13.dump`.

There's a dump in `PitchLens\db-backups\` from before your 29 Nov reset. To move your **current** local database instead, run this with Docker running:

```powershell
docker exec pitchlens-local-postgres pg_dump -U mora -d mora_soccer -Fc --no-owner > local.dump
pg_restore --no-owner --clean --if-exists -d "<Neon direct connection string>" local.dump
```

`pg_restore` needs PostgreSQL 17 client tools installed. Do this before you create real data on Neon, because `--clean` replaces what's there.

---

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Backend build fails at `db:deploy` | `DIRECT_URL` is missing or is the pooled string. Use Neon's direct string. |
| Backend `/health` shows `"database":"down"` | `DATABASE_URL` is wrong. Copy the pooled string from your `.env` exactly, then redeploy. |
| Backend crashes with "Missing required environment variable" | `JWT_SECRET`, `QR_TOKEN_SECRET` or `DATABASE_URL` isn't set in the backend project. |
| `/api/health` on the frontend gives 404 or 500 | `BACKEND_URL` is wrong or missing. Fix it and redeploy the frontend. |
| Login succeeds but you're sent back to `/login` | You're using the backend URL directly instead of the frontend URL. Always use the frontend URL. |
| Browser shows a CORS error | `CLIENT_URL` on the backend doesn't match the frontend URL, or you didn't redeploy after changing it. |
| QR codes or reset emails link to localhost or the placeholder | Same: fix `CLIENT_URL` and redeploy the backend. |
| You changed an env var and nothing happened | Vercel applies env changes only to new deployments. Redeploy. |

---

## Alternative: backend on Render

`render.yaml` is a Render Blueprint for the backend (region `ohio`, next to Neon). In Render, use **New → Blueprint**, pick the backend repo, and fill in `DATABASE_URL`, `DIRECT_URL` and `CLIENT_URL`. Then use the Render URL as the frontend's `BACKEND_URL`. Render's free plan sleeps after about 15 minutes idle, and the first request after that takes 30 to 60 seconds.

# Climate Dashboard

Thermostat controls and historical timeline dashboard for two Nest Learning Thermostat (4th Gen) units — Upstairs and Downstairs. Polls the Google Smart Device Management API every 5 minutes and stores readings in SQLite. Deployed at [climate.ingress.realmclick.com](https://climate.ingress.realmclick.com).

## Design: credentials live in the database, not in env vars or k8s secrets

All Google / Nest credentials (`client_id`, `client_secret`, `sdm_project_id`, `refresh_token`, device IDs) are stored in the app's own SQLite database on the persistent volume. They are entered through the dashboard's Settings panel after first deploy and are never written to environment variables, k8s Secrets, or config files.

The only values that live outside the database are non-sensitive deployment parameters set directly in the pod spec:

| Env var | Value | Purpose |
| --- | --- | --- |
| `DB_PATH` | `/data/climate.db` | Where the SQLite file lives |
| `APP_HOST` | `https://climate.ingress.realmclick.com` | OAuth redirect URI base |
| `POLL_INTERVAL_SECONDS` | `300` | How often to poll Nest API |

The `.env` file (only needed to run `build-push.sh`) contains only two values: `GITHUB_USER` and `GITHUB_TOKEN`.

---

## What it shows

- Current temperature, set point, and humidity for each thermostat
- Interactive timeline charts (1H / 6H / 24H / 7D / 30D)
- Actual temperature vs. heat/cool set points as overlaid lines
- Red/blue background shading when the system is actively heating or cooling
- Humidity area chart below each temperature chart

---

## Prerequisites: Google Cloud + Nest Device Access

### Step 1 — Google Cloud Console: create OAuth 2.0 credentials

1. Go to [console.cloud.google.com](https://console.cloud.google.com).

2. Create or select a project (name it anything, e.g. `climate-dashboard`).

3. **Enable the Smart Device Management API.**
   - Go to **APIs & Services → Library**.
   - Search for **Smart Device Management API** and click **Enable**.

4. **Configure the OAuth consent screen.**
   - Go to **APIs & Services → OAuth consent screen**.
   - Choose **External**, click **Create**.
   - Fill in App name, support email, and developer contact email.
   - Skip the Scopes step.
   - On the **Test users** screen, add the Google account that owns the Nest thermostats.

5. **Create an OAuth 2.0 Client ID.**
   - Go to **APIs & Services → Credentials → + Create Credentials → OAuth client ID**.
   - Application type: **Web application**.
   - Name: `Climate Dashboard`.
   - Authorized redirect URIs — add:

     ```text
     https://climate.ingress.realmclick.com/api/auth/callback
     ```

   - Click **Create** and copy the **Client ID** and **Client Secret**.

### Step 2 — Nest Device Access Console: get your project ID

1. Go to [console.nest.google.com/device-access](https://console.nest.google.com/device-access).
2. Sign in with the Google account that **owns the Nest thermostats**.
3. Accept the terms and pay the **one-time $5 USD** registration fee.
4. Click **Create project**.
   - Give it a name (e.g. `Climate Dashboard`).
   - When prompted for an OAuth client ID, paste your **Client ID** from Step 1.
5. Copy the resulting **Project ID** (a UUID).

### Step 3 — GitHub token: for pushing the container image

1. Go to [github.com/settings/tokens](https://github.com/settings/tokens) → **Generate new token (classic)**.
2. Scopes needed: `write:packages`, `read:packages`.
3. Copy the token.

---

## Deploy

### 1. Create `.env`

```bash
cp .env.example .env
```

Edit `.env` — fill in `GITHUB_USER` and `GITHUB_TOKEN` only.

### 2. Build and deploy

```bash
./build-push.sh
```

This builds the `linux/amd64` image, pushes to `ghcr.io/ceesco53/climate`, and applies all k8s manifests. No Google credentials are needed at this step.

### 3. Enter credentials in the dashboard

Visit **[climate.ingress.realmclick.com](https://climate.ingress.realmclick.com)** and click **Open Settings**. Enter:

- **Google Client ID** — from Step 1
- **Google Client Secret** — from Step 1
- **SDM Project ID** — from Step 2

Click **Save credentials**.

### 4. Authorize Google Nest

Click **Connect Google Nest →** in the Settings panel. You will be redirected to Google's consent screen. Sign in with the account that owns the thermostats and click **Allow**. The app stores the refresh token in SQLite automatically and redirects back to the dashboard.

### Settings password

Saving settings and signing in to Nest need a password: user `admin`. Readings and thermostat controls don't. Read the password:

```bash
kubectl -n climate get secret climate-settings-login -o jsonpath='{.data.password}' | base64 -d
```

To set it up on a new cluster, or to change it (delete the secret first), then restart the app:

```bash
python3 -c "import secrets; print('password=' + secrets.token_urlsafe(15))" | kubectl -n climate create secret generic climate-settings-login --from-env-file=/dev/stdin
```

### 5. Assign thermostat labels

Back in Settings (⚙ icon, top-right), scroll to **Thermostat Labels**. Select which thermostat is Upstairs and which is Downstairs from the dropdowns and click **Save labels**.

### 6. Get sign-in expiry alerts through Kestrel

While the Google OAuth consent screen is in **Testing**, Google expires the sign-in after 7 days. Climate sends an alert 24 hours before, and another if it does expire.

To avoid the weekly expiry, open **Google Auth Platform → Audience** in Google Cloud Console, click **Publish app**, then use **Re-authorize Google Nest** in Climate's Settings. Settings stops showing an expiry date once Google no longer sets one.

If Google asks for policy links on the **Branding** page, use `https://climate.ingress.realmclick.com/privacy/` and `https://climate.ingress.realmclick.com/terms/`. The pages are in `frontend/public/`.

1. In Kestrel, open **Webhooks**, add one that targets **RemindMe**, and copy its URL (it is shown once).
2. In Climate, open **Settings → Notifications**, paste it, click **Save webhook**, then **Send test**.
3. To have Kestrel pass these on to Discord, switch on **Webhooks** in Kestrel's notification settings.

---

## Automatic mode correction

After each poll the app compares the two floors' modes:

| Floors | What happens |
|---|---|
| Heat and Cool | The one changed last wins; the other is switched to match |
| Heat and Heat·Cool, or Cool and Heat·Cool | Both are set to Heat, or both to Cool |
| Both Heat·Cool, one heating while the other cools | Both are set to whichever started first |
| One is Off or in Eco | Suggestion only |
| Both Eco, one heating while the other cools | Alert only |

A floor that is switched gets the last temperature it used in that mode. The app only alerts when it can't tell which floor changed first, a thermostat is offline, no earlier temperature is on record, or it already corrected a mode in the last 30 minutes.

Turn this off under **Settings → Automatic mode correction**. Conflicts are still shown, with a one-tap fix, but nothing changes on its own.

---

## Deploying updates

Any time you change code, re-run:

```bash
./build-push.sh
```

Credentials stored in the database on the PVC are not affected by redeployment.

---

## Local development

```bash
# Backend
cd backend
pip install hatch
hatch dep show requirements | pip install -r /dev/stdin
DB_PATH=./climate.db APP_HOST=http://localhost:8000 \
  uvicorn app.main:app --reload --port 8000

# Frontend (separate terminal)
cd frontend
npm install
npm run dev   # proxies /api → localhost:8000, opens at localhost:5173
```

Enter credentials via the local Settings panel at `http://localhost:5173`.

---

## Architecture

```text
build-push.sh              needs only GITHUB_USER + GITHUB_TOKEN
  └── docker buildx build (linux/amd64)
        ├── node:20-alpine  →  npm run build  →  frontend/dist/
        └── python:3.11-slim
              ├── FastAPI (uvicorn :8000)
              │     ├── GET  /api/health
              │     ├── GET  /api/config/status   → which keys are set (not values)
              │     ├── POST /api/config           → save credentials to SQLite
              │     ├── GET  /api/auth/start       → redirect to Google OAuth
              │     ├── GET  /api/auth/callback    → exchange code, store refresh token
              │     ├── GET  /api/auth/status      → credentials_configured + authenticated
              │     ├── GET  /api/devices          → latest reading per thermostat
              │     ├── POST /api/devices/{id}/setpoint → set target temperature
              │     ├── POST /api/house/mode       → set both floors to HEAT, COOL or OFF
              │     ├── GET  /api/house/status     → mode conflicts and suggested fix
              │     └── GET  /api/history          → SQLite history (up to 30 days)
              ├── app/config.py  ← all credentials read from SQLite with 60s TTL cache
              ├── asyncio poll loop (every 5 min) → Google SDM API → SQLite
              └── StaticFiles → /static (React build)

k8s/
  ├── namespace.yaml      climate namespace
  ├── pvc.yaml            2Gi PVC at /data  (SQLite + all credentials)
  ├── deployment.yaml     1 replica, 3 plain env vars (DB_PATH, APP_HOST, POLL_INTERVAL_SECONDS)
  ├── service.yaml        ClusterIP :80 → :8000
  └── ingress.yaml        climate.ingress.realmclick.com, letsencrypt-prod TLS
```

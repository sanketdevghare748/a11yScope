# AccessFlow — Stateful WCAG 2.2 AA, Keyboard, Focus & Screen Reader Platform

An open-architecture TypeScript SaaS platform built for **authenticated web applications**, closing the ~65% compliance gap left by `axe-core`-only scanners.

## 1-Command Docker Deployment (Linux VM & Windows Docker Desktop)

The full 5-service stack (`web`, `api`, `worker`, `postgres`, `redis`) runs out-of-the-box on **Linux VMs** and **Windows (Docker Desktop / WSL2)** with **zero external screen reader binaries required** (screen reader parity runs natively via Chromium CDP `Accessibility.getFullAXTree` + `DOM.describeNode`).

```bash
# 1. (Optional) Configure AI keys or custom vault key
cp .env.example .env

# 2. Build & start all 5 containers (Web :3000, API :4000, Worker, Postgres, Redis)
docker compose up -d --build
```

Open **`http://localhost:3000`** (or **`http://<YOUR_VM_IP>:3000`**—the frontend automatically resolves the API on port `4000` from the browser hostname).

### Zero-Source Linux VM Deployment via GitHub Actions (GHCR)
Push the repo to your **private** GitHub repository and `.github/workflows/docker.yml` automatically builds and pushes `a11yscope-api`, `a11yscope-worker`, and `a11yscope-web` to `ghcr.io/<your-github-username>/...`.

On the Linux VM, you only need `docker-compose.prod.yml` and `.env` (no source code):
```bash
# 1. Log in to GHCR using a GitHub PAT with `read:packages` scope
echo "<YOUR_GITHUB_PAT>" | docker login ghcr.io -u <your-github-username> --password-stdin

# 2. Configure .env (set GITHUB_OWNER=<lowercase-username> and a random VAULT_ENCRYPTION_KEY via `openssl rand -hex 32`)
cp .env.example .env

# 3. Pull & start the 5 containers (Postgres and Redis stay internal; only :3000 and :4000 are exposed)
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

### Offline / Air-Gapped Linux VM Deployment
If your target Linux VM cannot pull from `registry.npmjs.org` or `cdn.playwright.dev`, build on any internet-connected machine first:
```bash
docker compose build
docker save a11yscope-api a11yscope-worker a11yscope-web postgres:16-alpine redis:7-alpine -o a11yscope-images.tar
# Copy repo + a11yscope-images.tar to Linux VM, then:
docker load -i a11yscope-images.tar
docker compose up -d --no-build
```

### Windows Real NVDA Worker (Optional)
Linux Docker containers run **NVDA / Screen Reader Parity (Chromium AXTree)**. If you also want verbatim Windows `nvda.exe` speech capture, run a Windows worker pointing at your shared Postgres & Redis ([infra/windows-nvda/README.md](infra/windows-nvda/README.md)).

---

## Local Development Without Docker (macOS / Windows / Linux)

```bash
cp .env.example .env   # Keep LOCAL_STANDALONE="true" for zero-Docker mode
npm install
npx playwright install chromium
npm run db:generate
npm run build
npm run dev:api        # Terminal 1 (:4000)
npm run dev:web        # Terminal 2 (:3000)
```

Or use `docker compose -f docker-compose.dev.yml up -d` to run only Postgres & Redis in Docker while running Node locally.

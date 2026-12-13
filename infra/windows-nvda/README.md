# Windows NVDA Worker Setup (`@guidepup/playwright` + Real NVDA)

Real NVDA speech verification requires a Windows host (Windows 10/11 or Windows Server runner) with an active desktop session.

## Setup Steps on Windows Runner
1. Install **Node.js >= 20** and **NVDA** (https://www.nvaccess.org/).
2. Install Playwright browsers (`npx playwright install firefox chromium`).
3. Set environment variables matching your shared Redis/PostgreSQL instance:
   - `DATABASE_URL=...`
   - `REDIS_URL=...`
   - `WINDOWS_NVDA_WORKER_ENABLED=true`
4. Start the worker:
   ```powershell
   npm --workspace=@a11yscope/api run worker
   ```

When `screenReaderMode` is set to `real_nvda` or `both`, `tier3-screen-reader.ts` invokes `@guidepup/guidepup`'s `nvda` driver and appends real `nvda.spokenPhraseLog()` phrases to the audit report.

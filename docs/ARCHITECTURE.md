# AccessFlow Architecture Overview

## Monorepo Layout
- `apps/web` — Next.js App Router SaaS dashboard, scan launcher, root-cause clustered report viewer, NVDA speech viewer, and guided checklist workbench.
- `apps/api` — Fastify REST API, Prisma PostgreSQL schema, BullMQ Redis scan worker, Playwright HTML-to-PDF exporter, and VPAT 2.5 draft exporter.
- `packages/scanner` — Stateful Playwright + CDP + Keyboard + Focus + Virtual Screen Reader / NVDA + Multimodal AI engine, plus `a11yscope-agent` CLI.
- `packages/shared` — Complete 55-criterion WCAG 2.2 Level A & AA catalog, shared TypeScript interfaces, and PII redaction utility.
- `infra/` — Linux Playwright worker Dockerfile and Windows NVDA worker guide.

FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/scanner/package.json packages/scanner/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

# Skip optional desktop-only binaries (@guidepup/guidepup) on Linux Docker
RUN npm ci --omit=optional --workspace=@a11yscope/shared --workspace=@a11yscope/scanner --workspace=@a11yscope/api \
 && npx playwright install --with-deps chromium

COPY packages/shared packages/shared
COPY packages/scanner packages/scanner
COPY apps/api apps/api

RUN npm --workspace=@a11yscope/api run db:generate \
 && npm --workspace=@a11yscope/shared run build \
 && npm --workspace=@a11yscope/scanner run build \
 && npm --workspace=@a11yscope/api run build

EXPOSE 4000

CMD ["sh", "-c", "npx --workspace=@a11yscope/api prisma db push --skip-generate && node apps/api/dist/server.js"]

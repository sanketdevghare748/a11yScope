FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/scanner/package.json packages/scanner/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

# Keep optional dependencies so Tailwind v4 (@tailwindcss/oxide), lightningcss, and @next/swc native binaries install
RUN npm ci --workspace=@a11yscope/shared --workspace=@a11yscope/web

COPY packages/shared packages/shared
COPY apps/web apps/web

ARG NEXT_PUBLIC_API_URL=""
ARG APP_VERSION="0.1.0"
ARG APP_COMMIT="local"
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
ENV NEXT_PUBLIC_APP_VERSION=${APP_VERSION}
ENV NEXT_PUBLIC_APP_COMMIT=${APP_COMMIT}

RUN npm --workspace=@a11yscope/shared run build \
 && npm --workspace=@a11yscope/web run build

EXPOSE 3000

CMD ["npm", "--workspace=@a11yscope/web", "run", "start"]

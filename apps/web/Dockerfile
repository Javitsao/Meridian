# syntax=docker/dockerfile:1
# Meridian 3D WebGL Frontend (Vite SPA + Nginx reverse proxy for /api & /ws)
# Build from repository root:
#   docker build -f apps/web/Dockerfile -t meridian-web .

FROM node:22-alpine AS builder
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@10 --activate
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json packages/shared/tsconfig.build.json ./packages/shared/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json apps/web/tsconfig.json apps/web/vite.config.ts apps/web/postcss.config.js apps/web/tailwind.config.js apps/web/index.html ./apps/web/
RUN pnpm install --frozen-lockfile --filter @meridian/shared... --filter @meridian/web...

COPY packages/shared/src ./packages/shared/src
COPY apps/web/public ./apps/web/public
COPY apps/web/src ./apps/web/src
RUN pnpm --filter @meridian/shared build && pnpm --filter @meridian/web build

FROM nginx:1.27-alpine AS runtime
ENV MERIDIAN_API_UPSTREAM=http://server:3001
ENV NGINX_ENVSUBST_FILTER=MERIDIAN_API_UPSTREAM

COPY apps/web/nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:80/ || exit 1

CMD ["nginx", "-g", "daemon off;"]

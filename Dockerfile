# Flowmetric: one image for API, worker and the React app.
#   docker build -t flowmetric .
#   docker run -p 4000:4000 -e NODE_ENV=production -e JWT_SECRET=... -e ENCRYPTION_KEY=... flowmetric
# ROLE=api | worker | all (default) picks what the container runs.

# ---------- 1. install + build ----------
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY packages packages
COPY apps apps
RUN npm run build \
 && npm prune --omit=dev --no-audit --no-fund

# ---------- 2. small runtime image ----------
FROM node:22-alpine AS runtime
ENV NODE_ENV=production PORT=4000
WORKDIR /app
RUN apk add --no-cache tini
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules node_modules
COPY --from=build --chown=node:node /app/packages/core packages/core
COPY --from=build --chown=node:node /app/apps/api/package.json apps/api/
COPY --from=build --chown=node:node /app/apps/api/dist apps/api/dist
COPY --from=build --chown=node:node /app/apps/web/dist apps/web/dist
# PGlite fallback writes here when DATABASE_URL is empty (single-container demo)
RUN mkdir -p /app/apps/api/.data && chown node:node /app/apps/api/.data
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD wget -qO- http://127.0.0.1:4000/healthz || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
WORKDIR /app/apps/api
CMD ["node", "dist/server.js"]

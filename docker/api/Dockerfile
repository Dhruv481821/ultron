# ==============================================================================
# ULTRON API Server Container (apps/api)
# Multi-stage hardened production image
# ==============================================================================

FROM node:alpine AS builder
WORKDIR /app

# Copy workspace root manifests & base configs
COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/tsconfig.json ./packages/contracts/
COPY apps/api/package.json apps/api/tsconfig.json ./apps/api/

# Install build dependencies
RUN npm install

# Copy source code
COPY packages/contracts/src ./packages/contracts/src
COPY apps/api/src ./apps/api/src

# Build contracts and api modules
RUN npm run build -w @ultron/contracts && npm run build -w @ultron/api

# ==============================================================================
# Production Runner Stage
# ==============================================================================
FROM node:alpine AS runner
WORKDIR /app

# Install docker-cli for spawning isolated browser sandbox containers
RUN apk add --no-cache docker-cli

# Unprivileged service user (UID/GID 10001)
RUN addgroup -g 10001 -S ultron && \
    adduser -u 10001 -S ultron -G ultron -s /bin/sh -D

# Copy manifest files & built dist bundles
COPY package.json package-lock.json* ./
COPY packages/contracts/package.json ./packages/contracts/
COPY --from=builder /app/packages/contracts/dist ./packages/contracts/dist
COPY apps/api/package.json ./apps/api/
COPY --from=builder /app/apps/api/dist ./apps/api/dist

# Install runtime production dependencies only
RUN npm install --omit=dev --ignore-scripts

# Prepare persistent volume mount paths with non-root ownership
RUN mkdir -p /app/data /app/workspace && \
    chown -R 10001:10001 /app

USER 10001:10001

# Production defaults
ENV NODE_ENV=production
ENV ULTRON_HOST=0.0.0.0
ENV ULTRON_ALLOW_NON_LOOPBACK_BIND=true
ENV ULTRON_API_PORT=3000
ENV ULTRON_DATABASE_PATH=/app/data/ultron.sqlite
ENV ULTRON_WORKSPACE_DIR=/app/workspace
ENV ULTRON_API_TOKEN_PATH=/app/data/api-token

EXPOSE 3000

CMD ["node", "apps/api/dist/server.js"]

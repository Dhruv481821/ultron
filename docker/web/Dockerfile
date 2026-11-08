# ==============================================================================
# ULTRON Web Workspace UI Container (apps/web)
# Multi-stage production build serving static Vite assets with Nginx
# ==============================================================================

FROM node:alpine AS builder
WORKDIR /app

# Copy workspace root manifests & base configs
COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/tsconfig.json ./packages/contracts/
COPY apps/web/package.json apps/web/tsconfig.json apps/web/vite.config.ts apps/web/index.html ./apps/web/

# Install build dependencies
RUN npm install

# Copy source code
COPY packages/contracts/src ./packages/contracts/src
COPY apps/web/src ./apps/web/src

# Build contracts and compile static web assets via Vite
RUN npm run build -w @ultron/contracts && npm run build -w @ultron/web

# ==============================================================================
# Static Nginx Production Server
# ==============================================================================
FROM nginx:alpine
WORKDIR /usr/share/nginx/html

# Purge default nginx static files
RUN rm -rf ./*

# Copy compiled web assets from builder
COPY --from=builder /app/apps/web/dist ./

# Copy custom reverse-proxy and security configuration
COPY docker/web/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]

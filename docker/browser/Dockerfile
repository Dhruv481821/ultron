# Dockerfile for ULTRON Offline Sandboxed Web Renderer (ADR-029 M7)
# Runs under --network none, --cap-drop ALL, --read-only, --security-opt no-new-privileges

FROM node:22-alpine

# Dedicated unprivileged user (UID/GID 10001)
RUN addgroup -g 10001 -S ultron && \
    adduser -u 10001 -S ultron -G ultron -s /bin/sh -D

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --ignore-scripts

COPY renderer.mjs ./

USER 10001:10001

ENTRYPOINT ["node", "renderer.mjs"]

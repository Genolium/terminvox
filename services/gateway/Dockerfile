FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/tsconfig.json packages/core/
COPY packages/transport/package.json packages/transport/tsconfig.json packages/transport/
COPY services/gateway/package.json services/gateway/tsconfig.json services/gateway/
COPY apps/desktop/package.json apps/desktop/tsconfig.json apps/desktop/vite.config.ts apps/desktop/index.html apps/desktop/
COPY apps/cli/package.json apps/cli/tsconfig.json apps/cli/
RUN npm ci
COPY packages/core/src packages/core/src
COPY packages/transport/src packages/transport/src
COPY services/gateway/src services/gateway/src
COPY apps/desktop/src apps/desktop/src
COPY apps/desktop/public apps/desktop/public
COPY apps/cli/src apps/cli/src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
RUN mkdir -p /data && chown -R node:node /data /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=47821 TERMINVOX_DATA_DIR=/data TERMINVOX_DISABLE_HOST_LOCAL=1
COPY --from=builder --chown=node:node /app ./
USER node
EXPOSE 47821
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:47821/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "services/gateway/dist/server.js"]

FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/tsconfig.json packages/core/
COPY packages/transport/package.json packages/transport/tsconfig.json packages/transport/
COPY services/gateway/package.json services/gateway/tsconfig.json services/gateway/
RUN npm install --workspace=@terminvox/core --workspace=@terminvox/transport --workspace=@terminvox/gateway
COPY packages/core/src packages/core/src
COPY packages/transport/src packages/transport/src
COPY services/gateway/src services/gateway/src
RUN npm run build --workspace=@terminvox/core && npm run build --workspace=@terminvox/transport && npm run build --workspace=@terminvox/gateway

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=47821 TERMINVOX_DATA_DIR=/data
COPY --from=builder /app ./
EXPOSE 47821
CMD ["node", "services/gateway/dist/server.js"]

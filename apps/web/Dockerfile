# Build context: repository root (see docker-compose.yml)
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates curl \
    && apt-get clean
WORKDIR /app

COPY package.json package-lock.json* ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/core/package.json packages/core/
RUN npm install --no-audit --no-fund --ignore-scripts

COPY tsconfig.base.json ./
COPY packages packages
RUN npm run generate -w @fanout/core
COPY apps/web apps/web

ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build -w @fanout/web

ENV NODE_ENV=production
EXPOSE 3000
CMD ["sh", "-c", "npm run migrate:deploy -w @fanout/core && npm run start -w @fanout/web"]

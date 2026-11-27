# Build context: repository root (see docker-compose.yml)
# The media service serves temporary video links only. It has no database access and no admin UI.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && apt-get clean
WORKDIR /app

COPY package.json package-lock.json* ./
COPY apps/media/package.json apps/media/
COPY packages/core/package.json packages/core/
RUN npm install --no-audit --no-fund --ignore-scripts

COPY tsconfig.base.json ./
COPY packages packages
COPY apps/media apps/media

ENV NODE_ENV=production
EXPOSE 3100
CMD ["npm", "run", "start", "-w", "@fanout/media"]

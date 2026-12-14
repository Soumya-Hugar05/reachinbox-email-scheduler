# syntax=docker/dockerfile:1
# Shared image for the API (dist/server.js), the worker (dist/worker.js) and
# the one-off migration job (prisma migrate deploy).

FROM node:22-alpine AS deps
WORKDIR /app
RUN apk add --no-cache openssl
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund --ignore-scripts \
 && npm rebuild prisma @prisma/engines @prisma/client esbuild msgpackr-extract \
 && npx prisma generate

FROM deps AS build
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
RUN apk add --no-cache openssl wget
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --omit=dev --no-audit --no-fund --ignore-scripts \
 && npm rebuild prisma @prisma/engines @prisma/client msgpackr-extract \
 && npx prisma generate \
 && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY docs ./docs
USER node
EXPOSE 4000
# Exec form so SIGTERM reaches Node directly for graceful shutdown.
CMD ["node", "dist/server.js"]

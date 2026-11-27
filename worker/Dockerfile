# Arcatic sync worker. Build and run LOCALLY only in S2 (no registry push, no deployment).
#   docker build -t arcatic-worker:dev .
#   docker run --rm --env-file .env -e 'DATABASE_URL=...host.docker.internal...' arcatic-worker:dev
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npx tsc -p tsconfig.build.json

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
# No HTTP port: the worker only dials out (Postgres, CJ). SIGTERM triggers a graceful release of the running job.
STOPSIGNAL SIGTERM
CMD ["node", "dist/src/index.js"]

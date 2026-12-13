FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS node

FROM node AS lim
WORKDIR /opt/lim
COPY deploy/lim/package*.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund

FROM node AS base
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && pnpm --version

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY studio/Offset.swift ./studio/
COPY studio/preview ./studio/preview
RUN pnpm build

FROM base AS deps
RUN pnpm install --prod --frozen-lockfile

FROM node
WORKDIR /app
COPY --from=lim /opt/lim/node_modules /opt/lim/node_modules
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist/src ./dist/src
COPY --from=build /app/dist/studio ./dist/studio
COPY package.json ./
ENV PATH="/opt/lim/node_modules/.bin:${PATH}" NODE_ENV=production \
    PORT=8080 DEVICES_BIND=0.0.0.0 DEVICES_DATA=/data DEVICES_ALLOW_BOOKINGS=0
RUN install -d -m 0700 -o node -g node /data
USER node
RUN lim version && tar --version && gzip --version
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "require('node:http').get({host:'127.0.0.1',port:process.env.PORT,path:'/healthz',headers:{host:new URL(process.env.DEVICES_URL).host}},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
CMD ["node", "dist/src/start.js"]
# Public build metadata only. Keep the revision tied to the image on rollback.
ARG REVISION
LABEL org.opencontainers.image.revision=$REVISION
ENV DEVICES_REVISION=$REVISION

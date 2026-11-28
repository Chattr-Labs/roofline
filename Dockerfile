# Roofline: one image, the server serves the built web app.
FROM node:24-slim AS build
WORKDIR /app
RUN npm install -g pnpm@12.23.0
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/mock-wled/package.json packages/mock-wled/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @roofline/web build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 DATA_DIR=/data
RUN npm install -g pnpm@12.23.0
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/mock-wled/package.json packages/mock-wled/
RUN pnpm install --frozen-lockfile --prod --filter @roofline/server... && npm uninstall -g pnpm
COPY apps/server/src apps/server/src
COPY packages/shared/src packages/shared/src
COPY packages/mock-wled/src packages/mock-wled/src
COPY packages/mock-wled/fixtures packages/mock-wled/fixtures
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8080
USER node
CMD ["node", "apps/server/src/main.ts"]

# Roofline: one image, the server serves the built web app.

# WLED's effect code compiled to WebAssembly for in-browser previews (packages/fx-wasm).
FROM emscripten/emsdk@sha256:73aece2e0ab748487945ad117b79fc4d277e9f656e54fc800a9b1a0a6562715b AS fx
WORKDIR /src
COPY packages/fx-wasm packages/fx-wasm
RUN packages/fx-wasm/build.sh

FROM node:24-slim AS build
WORKDIR /app
RUN npm install -g pnpm@12.23.0
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/mock-wled/package.json packages/mock-wled/
COPY packages/fx-wasm/package.json packages/fx-wasm/
RUN pnpm install --frozen-lockfile
COPY . .
COPY --from=fx /src/packages/fx-wasm/dist packages/fx-wasm/dist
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
COPY packages/fx-wasm/package.json packages/fx-wasm/
RUN pnpm install --frozen-lockfile --prod --filter @roofline/server... && npm uninstall -g pnpm
COPY apps/server/src apps/server/src
COPY packages/shared/src packages/shared/src
COPY packages/mock-wled/src packages/mock-wled/src
COPY packages/mock-wled/fixtures packages/mock-wled/fixtures
COPY packages/fx-wasm/src/index.ts packages/fx-wasm/src/index.ts
COPY --from=fx /src/packages/fx-wasm/dist packages/fx-wasm/dist
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8080
USER node
CMD ["node", "apps/server/src/main.ts"]

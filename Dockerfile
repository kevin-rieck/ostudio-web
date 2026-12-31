# OPC UA Studio Web — production image (docs/plans/0001 slice 14).
# Runtime contract (see compose.yaml and docs/deployment.md): the container
# requires OSTUDIO_PUBLIC_ORIGIN and OPCUA_STUDIO_ADMIN_PASSWORD_FILE pointing
# at a mounted secret, and expects /data (writable) and /certs (read-only).

ARG NODE_IMAGE=node:24.15.0-slim

# engines + .npmrc (engine-strict) pin npm 11.13.0; the base image bundles 11.12.1.
FROM ${NODE_IMAGE} AS toolchain
RUN npm install -g npm@11.13.0 --ignore-scripts
WORKDIR /app
COPY .npmrc package.json package-lock.json ./
COPY apps/client/package.json apps/client/
COPY apps/server/package.json apps/server/
COPY packages/application/package.json packages/application/
COPY packages/contracts/package.json packages/contracts/
COPY packages/node-opcua-adapter/package.json packages/node-opcua-adapter/
COPY packages/test-support/package.json packages/test-support/

FROM toolchain AS build
RUN npm ci
COPY . .
RUN npm run build

FROM toolchain AS prod-deps
RUN npm ci --omit=dev

FROM ${NODE_IMAGE}
ARG VERSION=0.0.0
# Official node images ship user "node" with the fixed UID/GID 1000.
ENV NODE_ENV=production OSTUDIO_BUILD_VERSION=${VERSION}
LABEL org.opencontainers.image.title="OPC UA Studio Web" \
      org.opencontainers.image.description="Browser-based OPC UA client for inspecting and interacting with existing OPC UA Servers." \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.source="https://github.com/kevin-rieck/ostudio-web"
WORKDIR /app
# One COPY per path: copying package.json and dist together into one destination
# would flatten dist into the package root and break the nested workspace layout
# that exports, node_modules symlinks, and the static-asset default depend on.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/packages/application/package.json ./packages/application/package.json
COPY --from=build /app/packages/application/dist ./packages/application/dist
COPY --from=build /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/node-opcua-adapter/package.json ./packages/node-opcua-adapter/package.json
COPY --from=build /app/packages/node-opcua-adapter/dist ./packages/node-opcua-adapter/dist
COPY --from=build /app/apps/server/package.json ./apps/server/package.json
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/client/dist ./apps/client/dist
# The compiled application does not need package managers.
RUN mkdir -p /data /certs && chown node:node /data && chmod 750 /data \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
 && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
VOLUME /data
EXPOSE 8080
USER 1000:1000
# shortcut: the healthcheck assumes the default port 8080; change it together with PORT
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/health/live').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "--enable-source-maps", "apps/server/dist/main.js"]

# SPDX-License-Identifier: GPL-3.0-or-later
# HOLO Flower — bản chạy máy chủ (VPS). Xem docs/user-guide/cai-dat-may-chu-vps.md
# Build:  docker build -t flower-holoai .
FROM node:26-bookworm-slim AS build
WORKDIR /src
# Node 25+ không còn corepack: cài pnpm đúng phiên bản trong package.json
RUN npm install -g pnpm@10.34.10
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile
COPY apps apps
COPY packages packages
COPY docs docs
COPY scripts scripts
RUN pnpm build && node scripts/check-licenses.mjs --out apps/server/dist/THIRD_PARTY_LICENSES.txt

FROM node:26-bookworm-slim
ENV NODE_ENV=production \
    FL_MODE=server \
    FL_HOST=0.0.0.0 \
    FL_PORT=48300 \
    FL_DATA_DIR=/data \
    FL_WEB_DIR=/app/web \
    TZ=Asia/Ho_Chi_Minh
WORKDIR /app
COPY --from=build /src/apps/server/dist/main.cjs /src/apps/server/dist/main.cjs.LEGAL.txt /src/apps/server/dist/THIRD_PARTY_LICENSES.txt ./server/
COPY --from=build /src/apps/web/dist ./web
COPY LICENSE ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 48300
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.FL_PORT+'/api/v1/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/main.cjs"]

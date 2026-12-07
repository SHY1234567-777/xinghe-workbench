# 现有 Node 业务服务（AI、ASR、微信、ClawBot 推送）。不做登录，只接受网关转来的请求。

FROM node:22-slim

ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    PORT=5174 \
    HOST=0.0.0.0 \
    GATEWAY_MODE=1

WORKDIR /app

COPY xinghe-workbench/package.json xinghe-workbench/package-lock.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY xinghe-workbench/server.js ./
COPY xinghe-workbench/lib ./lib
COPY xinghe-workbench/templates ./templates
COPY xinghe-workbench/icons ./icons
COPY xinghe-workbench/index.html xinghe-workbench/manifest.json xinghe-workbench/sw.js ./

# 微信提醒用 vm 跑网页版数据层（源在 src/data，不再是 lib/cici-data 副本）。
# 2026-12-07：这条漏了导致线上报 ENOENT scandir '/app/src/data'，微信提醒全停。
COPY xinghe-workbench/src/data ./src/data

# 提醒状态、日志、快照都写在 data/ 下，挂卷持久化
RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 5174
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "require('net').connect(5174,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))"

CMD ["node", "server.js"]

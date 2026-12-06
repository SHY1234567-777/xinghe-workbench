#!/usr/bin/env bash
# 星禾·教师智能工作台 · 服务器端部署
# 由本地 release.ps1 调用，也可以在服务器上手动跑。
#
# 用法：bash remote-deploy.sh <tag>
#   例：bash remote-deploy.sh 20261129-2105

set -euo pipefail

TAG="${1:?用法: bash remote-deploy.sh <tag>}"
TAR="release-${TAG}.tar"
DIR="$HOME/xinghe-workbench"
COMPOSE="docker-compose.prod.yml"

cd "$DIR"

if [ ! -f "$TAR" ]; then
  echo "找不到镜像包 $TAR" >&2
  exit 1
fi

echo "=== 1. 备份数据 ==="
if [ "${SKIP_BACKUP:-0}" = "1" ]; then
  echo "跳过备份（SKIP_BACKUP=1）"
else
  mkdir -p backups
  # SQLite 在线备份，比直接 cp 安全（不会拿到写了一半的文件）
  sudo sqlite3 /var/lib/docker/volumes/xinghe-workbench_gateway-data/_data/gateway.db \
    ".backup '/home/deployed/xinghe-workbench/backups/gateway-${TAG}.db'"
  # PostgreSQL 备份（若 postgres 容器在跑）
  # 注意：用 compose 服务名定位，不能写死容器名 postgres —— 实际容器名是 xinghe-workbench-postgres-1，
  # 之前写 docker exec postgres 找不到容器，pg_dump 静默失败，备份出的是 0 字节空文件（2026-12-02 发现）。
  # 另外这台机器上还有赛务系统的 postgres（xinghe-saiwu-postgres-1），必须精确匹配本项目的容器。
  if sudo docker ps --format '{{.Names}}' | grep -q 'xinghe-workbench-postgres'; then
    sudo docker compose -f "$COMPOSE" exec -T postgres pg_dump -U xinghe -Fc xinghe \
      > "backups/pg-${TAG}.dump" 2>/dev/null \
      && echo "已备份 PostgreSQL：backups/pg-${TAG}.dump" || echo "⚠ PG 备份失败（容器可能未就绪）"
  fi
  # 业务侧数据是 JSON 和快照，打包即可
  sudo tar czf "backups/api-data-${TAG}.tar.gz" \
    -C /var/lib/docker/volumes/xinghe-workbench_api-data/_data . 2>/dev/null || true
  echo "备份文件："
  ls -lh backups/ | tail -5
fi

echo
echo "=== 2. 导入镜像 ==="
sudo docker load -i "$TAR"

echo
echo "=== 3. 启动 ==="
sudo docker compose -f "$COMPOSE" up -d
sleep 8

echo
echo "=== 4. 状态 ==="
sudo docker compose -f "$COMPOSE" ps --format '{{.Name}} | {{.Status}}'

echo
echo "=== 5. 清理旧版本（每个服务保留最近 3 个，baseline 不动）==="
for repo in xinghe-workbench-web xinghe-workbench-gateway xinghe-workbench-api; do
  sudo docker images "$repo" --format '{{.Tag}}' \
    | grep -vE '^(latest|baseline.*)$' \
    | sort -r | tail -n +4 \
    | while read -r t; do
        sudo docker rmi "${repo}:${t}" >/dev/null 2>&1 && echo "  删除 ${repo}:${t}" || true
      done
done

# 镜像包导入后就没用了，删掉省空间
rm -f "$TAR"
echo
echo "部署完成：$TAG"

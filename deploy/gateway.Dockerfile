# 星禾·教师智能工作台
# 构建上下文是仓库根目录，所以路径都从根写起。

FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    TZ=Asia/Shanghai

WORKDIR /app

# 依赖先装，改代码不用重装依赖
COPY platform/gateway/requirements.txt ./requirements.txt
# 国内网络直连 pypi.org 经常被 SSL 阻断（SSLError: UNEXPECTED_EOF），指定清华镜像源
RUN pip install --no-cache-dir -r requirements.txt \
    -i https://pypi.tuna.tsinghua.edu.cn/simple \
    --trusted-host pypi.tuna.tsinghua.edu.cn

# SDK 从 vendor 装；星使连接器（0.4.0）依赖天关 0.20.x，天关也从 vendor 装。
# --no-deps 是因为依赖版本统一由 requirements.txt + vendor 的 tianguan 管，避免 pip 另拉一份。
COPY platform/gateway/vendor ./vendor
# redis 这个 extra 是多实例部署必需的：TIANGUAN_SESSION_STORE=redis:// 时要用它
RUN pip install --no-cache-dir -e "./vendor/tianguan[fastapi,redis]" \
      -i https://pypi.tuna.tsinghua.edu.cn/simple --trusted-host pypi.tuna.tsinghua.edu.cn \
 && pip install --no-cache-dir --no-deps -e ./vendor/xingshi-connector

COPY platform/gateway/app ./app
# 迁移脚本 + Alembic 骨架：阶段 B 切 PG 时要在容器里跑
COPY platform/gateway/migrate_sqlite_to_pg.py ./migrate_sqlite_to_pg.py
COPY platform/gateway/alembic.ini ./alembic.ini
COPY platform/gateway/migrations ./migrations

# 数据目录挂卷；非 root 运行
RUN mkdir -p /app/data && useradd -r -u 10001 gateway && chown -R gateway:gateway /app
USER gateway

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/healthz', timeout=3).status == 200 else 1)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]

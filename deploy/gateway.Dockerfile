# 星禾教师工作台
# 构建上下文是仓库根目录，所以路径都从根写起。

FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    TZ=Asia/Shanghai

WORKDIR /app

# 依赖先装，改代码不用重装依赖
COPY platform/gateway/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# SDK 从 vendor 装；星使的 pyproject 把天关钉在 0.10.x，我们用的是 0.14（同样支持委派验签），
# 所以 --no-deps，由上面的 requirements.txt 统一管依赖版本。
COPY platform/gateway/vendor ./vendor
# redis 这个 extra 是多实例部署必需的：TIANGUAN_SESSION_STORE=redis:// 时要用它
RUN pip install --no-cache-dir -e "./vendor/tianguan[fastapi,redis]" \
 && pip install --no-cache-dir --no-deps -e ./vendor/xingshi-connector

COPY platform/gateway/app ./app

# 数据目录挂卷；非 root 运行
RUN mkdir -p /app/data && useradd -r -u 10001 gateway && chown -R gateway:gateway /app
USER gateway

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/healthz', timeout=3).status == 200 else 1)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]

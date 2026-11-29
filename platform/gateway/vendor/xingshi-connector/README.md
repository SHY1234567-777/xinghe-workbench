# 星使 HTTP 连接器 Python SDK

适用于 Python 3.11 及以上及 FastAPI。SDK 复用过所登录与验签，从同一份只读操作声明发布清单和调用入口，并统一校验授权、参数及响应上限。

## 安装

解压 `xingshi-connector-python-v0.1.0.zip`，从解压后的目录在业务系统的虚拟环境中安装。分发包包含对应版本的过所 wheel。其他依赖从项目已有的 Python 包索引安装。

```sh
python -m pip install --find-links ./wheels ./wheels/xingshi_connector-0.1.0-py3-none-any.whl
```

如需运行排班示例，再安装 `uvicorn`。业务系统已有过所时，可继续使用经过联调、支持委派验签的 0.10.x 版本。

## 接入已有系统

1. 复用现有的 `TianguanAuth`。新系统通过 `TianguanAuth.from_env(users=local_users)` 接入过所，`auth.install(app)` 挂载登录路由。纯接口组件可使用 `TianguanAuth.from_env()` 和服务端验签配置。
2. 配置 `Connector(auth, Config(...))` 和只读 `Operation`。配置来自本地代码。`system_code` 取过所配置，`tool` 默认由系统代码生成。`endpoint` 使用完整 HTTPS 地址。新清单涉及审核范围变更时使用独立调用地址。
3. 提供异步 `authorize(principal, permission)`，每次用已验签的 `(issuer, subject)` 查本地账号、操作权限和当前数据范围，返回 `Authorization(scope=...)`。异步 `query(request)` 在 `request.scope` 内使用已验证的参数查询，并返回可直接序列化为 JSON 的数据。业务拒绝可抛出 `ConnectorError(Code.FORBIDDEN, "你没有查看排班的权限。")`，普通异常会映射为通用 `unavailable`。
4. `sdk.install(app)` 挂载 `GET /agent/v1/manifest` 和调用路由，把清单地址交给星使管理员审核。`Skill` 和 `scope_epoch` 可选。开启 `scope_epoch` 后，`authorize` 一并返回同一授权快照的稳定 `scope_epoch`，SDK 在成功响应中输出对应头。

SDK 在调用入口只接受天关签发给本系统、代办方匹配的用户委派 Access Token。默认代办方是 `ai-assistant`，联调环境可用 `Config.actor` 指定测试代码。数据库和下游查询使用异步客户端，并设置适当的查询上限。参数的 `pattern` 使用 [RE2 语法](https://github.com/google/re2/wiki/Syntax)。

## 运行独立示例

设置测试天关中的目标系统配置和两个测试人员在目标系统内的专属编号，再从分发包的 `example/` 目录启动应用。

| 变量 | 值 |
| --- | --- |
| `TIANGUAN_ISSUER` | 测试天关的签发地址 |
| `TIANGUAN_CLIENT_ID`、`TIANGUAN_CLIENT_SECRET` | 目标系统的客户端配置 |
| `DEMO_ALICE_SUBJECT`、`DEMO_BOB_SUBJECT` | 两名测试人员的目标系统专属编号 |
| `DEMO_PUBLIC_URL` | 示例的公开基址，本机可用 `http://127.0.0.1:8080` |
| `DEMO_ALLOW_HTTP` | 本机联调时设为 `1`，星使也需开启本机 HTTP 接入选项 |

```sh
python -m pip install uvicorn
python -m uvicorn app:create_app --factory --host 127.0.0.1 --port 8080
```

访问 `/agent/v1/manifest` 读取清单。将两名测试人员的助手启用连接器后，调用 `shifts.list` 应分别返回各自的合成排班。直接访问清单中的调用入口且缺少委派令牌时，应得到 `401 unauthenticated`。

## 构建分发包

在星使仓库根目录安装构建工具后执行以下命令。Go 和 Python SDK 都使用 `sdk/conformance/http-v1.json` 验证协议。

```sh
python -m pip install 'build>=1' 'hatchling>=1.27,<2'
python sdk/python/pack.py
```

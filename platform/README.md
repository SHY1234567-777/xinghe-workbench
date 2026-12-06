# 星禾·教师智能工作台 · 接入层

天关登录、接口鉴权、星使连接器、容器编排。**没有改动工作台前端一行代码**——门禁在服务端做。

---

## 0. 部署环境（读之前必须先确认的事）

**这套系统是自建 VPS + Docker Compose，不接任何云厂商托管服务。**

| 组件 | 实际是什么 | 不要假设成 |
|---|---|---|
| 服务器 | 自有 VPS，部署目录 `~/xinghe-workbench`，编排文件 `docker-compose.prod.yml` | 腾讯云 / 阿里云 / AWS |
| **天关** | **我方自建 IDaaS**（`idaas.xinghexingsui.com`，Keycloak Realm `group-prod`，system code `cici-work`），SDK 在 `vendor/tianguan` | 腾讯 / 阿里 / 任何第三方身份服务 |
| 数据库 | 当前 SQLite（docker volume），规划迁到 **PostgreSQL 18 容器**，同栈部署 | 云数据库 RDS / Supabase / Neon |
| 对象存储 | 规划自建 MinIO 或 VPS 本地卷 | 云 COS / OSS |
| 对外入口 | nginx 容器，域名 `c6o9ex2w.singho-global.com`，**只有它开端口** | — |

本项目说的「云端」= **那台 VPS**，不是云厂商托管平台。数据从老师本地电脑搬到 VPS 就算上云。

任何方案如果引入 RDS、COS、托管 Redis、Serverless 之类的外部托管服务，方向就是错的，先回头看这一节。

> PostgreSQL 18 的官方 Docker 镜像有一个致命变更：`PGDATA` 从 `/var/lib/postgresql/data` 改成了 `/var/lib/postgresql/18/docker`，`VOLUME` 声明改成了 `/var/lib/postgresql`。
> **挂载点必须写 `pg-data:/var/lib/postgresql`**，照老教程挂 `/var/lib/postgresql/data` 会导致容器起不来，或者更糟——数据写进匿名卷，命名卷一直是空的，`docker compose down` 之后再 up 数据全丢且不报错。

---

## 1. 为什么是这个结构

天关的 SDK 只有 Python（FastAPI）和 Go 两版，官方明确要求「不要自己手写登录流程和凭证校验」。
工作台主体是 Node，所以鉴权单独起一个 Python 进程，Node 那边保持原样。

```
浏览器
  │  http://localhost:5173      ← 天关回调登记的是这个地址，所以浏览器必须从这里进
  ▼
┌─────────────────────────────────────────────────────────┐
│ 5173 入口  platform/edge/server.js                        │
│   · 页面：先问网关「登录了吗」，没登录 302 到 /auth/login   │
│   · /auth /agent /api /asr /ai：原样转给 8000              │
└─────────────────────────────────────────────────────────┘
  ▼
┌─────────────────────────────────────────────────────────┐
│ 8000 网关  platform/gateway（Python + 过所 SDK）           │
│   · /auth/*    天关登录（SDK 提供，不自己实现 OIDC）        │
│   · /api/*     会话校验 → 通过后注入身份头 → 转 5174        │
│   · /agent/v1  星使只读连接器                              │
└─────────────────────────────────────────────────────────┘
  ▼
┌─────────────────────────────────────────────────────────┐
│ 5174 业务  xinghe-workbench/server.js（现有 Node 服务）    │
│   · 只接受带 x-internal-token 的请求，绕过网关直连一律 401   │
└─────────────────────────────────────────────────────────┘
```

**为什么 5174 不能直接对外**：它不做登录，只要能看到 `x-tianguan-sub` 头就能冒充任何人。
所以它绑 127.0.0.1（容器里绑内网），并且校验共享口令。

---

## 2. 本地开发

```bash
node platform/dev.js
```

一条命令起三个进程，Ctrl+C 一起停。然后打开 **http://localhost:5173**（不要用 127.0.0.1，
Cookie 是绑域名的，用 IP 打开会一直循环登录）。

前置条件：

```bash
cd platform/gateway
python -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements.txt
.venv/Scripts/python.exe -m pip install -e "./vendor/tianguan[fastapi]"
.venv/Scripts/python.exe -m pip install --no-deps -e ./vendor/xingshi-connector
```

`platform/gateway/.env` 已经按开发环境配好（回调地址 `http://localhost:5173/auth/callback`）。

---

## 3. 第一次登录会发生什么

1. 访问 http://localhost:5173 → 302 到天关登录页。
2. 登录后回调 `/auth/callback`，SDK 校验签名、签发方、受众、`system:cici-work` 准入。
3. 在本地用户表里建这个人（SQLite，`platform/gateway/data/gateway.db`）。
4. **用户表为空时，第一个登录的人自动成为管理员**——否则没人能进后台做维护。
5. 回到页面，进入工作台。工作台自己的云账号登录还在，数据同步仍走云。

三种进不去的情况，各是各的原因：

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 「没有进入本系统的权限」 | 天关里没给你 `cici-work` 的准入 | 找系统负责人在天关管理台批，或等下一张凭证（约 5 分钟） |
| 「Invalid parameter: redirect_uri」 | 回调地址和天关登记的不完全一致 | 核对 `TIANGUAN_REDIRECT_URI`，协议/域名/端口/路径/末尾斜杠都要一样 |
| 一直跳回登录页 | Cookie 没存下（用 IP 访问、或 https 回调配了 http） | 用 localhost 访问，统一协议 |

---

## 4. 管理员维护

网页端有接口，命令行更方便：

```bash
cd platform/gateway
.venv/Scripts/python.exe -m app.admin list
.venv/Scripts/python.exe -m app.admin bind <编号前 8 位> 13800000000
.venv/Scripts/python.exe -m app.admin role <编号> admin
```

绑定的含义：这个天关身份对应哪个云账号。**当前只做记录，不改变登录方式**——
老师进来以后还是用云账号同步数据。等数据迁到自建后端，这张表直接复用。

---

## 5. 已经验证过的

| 项 | 结果 |
| --- | --- |
| 天关客户端凭据 | ✅ 服务账号令牌换取成功；`get_system()` 返回 `cici-work / cici工作台 / scopes: [basic]` |
| 登录跳转 | ✅ 302 到 `idaas.xinghexingsui.com/realms/group-prod/...`，带 PKCE，回调地址被接受 |
| 未登录访问页面 | ✅ `302 → /auth/login?return_to=%2F` |
| 未登录访问接口 | ✅ `401 {"error":"UNAUTHENTICATED"}` |
| 绕过网关直连 5174 | ✅ `401` |
| 页面身份注入 | ✅ 有会话时 `<head>` 后注入 `window.__TG_USER` |
| 星使清单 | ✅ `/agent/v1/manifest` 返回 `cici_work_query` / `workbench.me` |
| 星使未带委派令牌 | ✅ `401 {"error":{"code":"unauthenticated"}}` |
| 真实浏览器打开 `localhost:5173` | ✅ 自动跳到天关登录页「登录天关」，回调地址被接受 |
| 用户表接口 | ✅ 17 项测试全过（`pytest tests`） |

**没验证的**：输入账号密码后的完整回调（需要你的天关账号）。
`/auth/callback` 换凭证、建本地用户、跳回工作台这三步只能你登录一次才知道。

---

## 6. 容器部署

```bash
cp deploy/.env.example .env      # 填域名、天关密钥、INTERNAL_TOKEN
docker compose up -d --build
docker compose logs -f gateway
```

四个服务：`web`（nginx，仅它对外开端口）、`gateway`、`api`、`redis`。
生产必须用 Redis 存会话——`memory://` 下每个进程一份会话，多实例等于没登录。

### 上线前必须做的

- [ ] 天关管理台把回调地址改成 `https://c6o9ex2w.singho-global.com/auth/callback`，环境改「正式」
- [ ] 轮换天关密钥（开发环境的密钥已经在本机明文出现过）
- [ ] `.env` 里的 `INTERNAL_TOKEN` 换成新随机串
- [ ] 确认服务器时间同步（凭证只容忍 30 秒偏差）
- [ ] 给老师开通 `cici-work` 的准入，否则谁都进不去
- [ ] 外部定时器改成打 `https://<域名>/api/remind/tick?token=<REMIND_TICK_TOKEN>`

---

## 7. 数据层已迁到自建库（2026-11-29 晚）

WorkBuddy 云端托管停服（`/.cloud/auth` 返回 `invalid_client`，凭据被吊销），
所以老师的数据不再存云，改存自建 SQLite。前端没有重写：新增了一层适配器
`xinghe-workbench/src/data/00-local-cloud.js`，把原来调云 SDK 的地方翻译成我们自己的接口。

```
浏览器                      网关 8000                    SQLite
GET /api/session   →  验天关会话，返回「这是谁」
GET /api/data      →  按 sub 取整份数据          ← workbench 表（一人一行）
PUT /api/data      →  整份覆盖保存（前端本来就这么推）
POST /api/db       →  共用表读写                 ← app_rows 表（问卷、目录、模板）
GET  /api/public/form/{id}  → 匿名读开放中的问卷（学生填表用）
POST /api/public/submissions → 匿名交卷，校验问卷开着 + 口令对得上
```

**导入数据**（在 `platform/gateway` 目录下）：

```bash
.venv/Scripts/python.exe -m app.import_data   <payload.json> --sub c246bb7f
.venv/Scripts/python.exe -m app.import_tables <global_tables.json>
```

`import_data` 会先备份旧数据到 `data/backup/`，再整份覆盖。`--sub` 写天关编号前 8 位即可。

前端适配器的两个关键行为：

- 拉下来 → 本机补齐字段 → 又推回去，会导致每开一次页面白写 340KB。
  适配器记住了上次拉到的序列化结果，内容没变就不发请求。
- 学生问卷走匿名接口：`?form=` 的页面在入口层不设门禁，但页面里拿不到任何老师数据，
  问卷接口也受「问卷开着 + 口令对得上」约束。

## 8. 微信提醒已改接自建库（2026-11-29 晚）

`lib/remind.js` 原来靠「手机号 + 密码去云端登录，再拉 workbench_data」取数据，云端停服后这条链路是死的。
现在改成优先走内部接口：

```
remind.js  →  GET http://gateway:8000/internal/workbench?sub=<天关编号>
              header: x-internal-token
```

- 路径在 `/internal/` 下，入口服务和 nginx 都不转发，外网到不了；只认共享口令。
- 拿不到才退回老云端调用，再拿不到才用快照。
- 老师的 `subject` 从前端 `window.__TG_USER.sub` 带上去（`18c-remindpush.js`），存在提醒配置里。
  没绑 subject 时，接口只在库里恰好有一份数据时才返回，方便单老师部署。

实测（用真实数据跑 `buildMessage`）：

```
来源: local
标题: Cici · 今天 1 件
正文: 今天要完成 - 早起 / 本周还欠着 13 件 / 升学状态停着 53 条
```

**还差一步：微信要重新绑一次。** deviceKey 和 clawbotId 只存在旧服务器的
`data/remind.json` 里，不在云数据库中，导出工具导不出来（导出包的 `reminder_settings.json`
里也写明了这一点）。老师在「提醒」页扫一次码即可，之后定时推送就能正常跑。

## 9. 已知限制（别当成 bug）

1. **微信提醒要重新绑一次才能发**。代码已经改好（见第 8 节），但旧的 deviceKey/clawbotId
   只存在旧服务器的 `data/remind.json` 里，导不出来，得老师在「提醒」页重新扫码。
2. **星使目前只能查身份**（`workbench.me`）。课表、待办、学生现在在自建库里了，
   技术上可以开放，但要先把 `authorize` 的数据范围和权限定义清楚，不适合顺手放出去。
3. **星使没有推送能力**。SDK 是只读连接器。推送是 ClawBot 那条链路，见上一条。
4. **本地用户表不做权限重置**。接入说明书第 8.2 节要求 `access_restarted` 时把本地权限
   重置为最小。本系统没有挂在本地表上的业务权限，绑定关系是「这个人是谁」而不是
   「他能做什么」。这是说明书允许的「书面说明不做的理由」。
5. **本地开发重启网关会掉登录**。`TIANGUAN_SESSION_STORE=memory://` 是内存存储，
   重启即清空。多花一次 SSO 跳转就能回来，不是 bug。生产用 Redis 没这个问题。
6. **Docker 没在本机验证过**（这台机器没装 Docker）。YAML 语法已校验，镜像构建要在部署机上跑。
7. **老云 SDK 还在页面里**（`cloud-sdk.js` 被内联），因为启动逻辑里有
   `if (!window.WorkBuddyCloud)` 的兜底判断。它现在是死代码，适配器优先，不影响功能。

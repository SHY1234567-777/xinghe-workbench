# 给 AI 助手：星禾微信抓取修复补丁

老师电脑上已经装过「星禾微信抓取助手」，从微信拉学生信息表时提示所选范围内没有表。这个补丁修复私聊扫描只检查最近 40 个会话的问题，不用重装助手。

## 你要做的（一句话）

解压这个补丁包，在补丁目录里用 PowerShell 执行：

```
powershell -NoProfile -ExecutionPolicy Bypass -File "补丁安装.ps1"
```

脚本会自己做：停旧助手 → 备份旧文件 → 更新微信扫描程序和解析快照 → 修两个 bat 的换行 → 重启助手 → 自检能不能读到微信。全程不用手动输入，结果写在 `patch-result.json`（`ok:true` 就是成功）。

## 前提

- 老师电脑上已经装过完整助手（`%LOCALAPPDATA%\XingheAgent` 目录存在）。没有的话，先按之前那个完整包的 `交给AI安装.md` 装一次，再来打这个补丁。
- 微信客户端处于登录状态。

## 怎么判断成功

1. `patch-result.json` 里 `"ok": true`；
2. 最后一步「微信读取自检」显示「已授权，会话数 N」（N>0）；
3. 打开工作台网页，重新点一次「拉取信息表」，能找到所选时间范围内的私聊信息表。

任何一步失败，把 `patch-result.json` 发回来，不要自己改脚本。

## 别做的事

- 不要删 `%LOCALAPPDATA%\XingheAgent`（老师的微信读取环境和开机自启都在那）。
- 不要重新建 Python 环境、不要重装 node——那些都装好了，本补丁不碰。
- 不要改 token 或 config.json。

## 说明

补丁包需要包含 5 个文件：`wechat.js`、`wechat_bridge.py`、`_parser-snapshot.js`（解析规则快照）、`补丁安装.ps1`、`给AI的指令.md`。原来的完整助手包不用再发。

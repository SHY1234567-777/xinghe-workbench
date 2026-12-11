# 共享任务清单

认领任务后补全负责人、范围和验收条件。完成后记录验证结果与对应日志，并更新 `HANDOFF.md`。

状态统一使用：待认领、进行中、待验证、已完成、受阻。

| ID | 任务 | 负责人 | 状态 | 修改范围 | 验收条件 | 依赖或阻塞 | 最近更新 |
|---|---|---|---|---|---|---|---|
| COLLAB-001 | 建立项目 AI 协作文档并规定上线后同步 GitHub | Codex | 已完成 | `AGENTS.md`、`docs/ai-collab/` | 必读规则、交接、任务清单和日志说明齐备，上线闭环包含 Git 提交与推送要求 | 无 | 2026-12-11 |
| COLLAB-002 | 在每次任务开始时识别并反馈非本次 AI 的改动 | Codex | 进行中 | `AGENTS.md`、`docs/ai-collab/RULES.md`、`HANDOFF.md`、本轮日志 | 规则要求检查最近提交、最新交接日志和工作区；发现其他协作者或归属不明的操作时，先向使用者反馈改动摘要，再继续不影响这些改动的任务；本轮文档提交并推送到 GitHub | 工作区中助手包构建脚本及产物属于另一项工作，不得混入本次提交 | 2026-12-11 |
| SYNC-20261211-01 | 同步工作台积压的本地改动到 GitHub | Codex | 已完成 | 工作区内已存在的网关、前端、测试、工具和说明文件；协作文档单独核对 | 网关 65 项测试通过，前端构建回归通过，检查暂存内容，提交并推送后确认远端分支状态 | 无 | 2026-12-11 |
| BUG-20261211-02 | 将问问 AI 输入区补齐为聊天式附件编辑器 | Codex | 已完成 | `xinghe-workbench/src/app/15-ai.js`、`src/app/18-events.js`、`src/app/19-login-boot.js`、`src/styles/05-pages-ai.css`、`server.js`、`lib/ai.js`、构建产物和 AI 输入回归测试 | 图片与支持的文档可先添加并预览/移除；文件选择、剪贴板和拖放均不自动发送；文字与附件同发；Enter 发送、Shift+Enter 换行；无文字时也能通用识图；完整构建回归通过 | 已上线，见 `REL-20261211-01` | 2026-12-11 |
| REL-20261211-01 | 上线问问 AI 聊天输入及相关教师工具 | Codex | 已完成 | `xinghe-workbench/src/app/15-ai.js`、`src/app/18-events.js`、`src/app/19-login-boot.js`、`src/styles/05-pages-ai.css`、`xinghe-workbench/lib/ai.js`、`server.js`、构建脚本、AI 测试和生成的 `index.html` | 仅构建并发布本次 AI 范围；线上页面与 API 探测通过；核对暂存文件，提交并推送上线对应代码 | 生产环境验证通过；提交 `3f875de` 已推送至 `origin/master` | 2026-12-11 |
| FEAT-20261211-03 | 扩展问问 AI 的教师工作台操作能力 | Codex | 待验证 | `xinghe-workbench/src/app/15-ai.js`、`lib/ai.js`、`server.js`、`build-single.js`、`tools/test-ai-teacher-tools.js`、`index.html` | 已接入 36 项教师端读取与写入工具；写操作展示可读预览并等待老师确认；删除需明确提出，显示影响并确认后执行，删除不提供撤销；需在已登录工作台完成实际 AI 问卷创建验证 | 部署已完成，待使用真实 AI 服务端到端验证；管理后台账号与系统权限不属于教师端操作 | 2026-12-11 |
| BUG-20261211-04 | 修复微信信息表在有效时间范围内被误报为空 | Codex | 已完成 | `xinghe-workbench/lib/wechat.js`、`bridge/wechat_bridge.py`、本机补丁包和回归测试 | 第 45 个私聊模拟测试通过；教师电脑补丁安装成功，最近 7 天真实微信拉取到 1 份信息表 | 无 | 2026-12-11 |
| BUG-20261211-05 | 生成包含信息表扫描修复的完整微信助手安装包 | Codex | 已完成 | `xinghe-workbench/tools/build-local-agent-package.py`、`dist` 完整安装包、安装说明 | 完整包含修复版 `wechat.js`、`wechat_bridge.py` 与解析快照；包含全量运行时和安装脚本；说明覆盖新装和旧版升级；归档校验通过 | 无 | 2026-12-11 |

## 登记约定

- 每项任务使用稳定 ID，例如 `COLLAB-001` 或 `BUG-20261211-01`。
- 验收条件应可检查，注明需要运行的测试、人工核对或上线验证。
- 上线任务只有在运行验证成功，并完成对应代码的 Git 提交和 GitHub 推送后，才能标记为已完成。
- 受阻任务写明阻塞原因、需要的输入和下一步动作。

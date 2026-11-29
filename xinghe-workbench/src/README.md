# src/ 源码结构

2026-11-13 从单文件拆出。**产物仍是单文件**（`index.html`），部署方式不变。

## 目录

```
src/
  shell.html          页面骨架。两个占位符：@@CSS@@ 和 @@APP@@
  styles/
    01-base.css           变量、布局、通用组件（1701 行）
    02-theme-v2.css       V2 视觉系统（旧覆盖层，仍生效）
    03-theme-warm.css     暖色毛玻璃主题（当前主视觉）
    04-pages-show.css     课堂展示 / 看板 / 备课 / 提醒 / 周报
    05-pages-ai.css       问问AI
    06-skin.css           换肤层：只覆盖颜色、圆角、阴影、模糊、渐变
    07-ambient.css        动态背景：六套主题各一个场景
  app/
    01-core.js            启动、工具函数、toast
    02-home.js            首页与备份
    03-class-detail.js    班级详情
    04-homework.js        班级作业
    05-schedule.js        课表与待办
    06-modals.js          建班 / 加人 / 数据弹层
    07-checkin.js         接龙表导入
    08-students.js        学生列表与全局搜索
    09-profile.js         学生档案与对接表
    10-paste.js           粘贴识别弹层
    11-show.js            课堂展示与录音转写
    12-follow.js          升学跟进看板
    14-remind.js          提醒中心
    15-ai.js              问问AI
    16-report.js          教学数据与周报
    17-router.js          路由
    18-events.js          事件委托与全局交互
    19-login-boot.js      登录页与启动
  data/
    01-base.js            常量、12 态枚举、日期工具
    02-fields.js          学生 20 字段 + 对接表 13 项
    03-parse-profile.js   学生信息粘贴识别
    04-weekly.js          周次评 9 项 + 作业记录
    05-parse-roster.js    批量加学生的名单解析
    06-parse-checkin.js   微信接龙表解析
    07-rubric.js          评分表与提醒阈值
    08-show-rubric.js     课堂展示考核 + 判档 + buildSeed
    09-storage.js         本地存取
    10-cloud.js           云端同步、登录、normalize 迁移
    11-calc.js            指标计算
    12-api.js             对外 API（DB 对象，168 个方法）
```

## 待办模型（2026-11-13 换代）

`tasks` 从 8 字段的"小本子"扩成 23 字段，字段来源是教研工作台那套：

| 老字段（保持原名） | 新字段 |
|---|---|
| `id` `date` `time` `text` `done` `done_at` `created_at` `sort` `ref` | `status` `source` `tag` `due` `time_label` `target` `waiting` `next_step` `follow_up` `link` `note` `unconfirmed` `genKey` `origin_date` |

**两条硬规则**：

1. **`done` 与 `status` 永远同步。** `toggleTask` 会同时改两个；`setTaskStatus` 也一样。只认 `done` 的老代码不用改。
2. **没有 `genKey` 的待办是手工的，有 `genKey` 的是规则生成的。** 规则生成、删除留墓碑、导入去重都靠这个字段区分。

三个新集合：

```
templates[]   固定规则：{ title, rule:{type:weekly|daily, weekdays[]}, enabled, confirmed, ... }
weekPlans{}   周计划：{ '周一日期': { items: [{ id, title, done, parentId, order, due, note }] } }
tombstones[]  墓碑：['规则id|日期']，删掉的实例不再生成
```

## 测试

```bash
node tools/test-db.js
```

33 条，覆盖：老数据迁移、done/status 同步、规则生成的三种保证（只补缺 / 墓碑不复活 / 待确认不生成）、周计划存取、旧教研数据导入。

数据层不碰 DOM，测试在 Node 里直接跑，不需要浏览器。

## 换肤层（06-skin.css）

**只覆盖视觉，不动布局。** 放在最后加载，能盖住 01~05 的旧值。

为什么单独一层：课堂展示、学生档案这些页面的结构是老师验证过的，直接改原 CSS 容易顺手改到布局。这一层只有颜色、圆角、阴影、模糊、渐变，改错了顶多难看，不会点不动。

管四件事：

1. **变量重定义** —— `--brand` 从橙 `#FF8A5B` 换成豆沙 `#B5727C`，`--bg` 换成奶油 `#FAF6F0`，边框从"品牌色半透明"换成暖灰
2. **六套主题** —— `[data-theme="blush|sage|mist|apricot|lilac|ink"]`，只覆盖主色和底色色相
3. **去毛玻璃** —— `backdrop-filter:none`，半透明白底改纯白；`body::before` 的四层光斑关掉
4. **输入框改填充** —— 从描边改成色块底，这一条比换颜色更能让人感觉"软"

**课堂展示为什么没被改坏**：它的样式全部走变量（`04-pages-show.css` 里零硬编码颜色），换变量自动跟随，结构、字段、判档逻辑一行没动。

## 动态背景（07-ambient.css）

每套主题一个场景，纯 CSS 造型，不引图片、不加依赖（单文件打包约束）：

| 主题 | 场景 |
|---|---|
| 豆沙 blush | 花瓣飘落 |
| 鼠尾草 sage | 草随风摆 + 三朵花 + 远处一棵树 |
| 雾蓝 mist | 三朵云横向飘 + 两只鸟飞过 |
| 杏奶 apricot | 叶子打旋落下 + 两团暖光呼吸 |
| 藕荷 lilac | 星点闪烁 |
| 暖深 ink | 月亮 + 星点 + 四只萤火游动 |

**性能三条**：只动 `transform` / `opacity`（不触发重排）；透明度压在 0.3 左右，不跟正文抢；`prefers-reduced-motion` 下全部停掉，手机上元素自动减量。

调试单套主题：地址后加 `?theme=sage`（可选 blush/sage/mist/apricot/lilac/ink）。

## 三条规则

**1. 拼接顺序 = 文件名排序。** `01-`、`02-`… 前缀不能乱改。CSS 和 JS 各自独立排序，都拼在同一个位置。

**2. 所有 JS 仍在同一个 IIFE 里。** 拆的是文件，不是作用域。`01-core.js` 里声明的变量，`18-events.js` 直接用——跟拆分前完全一样。所以**不要加 `export`/`import`**，加了就全坏。

**3. 改代码只改 `src/`。** 根目录那两个大文件（`Cici老师工作台_首页与班级详情_20261024.html`、`cici-data-20261024.js`）是拆分**来源**，历史存档，不再修改。改了也不会进入产物——`build-single.js` 已经不读它们了。

## 构建

```bash
node build-single.js            # 出 index.html
node build-single.js --verify   # 构建后与基线逐字节比对
```

`--verify` 会与 `_baseline_index.html` 比对。基线是 2026-11-13 拆分前的产物，**只在确认改动无误后**才更新：

```bash
cp index.html _baseline_index.html
```

## 拆分是怎么做的

`tools/split_source.py` 按行号切片，不改内容：

```bash
python tools/split_source.py --check   # 只校验行数，不写文件
python tools/split_source.py           # 真正拆分（会覆盖 src/）
```

三个坑，都已经踩过：

1. **行尾必须是 CRLF。** 原文件是 `\r\n`，Python 用默认 `newline` 写会变成 `\n`，产物整个变样。脚本里所有读写都带 `newline=""`。
2. **比较行要 `strip()`。** 因为每行末尾带 `\r`，`lines.index("<style>")` 找不到。
3. **`replace` 的第二个参数不能传字符串。** 源码里有 `'\\\\$&'`，会被当成「匹配内容」展开成 `<script src=...>`，把代码写坏。构建脚本里一律用 `() => 内容`。

## 回滚

拆分前的完整快照：

```bash
D:/AI/WorkBuddy/教师工作台_源码备份_20261113.tar.gz
```

解压覆盖当前目录即可（不含 1.8G 的 `.vc` 测试缓存和 `node_modules`，这两个可重建）。

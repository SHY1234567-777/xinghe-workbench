#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成免登录的本地预览页 星禾工作台-新版预览.html

- 复制 index.html
- 关掉登录门禁、关掉云端推送（只在本机 localStorage 里跑）
- 注入一份演示数据：3 个班（含 1 个已结课班 + 结课去向），班班有学生、有状态、有周自评
不改 index.html 本身。

数据种子带版本号：改了下面的 SEED_VER，用户刷新页面就会自动换新数据，
不用手动加 ?reseed=1。（以前只看「有没有 key」，被空的旧数据卡住过。）
"""
import json, io, os

SEED_VER = '2026-12-06-a'

SRC = os.path.join(os.path.dirname(__file__), 'index.html')
DST = os.path.join(os.path.dirname(__file__), '星禾工作台-新版预览.html')

DEFAULT_HASH = '#/class/c0725'   # 打开就落在已结课班上，能直接看「去向」

CLS = [
    {"id": "c0725", "name": "0725 班", "term_id": "t1", "in_term": True,
     "open_date": "2026-07-25", "start_date": "2026-07-25",
     "note": "7 月暑期班 · 已结课，学员去向登记中", "closed": True,
     "total_students": 0, "effective_count": 0, "market_joint_count": 0, "transfers_out": []},
    {"id": "c1025", "name": "1025 班", "term_id": "t1", "in_term": True,
     "open_date": "2026-10-25", "start_date": "2026-10-25",
     "schedule": {"days": [1, 2, 4, 6, 7], "time": "15:30", "duration": 120},
     "note": "10 月班 · 推进期，二咨两个待跟", "closed": False,
     "total_students": 0, "effective_count": 0, "market_joint_count": 0, "transfers_out": []},
    {"id": "c1111", "name": "1111 班", "term_id": "t1", "in_term": True,
     "open_date": "2026-11-11", "start_date": "2026-11-11",
     "schedule": {"days": [1, 3, 5, 7], "time": "18:30", "duration": 90},
     "note": "11 月新班 · 刚开班，都在一咨", "closed": False,
     "total_students": 0, "effective_count": 0, "market_joint_count": 0, "transfers_out": []},
]

# (班, 序号, 中文名, 英文名, 当前阶段, 标记, 备注, 去向(n2), 阶段变更历史[(日期,阶段)])
# 阶段 id：9 一咨·父母不知道 / 8 一咨·父母知道 / 6 二咨·父母不支持 / 4 二咨·父母支持
#           3 三咨·单报 / 2 三咨·连报 / 11 退款 / 12 延期
ROWS = [
    # ---------- 0725 班：已结课，14 人，5 人已开班 ----------
    ("c0725", 1, "王梓萱", "Ivy", 3, [], "续到星二，暑期班直接接上",
     ("started", "星二", "张老师"),
     [("2026-07-30", 9), ("2026-08-10", 6), ("2026-08-22", 4), ("2026-09-02", 3)]),
    ("c0725", 2, "李子航", "Jimmy", 2, [], "连报，家长很认可",
     ("started", "星二", "张老师"),
     [("2026-07-28", 9), ("2026-08-08", 8), ("2026-08-20", 4), ("2026-08-30", 2)]),
    ("c0725", 3, "张欣怡", "Echo", 3, [], "口语偏弱，星二要看分班测",
     ("started", "星三", "陈老师"),
     [("2026-07-29", 9), ("2026-08-09", 8), ("2026-08-21", 6), ("2026-09-01", 3)]),
    ("c0725", 4, "刘嘉豪", "Jason", 2, ["market_joint"], "市场部成交时已连报",
     None, [("2026-07-26", 9), ("2026-08-12", 4), ("2026-08-26", 2)]),
    ("c0725", 5, "陈思远", "Yuki", 3, [], "",
     None, [("2026-07-31", 9), ("2026-08-14", 6), ("2026-08-25", 3)]),
    ("c0725", 6, "杨雨桐", "Kevin", 3, [], "妈妈问过星二教材，还在犹豫",
     None, [("2026-08-02", 9), ("2026-08-16", 8), ("2026-08-28", 3)]),
    ("c0725", 7, "赵一鸣", "Sherry", 3, ["maker"], "创客作品拿过区里奖",
     ("started", "星三", "陈老师"),
     [("2026-07-27", 9), ("2026-08-11", 8), ("2026-08-24", 3)]),
    ("c0725", 8, "黄若昕", "Tony", 3, [], "",
     None, [("2026-08-03", 9), ("2026-08-18", 4), ("2026-09-03", 3)]),
    ("c0725", 9, "周子墨", "Lily", 3, [], "", None, [("2026-08-05", 9), ("2026-08-19", 8), ("2026-09-04", 3)]),
    ("c0725", 10, "吴诗涵", "Eric", 3, [], "", None, [("2026-08-06", 9), ("2026-08-20", 6), ("2026-09-05", 3)]),
    ("c0725", 11, "徐嘉宁", "Cathy", 2, [], "", ("started", "星二", "张老师"),
     [("2026-08-01", 9), ("2026-08-13", 8), ("2026-08-27", 2)]),
    ("c0725", 12, "孙浩宇", "Leo", 11, [], "8 月底退费，家里搬去外地",
     None, [("2026-08-04", 9), ("2026-08-21", 4), ("2026-08-29", 11)]),
    ("c0725", 13, "马晨曦", "Nina", 12, [], "延到 1111 班，已跟进",
     None, [("2026-08-07", 9), ("2026-08-23", 4), ("2026-09-06", 12)]),
    ("c0725", 14, "朱可欣", "Sam", 9, [], "三次课没来，电话没接",
     None, [("2026-08-09", 9)]),

    # ---------- 1025 班：在读，12 人 ----------
    ("c1025", 1, "胡文博", "Hank", 4, [], "", None,
     [("2026-10-27", 9), ("2026-11-05", 8), ("2026-11-16", 4)]),
    ("c1025", 2, "郭雨欣", "Iris", 9, [], "只来过一次体验课", None, [("2026-10-28", 9)]),
    ("c1025", 3, "何俊熙", "Jack", 9, [], "", None, [("2026-10-28", 9)]),
    ("c1025", 4, "示例同学", "Kelly", 4, ["growth_confirmed"], "二咨确认了孩子变化", None,
     [("2026-10-29", 9), ("2026-11-08", 8), ("2026-11-18", 4)]),
    ("c1025", 5, "林晓彤", "Linda", 6, ["growth_confirmed"], "爸爸反对，妈妈还想再谈", None,
     [("2026-10-30", 9), ("2026-11-09", 8), ("2026-11-15", 6)]),
    ("c1025", 6, "罗天佑", "Mark", 2, [], "连报，爸爸是主决策人", None,
     [("2026-10-31", 9), ("2026-11-07", 6), ("2026-11-14", 4), ("2026-11-22", 2)]),
    ("c1025", 7, "郑安然", "Nancy", 3, [], "单报星二", None,
     [("2026-11-01", 9), ("2026-11-10", 4), ("2026-11-20", 3)]),
    ("c1025", 8, "梁思琪", "Oscar", 8, [], "", None, [("2026-11-02", 9), ("2026-11-12", 8)]),
    ("c1025", 9, "谭亦辰", "Peter", 6, [], "孩子抗拒，妈妈在劝", None,
     [("2026-11-03", 9), ("2026-11-11", 8), ("2026-11-19", 6)]),
    ("c1025", 10, "施雨萌", "Amy", 9, ["market_joint"], "市场连报，不在本班漏斗", None, [("2026-11-04", 9)]),
    ("c1025", 11, "顾子轩", "Owen", 4, ["growth_confirmed"], "", None,
     [("2026-11-05", 9), ("2026-11-13", 8), ("2026-11-21", 4)]),
    ("c1025", 12, "严思彤", "Sophia", 8, [], "下周约二咨", None, [("2026-11-06", 9), ("2026-11-23", 8)]),

    # ---------- 1111 班：刚开班，8 人 ----------
    ("c1111", 1, "唐若曦", "Daisy", 9, [], "", None, [("2026-11-11", 9)]),
    ("c1111", 2, "傅一诺", "Allen", 9, ["market_joint"], "", None, [("2026-11-11", 9)]),
    ("c1111", 3, "蒋佩琪", "Peggy", 8, [], "家长会来过了", None, [("2026-11-12", 9), ("2026-11-20", 8)]),
    ("c1111", 4, "沈嘉树", "Justin", 9, [], "", None, [("2026-11-12", 9)]),
    ("c1111", 5, "卢念安", "Zoe", 8, [], "", None, [("2026-11-13", 9), ("2026-11-22", 8)]),
    ("c1111", 6, "崔浩然", "Harry", 9, ["maker"], "喜欢动手，创客方向", None, [("2026-11-14", 9)]),
    ("c1111", 7, "秦悦然", "Grace", 9, [], "", None, [("2026-11-15", 9)]),
    ("c1111", 8, "董亦凡", "Ivan", 8, [], "妈妈问过分班", None, [("2026-11-16", 9), ("2026-11-24", 8)]),
]

# 周自评：给在读班几个人铺 2~3 周，名单里「周自评」列才有数
WEEKLIES = [
    ("c1025-s1", 1, "2026-10-27"), ("c1025-s1", 2, "2026-11-03"), ("c1025-s1", 3, "2026-11-10"),
    ("c1025-s1", 4, "2026-11-17"), ("c1025-s1", 5, "2026-11-24"),
    ("c1025-s4", 1, "2026-10-29"), ("c1025-s4", 2, "2026-11-05"), ("c1025-s4", 3, "2026-11-12"),
    ("c1025-s6", 1, "2026-10-31"), ("c1025-s6", 2, "2026-11-07"), ("c1025-s6", 3, "2026-11-14"),
    ("c1025-s7", 1, "2026-11-01"), ("c1025-s7", 2, "2026-11-08"),
    ("c1025-s12", 1, "2026-11-06"), ("c1025-s12", 2, "2026-11-13"),
    ("c1111-s1", 1, "2026-11-11"), ("c1111-s1", 2, "2026-11-18"),
    ("c1111-s3", 1, "2026-11-12"),
    ("c0725-s1", 1, "2026-07-27"), ("c0725-s1", 2, "2026-08-03"), ("c0725-s1", 3, "2026-08-10"),
    ("c0725-s2", 1, "2026-07-28"), ("c0725-s2", 2, "2026-08-04"),
]

students, logs = [], []
for cid, seq, cn, en, st, flags, note, n2, hist in ROWS:
    sid = "%s-s%d" % (cid, seq)
    s = {
        "id": sid, "name": cn, "en_name": en,
        "class_id": cid, "revenue_class_id": cid, "revenue_teacher_id": "cici",
        "enroll_level": "双连报" if st == 2 else "星一",
        "initial_status": hist[0][1] if hist else st,
        "current_status": st,
        "status_updated_at": hist[-1][0] if hist else "2026-11-20",
        "note": note, "created_at": "2026-07-20",
        "market_joint": "market_joint" in flags,
        "maker": "maker" in flags,
        "growth_confirmed": "growth_confirmed" in flags,
    }
    if n2:
        s["new2_status"] = n2[0]
        s["new2_star"] = n2[1]
        s["new2_teacher"] = n2[2]
        s["new2_updated_at"] = "2026-09-10"
    else:
        s["new2_status"] = "none"
        s["new2_star"] = ""
        s["new2_teacher"] = ""
    students.append(s)

    prev = s["initial_status"]
    for day, to in hist:
        logs.append({
            "id": "%s-l%d" % (sid, len(logs)),
            "student_id": sid,
            "dim": "stage",
            "from_status": prev, "to_status": to,
            "changed_at": day, "changed_by": "cici", "reason": "",
        })
        prev = to

    if n2:
        logs.append({
            "id": "%s-l%d" % (sid, len(logs)),
            "student_id": sid,
            "dim": "new2",
            "from_status": 0, "to_status": 1,
            "from_text": "未开班", "to_text": n2[1] + "·" + n2[2],
            "changed_at": "2026-09-10", "changed_by": "cici",
            "reason": "结课后登记去向",
        })

# effective_count 是开班时锁定的，代码不会替演示数据重算，这里按名单实际算：
# 总人数 / 市场连报人数 / 有效人数（总人数 − 市场连报）
for c in CLS:
    n = len([x for x in students if x["class_id"] == c["id"]])
    m = len([x for x in students if x["class_id"] == c["id"] and x["market_joint"]])
    c["total_students"] = n
    c["market_joint_count"] = m
    c["effective_count"] = n - m

db = {
    "version": 1,
    "region": "",
    "term": {"id": "t1", "name": "本学期", "start_date": "2026-09-01", "end_date": "2027-01-20"},
    "settings": {"targetRate": 0.6, "teacherName": "Cici 老师"},
    "classes": CLS,
    "students": students,
    "status_logs": logs,
    "profiles": None, "records": None,
    "weeklies": [
        {"id": "w%d" % (i + 1), "student_id": sid, "week_no": wn, "date": d, "fields": {}}
        for i, (sid, wn, d) in enumerate(WEEKLIES)
    ],
    "homework": [],
    "pastes": [], "lessons": [], "tasks": [],
    "templates": [], "weekPlans": {}, "tombstones": [], "hwAliases": {}, "handoffs": {},
    "assessments": [], "showRecords": [], "showAudios": [], "followups": [],
    "plans": [], "packs": [], "profileTouchedAt": {}, "aiAudit": [],
    "meta": {"lastBackupAt": None, "backupCount": 0, "statusModel": 2},
}

SEED = """
<script>
/* 预览专用：注入演示数据。只在预览页里存在，不会进正式发布文件。
   种子带版本号 SEED_VER：版本一变就自动重播，旧的空数据 / 旧演示数据都会被换掉。
   网址加 ?reseed=1 可随时强制重置。 */
(function () {
  var VER = '%s';
  try {
    var force = /[?&]reseed=1/.test(location.search);
    if (!force && localStorage.getItem('cici_preview_seed_ver') === VER) return;
    localStorage.removeItem('cici_workbench_v0');
    localStorage.removeItem('cici_workbench_v0_pre_status2');
    localStorage.setItem('cici_workbench_v0', %s);
    localStorage.setItem('cici_preview_seed_ver', VER);
  } catch (e) {}
})();
</script>
""" % (SEED_VER, json.dumps(json.dumps(db, ensure_ascii=False), ensure_ascii=False))

html = io.open(SRC, encoding='utf-8').read()

# 0) 预览标记要在任何脚本之前置好，否则路由一启动就跳登录
head_js = ("<head>\n<script>window.__PREVIEW__ = true; window.__ERR__ = [];"
           "if (!location.hash || location.hash === '#/' || location.hash === '#') {"
           "  try { history.replaceState(null, '', '%s'); } catch (e) { location.hash = '%s'; }"
           "}"
           "window.onerror = function (m, s, l, c, e) {"
           "  window.__ERR__.push(m + ' @' + l);"
           "  document.title = 'JSERR: ' + m + ' @' + l + ':' + c;"
           "};"
           "window.addEventListener('unhandledrejection', function (e) {"
           "  var r = e.reason || {};"
           "  window.__ERR__.push('REJ ' + (r.message || r));"
           "  document.title = 'REJ: ' + (r.message || r);"
           "});</script>") % (DEFAULT_HASH, DEFAULT_HASH)
html = html.replace("<head>", head_js, 1)

anchor = "</script>\n<script>\n/* 本地数据通道（替代 WorkBuddy 云 SDK）"
assert anchor in html, "没找到数据层脚本锚点"
html = html.replace(anchor, "</script>\n" + SEED + "<script>\n/* 本地数据通道（替代 WorkBuddy 云 SDK）", 1)

# 1) 关掉登录门禁（route 和 boot 两处，boot 那处是 file:// 双击打开时的入口）
old_gate = "if (!S.cloudSignedIn) { renderSubnav(''); renderLogin(); return; }"
assert old_gate in html
html = html.replace(old_gate, "if (!S.cloudSignedIn && !window.__PREVIEW__) { renderSubnav(''); renderLogin(); return; }", 1)

old_boot = """    if (!S.cloudSignedIn) {
      /* 本地视觉预览后门"""
assert old_boot in html
html = html.replace(old_boot, """    if (!S.cloudSignedIn && !window.__PREVIEW__) {
      /* 本地视觉预览后门""", 1)

# 1b) 预览里直接把登录态置为真：不管走 boot 还是 enterApp，都不再问登录
html = html.replace("S.cloudSignedIn = !!st.signedIn;", "S.cloudSignedIn = true;")
html = html.replace("S.cloudSignedIn = !!st0.signedIn;", "S.cloudSignedIn = true;")

# 2) 关掉云端推送：预览只写本机 localStorage，绝不碰真实云端数据
old_push = "  function schedulePush() {\n    if (!cloud) return;"
assert old_push in html
html = html.replace(old_push, "  function schedulePush() {\n    if (window.__PREVIEW__) return;\n    if (!cloud) return;", 1)

# 3) ?panel=1 自动展开第一个「改状态」面板，方便截图自查
boot = """
<script>
window.addEventListener('load', function () {
  if (/[?&]panel=1/.test(location.search)) {
    setTimeout(function () {
      var b = document.querySelector('[data-act="toggle"]');
      if (b) b.click();
    }, 900);
  }
});
</script>
</body>"""
html = html.replace("</body>", boot, 1)

io.open(DST, 'w', encoding='utf-8').write(html)
print("written", DST, len(html))

# 桌面上也放一份，双击就能开（不用找路径、不用起服务）
desk = os.path.join(os.path.expanduser('~'), 'Desktop', '星禾工作台-新版预览.html')
try:
    if os.path.isdir(os.path.dirname(desk)):
        io.open(desk, 'w', encoding='utf-8').write(html)
        print("copied to", desk)
    else:
        print("desktop not found:", desk)
except Exception as e:
    print("copy failed:", e)

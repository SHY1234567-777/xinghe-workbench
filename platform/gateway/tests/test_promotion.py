"""分级升学统计与前端实算结果对照，全部使用虚构数据。"""
import json
import subprocess
from pathlib import Path

import pytest

from app.promotion import outcome, teacher_metric
from app import admin_overview


@pytest.mark.parametrize("choices,kind", [
    ([], "none"), (["已报星二"], "single"), (["已报星三"], "none"),
    (["已报星二", "已报星三"], "joint"), (["连报"], "joint"),
    (["已报星二", "连报"], "joint"), (["已报星三", "连报"], "joint"),
    (["已报星二", "已报星三", "连报"], "joint"),
])
def test_star1_combinations(choices, kind):
    assert outcome({"current_status": 3, "consult3_statuses": choices}, {"level": "star1"})["kind"] == kind


def test_prepaid_and_refunds():
    rows = [{"id": str(i), "class_id": "c", "current_status": 3,
             "consult3_statuses": ["已报星二", "已报星三"] if i < 14 else ["已报星二"],
             "star3_prepaid": i < 8} for i in range(20)]
    payload = {"classes": [{"id": "c", "level": "star2", "effective_count": 20}], "students": rows}
    result = teacher_metric(payload)
    assert (result["den"], result["enrolled"], result["joint"]) == (12, 6, 0)
    rows[0]["current_status"] = rows[8]["current_status"] = 11
    result = teacher_metric(payload)
    assert (result["den"], result["enrolled"], result["prepaid"]) == (12, 5, 8)


def test_frontend_backend_parity_and_rank(monkeypatch):
    script = Path(__file__).resolve().parents[3] / "xinghe-workbench/tools/test-promotion-levels.js"
    data = json.loads(subprocess.check_output(["node", str(script), "--export"], encoding="utf-8"))
    payload = data["payload"]
    result = teacher_metric(payload)
    frontend = {c["id"]: c for c in data["classes"]}
    for cls in result["classes"]:
        for key in ("den", "enrolled", "single", "joint", "prepaid", "rate", "eligible"):
            assert cls[key] == frontend[cls["id"]][key], (cls["name"], key)
    assert result["enrolled"] == sum(c["enrolled"] for c in data["classes"])
    for period, month, js_result in (("month", data["month"], data["monthMetrics"]),
                                     ("total", "", data["totalMetrics"])):
        metric = teacher_metric(payload, period=period, month=month)
        for key in ("den", "enrolled", "single", "joint", "prepaid", "star1_den", "star1_single",
                    "star1_joint", "star2_den", "star2_single", "undated"):
            js_key = {"star1_den": "star1Den", "star1_single": "star1Single", "star1_joint": "star1Joint",
                      "star2_den": "star2Den", "star2_single": "star2Single"}.get(key, key)
            assert metric[key] == js_result[js_key], (period, key, metric[key], js_result[js_key])
    monkeypatch.setattr(admin_overview, "list_owner_subs", lambda: [{"owner_sub": "one"}])
    monkeypatch.setattr(admin_overview.store, "get_workbench", lambda sub: {"payload": json.dumps(payload), "owner_name": "虚构老师"})
    monkeypatch.setattr(admin_overview.store, "get_config", lambda *args: "")
    for level in ("all", "star1", "star2"):
        for period, month in (("total", ""), ("month", data["month"])):
            ranked = admin_overview.rank(level, period, month)
            expected = teacher_metric(payload, level, period, month)
            assert ranked["totals"]["den"] == expected["den"]
            assert ranked["totals"]["enrolled"] == expected["enrolled"]
            assert ranked["totals"]["joint"] == expected["joint"]
            assert {s["name"] for s in ranked["stages"]} == ({"星一", "星二"} if level == "all" else {"星一" if level == "star1" else "星二"})
    assert admin_overview.rank("star2")["totals"]["joint"] == 0


def test_star3_cannot_enter_pk_with_legacy_override(monkeypatch):
    payload = {"settings": {"campus": "测试校区"},
               "classes": [{"id": "c", "level": "star3", "effective_count": 20}], "students": []}
    monkeypatch.setattr(admin_overview, "list_owner_subs", lambda: [{"owner_sub": "third"}])
    monkeypatch.setattr(admin_overview.store, "get_workbench", lambda sub: {"payload": json.dumps(payload)})
    monkeypatch.setattr(admin_overview.store, "get_config", lambda key, *args:
                        json.dumps({"third": {"den": 20, "enrolled": 20}}) if key == "rank_overrides" else "")
    ranked = admin_overview.rank()
    assert ranked["teachers"] == []
    assert ranked["totals"]["den"] == ranked["totals"]["enrolled"] == 0
    assert admin_overview.my_rank("third")["rank"] == 0


def test_personal_rank_uses_same_totals_and_ties(monkeypatch):
    def payload(level):
        return {"settings": {"campus": "测试校区"},
                "classes": [{"id": "c", "level": level, "effective_count": 2}],
                "students": [{"id": "s", "class_id": "c", "current_status": 3,
                              "consult3_statuses": ["已报星二", "已报星三"]}]}
    rows = {key: {"payload": json.dumps(payload(level)), "owner_name": key}
            for key, level in (("first", "star1"), ("second", "star2"), ("third", "star3"))}
    overrides = {"first": {"den": 4}, "second": {"den": 4}, "third": {"den": 4, "enrolled": 4}}
    monkeypatch.setattr(admin_overview, "list_owner_subs", lambda: [{"owner_sub": key} for key in rows])
    monkeypatch.setattr(admin_overview.store, "get_workbench", rows.get)
    monkeypatch.setattr(admin_overview.store, "get_config", lambda key, *args:
                        json.dumps(overrides) if key == "rank_overrides" else "")
    ranked = admin_overview.rank()
    assert len(ranked["teachers"]) == 2
    for teacher in ranked["teachers"]:
        mine = admin_overview.my_rank(teacher["sub"])
        assert mine["rank"] == teacher["rank"] == 1
        assert mine["rate_pct"] == teacher["rate_pct"] == "25.0%"
        assert mine["total"] == 2
    for grade, owner in (("star1", "first"), ("star2", "second")):
        selected = admin_overview.rank(grade)
        assert [t["sub"] for t in selected["teachers"]] == [owner]
        assert selected["totals"]["rate_pct"] == "50.0%"


def test_month_rank_excludes_future_enrollment_logs(monkeypatch):
    payload = {"settings": {"campus": "测试校区"},
               "classes": [{"id": "c", "level": "star1", "effective_count": 2, "open_date": "2026-01-01"}],
               "students": [{"id": "early", "class_id": "c", "current_status": 3, "consult3_statuses": ["已报星二"], "promoted_at": "2026-03-10"},
                            {"id": "late", "class_id": "c", "current_status": 3, "consult3_statuses": ["已报星二"], "promoted_at": "2026-04-10"}],
               "status_logs": [
                   {"student_id": "early", "dim": "stage", "from_status": 9, "to_status": 3, "from_consult3": [], "to_consult3": ["已报星二"], "changed_at": "2026-03-10"},
                   {"student_id": "late", "dim": "stage", "from_status": 9, "to_status": 3, "from_consult3": [], "to_consult3": ["已报星二"], "changed_at": "2026-04-10"},
               ]}
    monkeypatch.setattr(admin_overview, "list_owner_subs", lambda: [{"owner_sub": "one"}])
    monkeypatch.setattr(admin_overview.store, "get_workbench", lambda sub: {"payload": json.dumps(payload), "owner_name": "虚构老师"})
    monkeypatch.setattr(admin_overview.store, "get_config", lambda *args: "")
    march = admin_overview.rank("all", "month", "2026-03")
    april = admin_overview.rank("all", "month", "2026-04")
    assert (march["totals"]["den"], march["totals"]["enrolled"]) == (2, 1)
    assert (april["totals"]["den"], april["totals"]["enrolled"]) == (2, 1)

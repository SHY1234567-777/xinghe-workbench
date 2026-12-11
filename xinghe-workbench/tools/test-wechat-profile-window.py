# -*- coding: utf-8 -*-
"""Regression check for profile scans beyond the first 40 private chats."""

import contextlib
import importlib.util
import io
import json
import os
import time


BRIDGE = os.path.join(os.path.dirname(__file__), "..", "bridge", "wechat_bridge.py")
spec = importlib.util.spec_from_file_location("wechat_bridge", BRIDGE)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


class FakeDB:
    def get_sessions(self, limit):
        return [
            {"username": "student-%d" % i, "last_time": time.time(), "last_sender": "Student %d" % i}
            for i in range(45)
        ]


class FakeContext:
    db = FakeDB()

    def names(self):
        return {}


bridge.open_db = lambda: FakeContext()


def fake_pull_messages(ctx, username, since_ms, until_ms, want):
    if username != "student-44":
        return []
    return [{
        "kind": "text",
        "isSend": False,
        "timeMs": int(time.time() * 1000),
        "content": "学生信息表\n" + "\n".join("%d.字段：内容" % i for i in range(1, 7)),
        "conversation": username,
        "conversationName": "Student 44",
    }]


bridge.pull_messages = fake_pull_messages
output = io.StringIO()
with contextlib.redirect_stdout(output):
    bridge.act_direct_inbox({"hours": 168, "chats": 0})
result = json.loads(output.getvalue())
assert result["chats"] == 45, result["chats"]
assert len(result["items"]) == 1, result["items"]
assert result["items"][0]["conversationName"] == "Student 44"
print("ok - profile scan includes a matching form in the 45th private chat")

"""Pure HTTP v1 manifest and archive rules for the FastAPI adapter."""

from __future__ import annotations

import gzip
import io
import json
import posixpath
import re
import tarfile
import unicodedata
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

MAX_MANIFEST_BYTES = 256 << 10
MAX_REQUEST_BYTES = 64 << 10
MAX_SKILL_BYTES = 2 << 20
_UNPACKED_SKILL_BYTES = 1 << 20
SYSTEM_CODE = re.compile(r"[a-z][a-z0-9-]{1,39}")
VERSION = re.compile(r"[0-9A-Za-z][0-9A-Za-z.+-]{0,39}")
TOOL = re.compile(r"[a-z][a-z0-9]*(_[a-z0-9]+)+")
OPERATION = re.compile(r"[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*")
CALL_ID = re.compile(r"[\w:.-]{1,128}", re.ASCII)
SCOPE_EPOCH = re.compile(r"[\x21-\x7e]{1,128}")
_ROUTE = re.compile(r"(/[A-Za-z0-9._~-]+)+")
_SKILL_DIR = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
_SKILL_PART = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}")
_SKILL_EXT = {".md", ".txt", ".json", ".yaml", ".yml"}
BUILTIN_TOOLS = frozenset(
    """
agents_list agents_wait apply_patch ask_user code_execution create_goal get_goal heartbeat_respond image_generate
music_generate personal_instructions progress_card session_status sessions_spawn sessions_list sessions_history
sessions_send tool_call tool_describe tool_search update_goal video_generate view_image web_fetch web_search
x_search memory_search memory_get main_session_restart_recovery
""".split()
)


@dataclass(frozen=True)
class Limits:
    """Limits advertised in the manifest and enforced by the adapter."""

    timeout_ms: int = 30_000
    max_result_bytes: int = 4 << 20

    def __post_init__(self) -> None:
        if type(self.timeout_ms) is not int or not 1_000 <= self.timeout_ms <= 60_000:
            raise ValueError("timeout_ms 必须介于 1,000 和 60,000 毫秒")
        if type(self.max_result_bytes) is not int or not 1024 <= self.max_result_bytes <= 8 << 20:
            raise ValueError("max_result_bytes 必须介于 1 KiB 和 8 MiB")


MAX_PUSH_DESCRIPTION = 200
MAX_WRITE_OPERATIONS = 10
MAX_WRITE_TEXT = 500
MAX_RECEIPT_TEMPLATE = 100
MAX_SUMMARY = 200
_PLACEHOLDER = re.compile(r"\{([a-z][a-z0-9_]{0,63})\}")


def check_receipt(template: str, properties: Any) -> None:
    """A receipt is one line and may only reference this operation's arguments as {name}."""
    if not plain_text(template, MAX_RECEIPT_TEMPLATE) or "\n" in template:
        raise ValueError(f"receipt 要一行，最多 {MAX_RECEIPT_TEMPLATE} 个字")
    for name in _PLACEHOLDER.findall(template):
        if name not in properties:
            raise ValueError(f"receipt 引用了不存在的参数 {name}")
    rest = _PLACEHOLDER.sub("", template)
    if "{" in rest or "}" in rest:
        raise ValueError("receipt 里的花括号只能用来引用参数")


def summary_line(value: Any) -> str:
    """One line of at most 200 characters for the person to read."""
    if not isinstance(value, str):
        return ""
    cleaned = "".join(" " if unicodedata.category(c) == "Cc" or c in "\u2028\u2029" else c for c in value)
    line = " ".join(cleaned.split())
    return line if len(line) <= MAX_SUMMARY else line[: MAX_SUMMARY - 1] + "…"


@dataclass(frozen=True)
class Push:
    """Declares reminders sent through 星使. The reviewer and each person see the description."""

    description: str

    def __post_init__(self) -> None:
        if not plain_text(self.description, MAX_PUSH_DESCRIPTION) or "\n" in self.description:
            raise ValueError(f"推送说明不能为空，一行，最多 {MAX_PUSH_DESCRIPTION} 个字")


@dataclass(frozen=True)
class Skill:
    """An optional tar.gz archive exposed at the path component of url."""

    url: str
    archive: bytes


def plain_text(value: str, limit: int) -> bool:
    return (
        isinstance(value, str)
        and 0 < len(value) <= limit
        and all(c == "\n" or unicodedata.category(c) != "Cc" for c in value)
    )


def json_body(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def route_path(path: str) -> str:
    if not _ROUTE.fullmatch(path) or posixpath.normpath(path) != path:
        raise ValueError(f"路径 {path!r} 必须是固定路由")
    return path


def url_path(url: str, allow_http: bool) -> str:
    if len(url.encode("utf-8")) > 500 or any(c in url for c in " \t\r\n\"'<>\\`#"):
        raise ValueError("URL 格式不对")
    parts = urlsplit(url)
    if (
        not parts.hostname
        or parts.username is not None
        or parts.scheme not in ({"https", "http"} if allow_http else {"https"})
    ):
        raise ValueError("请使用无用户凭据的 HTTPS 地址")
    # Evaluate port so malformed values are rejected before the URL is published.
    _ = parts.port
    return route_path(parts.path)


def _skill_name(body: str) -> str:
    body = body.removeprefix("\ufeff")
    if not body.startswith(("---\n", "---\r\n")):
        return ""
    for line in body.split("\n")[1:]:
        line = line.strip()
        if line == "---":
            break
        if line.startswith("name:"):
            return line[5:].strip().strip("\"'")
    return ""


def _check_skill_path(name: str, system_code: str) -> None:
    parts = name.split("/")
    directory = parts[0]
    if (
        not 2 <= len(parts) <= 4
        or posixpath.normpath(name) != name
        or not _SKILL_DIR.fullmatch(directory)
        or (directory != system_code and not directory.startswith(system_code + "-"))
        or not all(_SKILL_PART.fullmatch(part) for part in parts[1:])
        or posixpath.splitext(name)[1].lower() not in _SKILL_EXT
    ):
        raise ValueError(f"技能包路径不符合约定：{name!r}")


def _skill_files(archive: tarfile.TarFile, system_code: str) -> dict[str, str]:
    files = {}
    size = 0
    for member in archive:
        if member.isdir():
            continue
        name = member.name.removeprefix("./")
        _check_skill_path(name, system_code)
        if member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE) or member.issparse():
            raise ValueError("技能包只能包含普通文件")
        if name in files or len(files) >= 64:
            raise ValueError("技能包文件重复或超过 64 个")
        if member.size < 0 or (size := size + member.size) > _UNPACKED_SKILL_BYTES:
            raise ValueError("技能文件解开后超过 1 MiB")
        reader = archive.extractfile(member)
        if reader is None:
            raise ValueError("技能文件无法读取")
        with reader:
            data = reader.read(member.size + 1)
        if len(data) != member.size or b"\x00" in data:
            raise ValueError("技能文件必须是完整的 UTF-8 文本")
        files[name] = data.decode("utf-8")
    return files


def validate_skill(data: bytes, system_code: str) -> None:
    if len(data) > MAX_SKILL_BYTES:
        raise ValueError("技能包超过 2 MiB")
    max_tar_bytes = _UNPACKED_SKILL_BYTES + (64 << 10)
    try:
        with gzip.GzipFile(fileobj=io.BytesIO(data)) as gz:
            tar_bytes = gz.read(max_tar_bytes + 1)
        if len(tar_bytes) > max_tar_bytes:
            raise ValueError("技能包解开后过大")
        with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode="r:") as archive:
            files = _skill_files(archive, system_code)
    except (OSError, EOFError, tarfile.TarError, UnicodeError) as exc:
        raise ValueError("技能文件必须是 UTF-8 文本，且技能包须为 tar.gz") from exc
    if not files:
        raise ValueError("技能包是空的")
    for directory in {name.split("/", 1)[0] for name in files}:
        body = files.get(f"{directory}/SKILL.md")
        if body is None or _skill_name(body) not in ("", directory):
            raise ValueError(f"{directory} 须有 SKILL.md，且其 name 须和目录同名")

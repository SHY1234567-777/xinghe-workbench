"""照片仓库：把照片文件存到 VPS 本地卷，主数据里只留路径。

为什么有这一层：
  升学待办的照片以前直传旧 WorkBuddy 云存储，托管停服后传不上去，
  照片只能卡在浏览器本地队列里——换台设备就没了。这里把它换成自建存储：
  文件落在 VPS 的 docker volume 上（重启、重建容器都不丢）。

为什么用 base64 JSON 而不是 multipart：
  网关依赖里没有 python-multipart（/api/data 一直是 JSON 传输），
  为上传单独加依赖、改 Dockerfile 没必要。前端压缩后本来就是 blob，
  转 base64 一步到位，和现有 JSON 通道完全一致，上线零新增依赖。

硬规则（和前端 todoCompress 的约定一致）：
  1. 每个老师一个目录，目录名就是 principal.subject，天然隔离，不靠前端传 uid。
  2. 只收图片，限大小，防有人拿它当任意文件仓库。
  3. 读/删时校验路径归属，老师 A 拿不到也删不掉老师 B 的照片。
  4. 文件名只允许白名单字符，杜绝 ../ 目录穿越。
"""

from __future__ import annotations

import base64
import binascii
import logging
import re
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from tianguan.fastapi import Principal

from .config import SETTINGS

log = logging.getLogger("gateway.photo")

ALLOWED_MIME = {"image/jpeg", "image/png", "image/webp"}
ALLOWED_EXT = {"jpg": ".jpg", "jpeg": ".jpg", "png": ".png", "webp": ".webp"}
MAX_BYTES = 8 * 1024 * 1024  # 解码后的图片上限 8MB，前端压完通常 150–250KB

SEG_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
FILE_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}\.(jpg|jpeg|png|webp)$", re.IGNORECASE)


class UploadBody(BaseModel):
    scope: str = Field(default="todo", max_length=40)  # todo / chat / proof…
    mime: str = Field(default="image/jpeg", max_length=40)
    data: str = Field(min_length=1)  # base64（可带 data:image/...;base64, 前缀）


class DeleteBody(BaseModel):
    path: str = Field(min_length=1, max_length=300)


def photo_root() -> Path:
    """照片根目录。环境变量 PHOTO_DIR 可改，默认项目内 data/photos。"""
    root = Path(SETTINGS.photo_dir)
    root.mkdir(parents=True, exist_ok=True)
    return root


def _safe_dir(subject: str, scope: str) -> Path | None:
    """校验并拼出 <根>/<老师>/<分类>，返回 None 表示有非法段。"""
    if not SEG_RE.fullmatch(subject or "") or not SEG_RE.fullmatch(scope or ""):
        return None
    return photo_root() / subject / scope


def _safe_file(subject: str, path: str) -> Path | None:
    """校验归属和文件名，返回绝对路径；不合法返回 None。"""
    parts = (path or "").split("/")
    if len(parts) != 3:
        return None
    owner, scope, name = parts
    if owner != subject:  # 关键：只能读自己的目录
        return None
    d = _safe_dir(owner, scope)
    if d is None or not FILE_RE.fullmatch(name):
        return None
    return d / name


def build_router(require_user) -> APIRouter:
    router = APIRouter(prefix="/api/photo", include_in_schema=False)

    @router.post("/upload")
    async def upload(body: UploadBody, principal: Principal = Depends(require_user)):
        """上传一张照片，返回可存进主数据的相对路径。"""
        d = _safe_dir(principal.subject, body.scope)
        if d is None:
            return JSONResponse({"ok": False, "error": "分类名不合法"}, status_code=400)

        mime = body.mime.lower()
        if mime not in ALLOWED_MIME:
            return JSONResponse({"ok": False, "error": "只收 jpg / png / webp 图片"}, status_code=415)

        raw = body.data
        if "," in raw and raw.strip().lower().startswith("data:"):
            raw = raw.split(",", 1)[1]
        try:
            data = base64.b64decode(raw, validate=True)
        except (binascii.Error, ValueError):
            return JSONResponse({"ok": False, "error": "图片数据不是合法的 base64"}, status_code=400)
        if not data:
            return JSONResponse({"ok": False, "error": "图片是空的"}, status_code=400)
        if len(data) > MAX_BYTES:
            return JSONResponse({"ok": False, "error": "图片太大（上限 8MB）"}, status_code=413)
        if not _looks_like_image(data, mime):
            return JSONResponse({"ok": False, "error": "文件内容不像图片"}, status_code=415)

        ext = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}[mime]
        name = f"{uuid.uuid4().hex}{ext}"
        d.mkdir(parents=True, exist_ok=True)
        (d / name).write_bytes(data)

        path = f"{principal.subject}/{body.scope}/{name}"
        log.info("photo.upload sub=%s scope=%s bytes=%d", principal.subject, body.scope, len(data))
        return {"ok": True, "path": path, "bytes": len(data), "mime": mime}

    @router.get("/{path:path}")
    async def get_photo(path: str, principal: Principal = Depends(require_user)):
        """读取照片。走登录鉴权，<img src> 同源自动带 Cookie，不用前端拼签名链接。"""
        target = _safe_file(principal.subject, path)
        if target is None or not target.is_file():
            return JSONResponse({"ok": False, "error": "照片不存在"}, status_code=404)
        mime = {
            "jpg": "image/jpeg", "jpeg": "image/jpeg",
            "png": "image/png", "webp": "image/webp",
        }[target.suffix.lower().lstrip(".")]
        return FileResponse(target, media_type=mime, headers={"Cache-Control": "private, max-age=86400"})

    @router.delete("/delete")
    async def delete_photo(body: DeleteBody, principal: Principal = Depends(require_user)):
        target = _safe_file(principal.subject, body.path)
        if target is None:
            return JSONResponse({"ok": False, "error": "路径不合法"}, status_code=400)
        try:
            target.unlink(missing_ok=True)
        except OSError:
            return JSONResponse({"ok": False, "error": "删除失败"}, status_code=500)
        log.info("photo.delete sub=%s path=%s", principal.subject, body.path)
        return {"ok": True}

    return router


def _looks_like_image(data: bytes, mime: str) -> bool:
    """文件头魔数校验。JPEG FFD8FF / PNG 89504E47 / WEBP RIFF....WEBP。"""
    if mime == "image/jpeg":
        return data[:3] == b"\xff\xd8\xff"
    if mime == "image/png":
        return data[:8] == b"\x89PNG\r\n\x1a\n"
    if mime == "image/webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    return False

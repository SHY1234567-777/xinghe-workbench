"""统一主体对象：SDK 校验通过后交给业务系统的"来人信息"。"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class Principal:
    issuer: str
    """签发方。和 subject 一起构成稳定的主体标识，业务系统用这两个字段关联本地用户。"""

    subject: str
    """主体 ID（sub）。对人来说是本系统专属的用户编号：同一个人在每个系统里都不一样，在本系统里永远不变。"""

    principal_type: str
    """USER（人）或 SERVICE（服务账号）。"""

    person_type: str | None
    """FULL_TIME / PART_TIME / EXTERNAL（外部人员，如学员）。只用于展示，不要拿它做权限判断。"""

    name: str | None
    client_id: str | None
    """发起方系统（azp）。服务调用时是调用方的系统代码。"""

    expires_at: int
    """当前凭证的过期时间（Unix 秒）。"""

    access_since: str | None = None
    """本系统当前这段连续准入的起始时间（ISO 8601）。取不到时为 None，此时应按最小权限处理。"""

    stale: bool = False
    """True 表示天关暂时连不上，当前按宽限规则沿用旧凭证放行。高风险操作可以据此拒绝。"""

    actor: str | None = None
    """代办方的系统代码（令牌里的 act.sub）。不为 None 表示这是别的系统（如助手平台）代此人发来的请求，
    此人本人并不在场。只有声明了 allow_delegated 的接口才会收到这种主体。"""

    delegated_write: bool = False
    """True 表示这是写入委派令牌（scope 带 delegated:write，设计规范 v4.41 第 12.2 节）：目标系统另行允许了
    代办方代用户修改，代办方也确认过此人同意这次修改。写接口只接受这种代办令牌，只读令牌来调写接口要拒绝。
    本人的令牌上恒为 False。"""

    @property
    def is_delegated(self) -> bool:
        return self.actor is not None

    @property
    def is_user(self) -> bool:
        return self.principal_type == "USER"

    @property
    def is_service(self) -> bool:
        return self.principal_type == "SERVICE"

    def to_dict(self) -> dict[str, Any]:
        return {
            "issuer": self.issuer,
            "subject": self.subject,
            "principal_type": self.principal_type,
            "person_type": self.person_type,
            "name": self.name,
            "client_id": self.client_id,
            "expires_at": self.expires_at,
            "access_since": self.access_since,
            "actor": self.actor,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any], *, stale: bool = False) -> Principal:
        return cls(
            issuer=data["issuer"],
            subject=data["subject"],
            principal_type=data["principal_type"],
            person_type=data.get("person_type"),
            name=data.get("name"),
            client_id=data.get("client_id"),
            expires_at=int(data["expires_at"]),
            access_since=data.get("access_since"),
            stale=stale,
            actor=data.get("actor"),
        )

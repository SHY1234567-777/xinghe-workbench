"""过所：天关的接入 SDK。

业务系统用它做四件事：
1. 把没登录的人送去天关登录，登录后建立服务端会话；
2. 校验每个请求的凭证（Token）是否有效；
3. 校验来人是否有进入本系统的准入；
4. 按天关管理员开放的数据权限，查人员信息、办理账号和准入（CoreClient）；
5. 登录后按天关的资料新建或更新本系统自己用户表里的人（本系统实现 UserDirectory，必须接）。

系统内部"能做什么"由业务系统自己判断，SDK 不管。
"""

from .config import Settings
from .errors import (
    CoreRejected,
    DelegationNotAllowed,
    DelegationRefused,
    SystemAccessDenied,
    TianguanError,
    TianguanUnavailable,
    Unauthenticated,
    WechatIdentity,
    WechatLoginRefused,
)
from .flow import TokenLogin, UnregisteredWechat
from .principal import Principal
from .tokens import DELEGATED_WRITE_SCOPE
from .users import SyncReport, TianguanPhone, TianguanProfile, UserDirectory

__all__ = [
    "DELEGATED_WRITE_SCOPE",
    "CoreRejected",
    "DelegationNotAllowed",
    "DelegationRefused",
    "Principal",
    "Settings",
    "SyncReport",
    "SystemAccessDenied",
    "TianguanError",
    "TianguanPhone",
    "TianguanProfile",
    "TianguanUnavailable",
    "Unauthenticated",
    "TokenLogin",
    "UnregisteredWechat",
    "UserDirectory",
    "WechatIdentity",
    "WechatLoginRefused",
]
__version__ = "0.20.0"

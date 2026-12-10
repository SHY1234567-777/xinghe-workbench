"""SDK 的错误类型。每种错误对应一个固定的 HTTP 状态码和错误码。"""

from __future__ import annotations

from dataclasses import dataclass


class TianguanError(Exception):
    status_code = 500
    code = "TIANGUAN_ERROR"
    default_message = "统一认证 SDK 内部错误"

    def __init__(self, message: str | None = None):
        super().__init__(message or self.default_message)
        self.message = message or self.default_message


class Unauthenticated(TianguanError):
    """没登录，或者凭证无效、已过期。"""

    status_code = 401
    code = "UNAUTHENTICATED"
    default_message = "还没有登录，或登录已失效。请重新登录。"


class SystemAccessDenied(TianguanError):
    """已登录，但没有进入本系统的准入。"""

    status_code = 403
    code = "SYSTEM_ACCESS_DENIED"
    default_message = "你没有进入本系统的权限。请联系本系统的负责人开通。"


class DelegationNotAllowed(TianguanError):
    """凭证是别的系统代用户拿的（带 act），而这个接口没有声明接受代办。"""

    status_code = 403
    code = "DELEGATION_NOT_ALLOWED"
    default_message = "这个接口不接受代用户访问。"


class CsrfRejected(TianguanError):
    """写操作没有通过跨站请求校验。"""

    status_code = 403
    code = "CSRF_REJECTED"
    default_message = "请求来源校验没有通过。请刷新页面后重试。"


class TianguanUnavailable(TianguanError):
    """天关（Keycloak）连不上，且已超过宽限期，或者无法校验凭证。"""

    status_code = 503
    code = "TIANGUAN_UNAVAILABLE"
    default_message = "统一登录服务暂时不可用，请稍后再试。"


class LoginFailed(TianguanError):
    """登录回调校验失败（state 不匹配、授权码无效等）。"""

    status_code = 400
    code = "LOGIN_FAILED"
    default_message = "登录没有完成，请重新登录。"


@dataclass(frozen=True)
class WechatIdentity:
    """天关向微信核验过的身份。只在天关管理员为本系统打开"交还微信身份"时才有：
    被拒时（UnregisteredWechat）可能带手机号，登录成功时（TokenLogin.identity）只有 openid、unionid。"""

    openid: str
    unionid: str = ""
    phone: str = ""
    """微信核验过的手机号；这次没有验手机号（WECHAT_PHONE_REQUIRED）时为空。"""


class WechatLoginRefused(LoginFailed):
    """微信小程序登录没有通过。code 是天关给的原因码，小程序据此决定下一步：

    - WECHAT_PHONE_REQUIRED：这个微信第一次登录，请用户点「手机号快捷登录」，带上手机号凭证再登录一次；
    - PHONE_NOT_REGISTERED：微信核验的手机号没有天关账号（天关不自动建号）；
    - ACCOUNT_DISABLED：天关账号已停用或已离开；
    - PHONE_AMBIGUOUS：这个手机号对上了不止一个天关账号，请用户联系管理员核对；
    - WECHAT_BINDING_LIMIT_REACHED：这个人在本小程序绑的微信已满 3 个，请到天关「个人设置」解除一个；
    - WECHAT_CODE_INVALID、WECHAT_PHONE_CODE_INVALID：凭证无效或已用过，重新 wx.login / 重新授权；
    - WECHAT_NOT_CONFIGURED：本系统还没在天关管理台填小程序的 AppID 和 AppSecret。

    identity 是天关核验过的微信身份（见 WechatIdentity），只给后端用，SDK 自带的 /auth/wechat 不会交给小程序。
    """

    def __init__(self, code: str, message: str | None = None, identity: WechatIdentity | None = None):
        super().__init__(message)
        self.code = code or "LOGIN_FAILED"
        self.identity = identity


class DelegationRefused(TianguanError):
    """天关拒绝签发委派令牌（代某人访问别的系统，设计规范第 12.2 节）。code 是天关给的原因码，原样交给调用方：

    - DELEGATION_NO_TARGET_ACCESS：此人没有目标系统的准入。是此人的状态，不要重试；
    - DELEGATION_NO_INITIATOR_ACCESS：此人没有本系统的准入；
    - ACCOUNT_DISABLED：此人已离开或被停用；
    - DELEGATION_SUBJECT_UNKNOWN：subject 不是本系统的用户编号；
    - DELEGATION_NOT_INITIATOR、DELEGATION_TARGET_UNKNOWN、DELEGATION_NOT_APPROVED：天关的委派配置
      （本系统没被设为发起方、目标系统不存在、目标系统没有允许本系统），请找天关管理员或目标系统的负责人。
    """

    status_code = 403
    code = "DELEGATION_REFUSED"
    default_message = "统一认证拒绝了代用户访问。"

    def __init__(self, code: str, message: str | None = None):
        super().__init__(message)
        self.code = code or self.code


class CoreRejected(TianguanError):
    """门籍拒绝了本系统的请求：没有这项数据权限、没有这个人、填写的内容不对、触碰了天关的规则等。

    code 是门籍给的错误码（如 SCOPE_NOT_GRANTED、PERSON_NOT_FOUND、NOT_ALLOWED），message 是给人看的原因。
    """

    status_code = 400
    code = "CORE_REJECTED"
    default_message = "统一认证拒绝了这个请求。"

    def __init__(self, status_code: int, code: str, message: str | None = None):
        super().__init__(message)
        self.status_code = status_code
        self.code = code or self.code

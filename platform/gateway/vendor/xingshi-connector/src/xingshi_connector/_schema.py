"""The schema subset accepted by the 星使 HTTP v1 tool proxy."""

from __future__ import annotations

import math
import re
from collections.abc import Callable
from dataclasses import dataclass
from sys import float_info
from typing import Any

import re2

_ROOT_KEYS = {"type", "description", "properties", "required", "additionalProperties"}
_BASE_KEYS = {"type", "description", "enum"}
_TYPE_KEYS = {
    "string": {"minLength", "maxLength", "pattern", "format"},
    "integer": {"minimum", "maximum"},
    "number": {"minimum", "maximum"},
    "boolean": set(),
    "array": {"items", "minItems", "maxItems"},
}
_PROPERTY_NAME = re.compile(r"[a-z][a-z0-9_]{0,63}")
_SURROGATE = re.compile(r"[\ud800-\udfff]")
_FORBIDDEN_ARGS = frozenset(
    """
user user_id userid uid username subject sub person person_id actor identity on_behalf_of
token access_token id_token authorization auth credential credentials password secret api_key apikey cookie
server host endpoint base_url url operation
""".split()
)


def _finite(value: Any) -> bool:
    return type(value) in (int, float) and abs(value) <= float_info.max


def _valid_type(kind: str, value: Any) -> bool:
    if kind == "integer":
        return _finite(value) and abs(value) <= 2**53 and value == math.trunc(value)
    if kind == "number":
        return _finite(value)
    return type(value) is {"string": str, "boolean": bool, "array": list}[kind]


def _equal_value(first: Any, second: Any) -> bool:
    if _finite(first) and _finite(second):
        return float(first) == float(second)
    return type(first) is type(second) and first == second


@dataclass(frozen=True)
class _Property:
    wire: dict[str, Any]
    pattern_search: Callable[[str], Any] | None
    items: _Property | None

    def accepts(self, value: Any) -> bool:
        rule = self.wire
        kind = rule["type"]
        if not _valid_type(kind, value):
            return False
        if kind == "string":
            if _SURROGATE.search(value):
                return False
            if not rule.get("minLength", 0) <= len(value) <= rule.get("maxLength", math.inf):
                return False
            if self.pattern_search is not None and self.pattern_search(value) is None:
                return False
        if kind in ("integer", "number") and not rule.get("minimum", -math.inf) <= value <= rule.get(
            "maximum", math.inf
        ):
            return False
        if self.items is not None:
            if not rule.get("minItems", 0) <= len(value) <= rule["maxItems"]:
                return False
            if not all(self.items.accepts(item) for item in value):
                return False
        return not rule.get("enum") or any(_equal_value(value, choice) for choice in rule["enum"])


@dataclass(frozen=True)
class Schema:
    wire: dict[str, Any]
    properties: dict[str, _Property]
    required: frozenset[str]

    def accepts(self, args: dict[str, Any]) -> bool:
        return self.required <= args.keys() <= self.properties.keys() and all(
            self.properties[key].accepts(value) for key, value in args.items()
        )


def _description(schema: dict[str, Any]) -> str:
    value = schema.get("description", "")
    if not isinstance(value, str) or len(value) > 2000:
        raise ValueError("参数描述格式不对或超过 2000 字")
    return value


def _property(schema: Any, *, allow_array: bool = True) -> _Property:
    if not isinstance(schema, dict):
        raise ValueError("参数 schema 必须是对象")
    kind = schema.get("type")
    if not isinstance(kind, str) or kind not in _TYPE_KEYS or (kind == "array" and not allow_array):
        raise ValueError("参数只能是字符串、数字、布尔值或标量数组")
    if schema.keys() - (_BASE_KEYS | _TYPE_KEYS[kind]):
        raise ValueError("参数 schema 含有不支持的属性")
    wire = dict(schema)
    if not _description(wire):
        wire.pop("description", None)
    enum = wire.get("enum", [])
    if not isinstance(enum, list) or len(enum) > 100 or not all(_valid_type(kind, value) for value in enum):
        raise ValueError("enum 的条数或取值类型不正确")
    if kind == "array" and enum:
        raise ValueError("数组通过 items 定义元素取值")
    if not enum:
        wire.pop("enum", None)
    for key in ("minLength", "maxLength", "minItems", "maxItems"):
        if key in wire and (type(wire[key]) is not int or not -(2**63) <= wire[key] < 2**63):
            raise ValueError(f"{key} 必须是整数")
    for key in ("minimum", "maximum"):
        if key in wire and not _finite(wire[key]):
            raise ValueError(f"{key} 必须是有限数字")
    pattern_search = None
    items = None
    if kind == "string":
        largest = wire.get("maxLength")
        if (largest is None and not enum) or (largest is not None and not 1 <= largest <= 65536):
            raise ValueError("字符串必须有 enum 或 1–65536 的 maxLength")
        for key in ("pattern", "format"):
            if key in wire and not isinstance(wire[key], str):
                raise ValueError(f"{key} 必须是字符串")
            if not wire.get(key):
                wire.pop(key, None)
        if pattern := wire.get("pattern"):
            if len(pattern.encode("utf-8")) > 512 or re.search(r"(?<!\\)(?:\\\\)*\\C", pattern):
                raise ValueError("pattern 超出 Go RE2 支持范围")
            options = re2.Options()
            options.log_errors = False
            try:
                pattern_search = re2.compile(pattern, options).search
            except re2.error as exc:
                raise ValueError("pattern 不是有效的 RE2 正则表达式") from exc
    if kind == "array":
        if not 1 <= wire.get("maxItems", 0) <= 200:
            raise ValueError("数组必须有 1–200 的 maxItems")
        items = _property(wire.get("items"), allow_array=False)
        wire["items"] = items.wire
    return _Property(wire, pattern_search, items)


def compile_schema(schema: Any) -> Schema:
    if (
        not isinstance(schema, dict)
        or schema.keys() - _ROOT_KEYS
        or schema.get("type") != "object"
        or schema.get("additionalProperties") is not False
    ):
        raise ValueError("根 schema 必须是 additionalProperties: false 的对象")
    props = schema.get("properties", {})
    if not isinstance(props, dict) or len(props) > 40:
        raise ValueError("properties 必须是至多有 40 个字段的对象")
    compiled = {}
    for key, value in props.items():
        if not isinstance(key, str) or not _PROPERTY_NAME.fullmatch(key) or key in _FORBIDDEN_ARGS:
            raise ValueError(f"不支持的参数名 {key!r}")
        compiled[key] = _property(value)
    required = schema.get("required", [])
    if (
        not isinstance(required, list)
        or not all(isinstance(key, str) and key in props for key in required)
        or len(set(required)) != len(required)
    ):
        raise ValueError("required 必须列出已定义且不重复的参数名")
    wire = {"type": "object", "additionalProperties": False}
    if compiled:
        wire["properties"] = {key: value.wire for key, value in compiled.items()}
    if required:
        wire["required"] = required
    if description := _description(schema):
        wire["description"] = description
    return Schema(wire, compiled, frozenset(required))

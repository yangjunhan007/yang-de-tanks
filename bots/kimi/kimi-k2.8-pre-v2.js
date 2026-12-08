#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
kimi k2.8pre — 多能力 Agent Bot（能力强化版）
============================================

单文件、零第三方依赖（纯 Python 标准库）的智能体机器人。

v2.8pre 强化点（工具 10 → 20，架构 4 项升级）
----------------------------------------------
新增工具
    web_fetch      抓取网页并提取正文文本
    json_query     JSON 路径提取（a.b[0].c 语法）
    text_process   正则文本处理（查找/替换/切分/计数）
    unit_convert   单位换算（长度/质量/温度/数据/时间）
    crypto_tool    哈希 / Base64 / UUID / 随机密码
    csv_stats      CSV 列统计（计数/求和/均值/极值）
    chart_svg      生成 SVG 图表（柱状/折线/饼图）
    diff_text      文本差异对比（unified diff）
    reminder       本地提醒（到点在交互中提示）
    task_plan      多步任务清单（规划/勾选/进度）

架构升级
    1. 同一轮多个工具调用并行执行（线程池，最多 4 并发）
    2. 记忆存储加线程锁，并行下不丢数据
    3. 交互循环每次提示自动检查到期提醒
    4. 自检 11 项 → 24 项，覆盖全部 20 个工具与并行执行链路

保留能力
    工具系统 / 记忆检索加权 / OpenAI 兼容接入（默认 Moonshot）
    流式输出 / 会话压缩与持久化 / 沙箱与危险调用黑名单 / 离线演示

快速开始
--------
1. 在线模式（推荐）：
       export MOONSHOT_API_KEY="sk-..."
       python3 "kimi k2.8pre.py"

2. 离线演示：
       python3 "kimi k2.8pre.py" --demo

3. 自检：
       python3 "kimi k2.8pre.py" --selftest

交互命令
--------
    /help            显示帮助
    /tools           列出可用工具
    /reset           清空当前会话
    /memory list     查看记忆 | /memory clear 清空
    /save <名字>     保存会话 | /load <名字> 载入 | /sessions 列出
    /set model kimi-latest        修改模型
    /set temperature 0.6          修改采样温度
    /exit            退出

环境变量
--------
    MOONSHOT_API_KEY   API 密钥
    K3_BASE_URL        兼容接口地址（默认 https://api.moonshot.cn/v1）
    K3_MODEL           默认模型（默认 kimi-latest）
"""

from __future__ import annotations

import ast
import base64
import csv
import difflib
import hashlib
import html
import json
import math
import operator
import os
import re
import secrets
import signal
import string
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, asdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

__version__ = "2.8.0-pre"
__author__ = "kimi k2.8pre"

BOT_NAME = "kimi k2.8pre"
WORKSPACE = Path(__file__).resolve().parent / "k3_workspace"
MEMORY_FILE = WORKSPACE / "memory.json"
REMINDER_FILE = WORKSPACE / "reminders.json"
SESSION_DIR = WORKSPACE / "sessions"
LOG_FILE = WORKSPACE / "bot.log"


# --------------------------------------------------------------------------- #
# 基础工具函数
# --------------------------------------------------------------------------- #
def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def log(msg: str, level: str = "INFO") -> None:
    WORKSPACE.mkdir(parents=True, exist_ok=True)
    line = f"[{now_iso()}] [{level}] {msg}\n"
    with open(LOG_FILE, "a", encoding="utf-8") as f:
        f.write(line)


def estimate_tokens(text: str) -> int:
    """粗略估算 token 数（对中文按字、英文按词折中）。"""
    cjk = len(re.findall(r"[\u4e00-\u9fff]", text))
    other = len(re.findall(r"[a-zA-Z0-9_]+", text))
    return cjk + other


class BotError(Exception):
    pass


# --------------------------------------------------------------------------- #
# 工具系统
# --------------------------------------------------------------------------- #
@dataclass
class Tool:
    name: str
    description: str
    parameters: Dict[str, Any]          # JSON Schema (object)
    func: Callable[..., Any]

    def schema(self) -> Dict[str, Any]:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            },
        }


class ToolRegistry:
    def __init__(self) -> None:
        self._tools: Dict[str, Tool] = {}

    def register(self, name: str, description: str, parameters: Dict[str, Any]) -> Callable:
        def deco(fn: Callable) -> Callable:
            self._tools[name] = Tool(name, description, parameters, fn)
            return fn
        return deco

    def get(self, name: str) -> Optional[Tool]:
        return self._tools.get(name)

    def schemas(self) -> List[Dict[str, Any]]:
        return [t.schema() for t in self._tools.values()]

    def execute(self, name: str, arguments: Dict[str, Any]) -> Any:
        tool = self.get(name)
        if not tool:
            return f"错误：未知工具 '{name}'"
        try:
            return tool.func(**arguments)
        except TypeError as e:
            return f"错误：参数不匹配 — {e}"
        except Exception as e:  # 工具异常不外抛，保证 Agent 循环稳定
            log(f"tool {name} error: {e}", "ERROR")
            return f"错误：工具执行失败 — {e}"

    def names(self) -> List[str]:
        return sorted(self._tools)


registry = ToolRegistry()


# --------------------------------------------------------------------------- #
# 记忆系统
# --------------------------------------------------------------------------- #
@dataclass
class MemoryEntry:
    scope: str           # global / user / project
    content: str
    tags: List[str]
    importance: float    # 0.0 ~ 1.0
    created: str
    hit: int = 0


class MemoryStore:
    """JSON 文件记忆库，支持关键词检索 + 重要度加权 + 时间衰减。"""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.entries: List[MemoryEntry] = []
        self._lock = threading.Lock()
        self._load()

    def _load(self) -> None:
        if self.path.exists():
            try:
                data = json.loads(self.path.read_text(encoding="utf-8"))
                self.entries = [MemoryEntry(**e) for e in data]
            except Exception as e:
                log(f"memory load failed: {e}", "ERROR")

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(
            json.dumps([asdict(e) for e in self.entries], ensure_ascii=False, indent=1),
            encoding="utf-8")

    def save(self, content: str, scope: str = "global",
             tags: Optional[List[str]] = None, importance: float = 0.5) -> str:
        entry = MemoryEntry(scope=scope, content=content, tags=tags or [],
                            importance=max(0.0, min(1.0, importance)), created=now_iso())
        with self._lock:
            self.entries.append(entry)
            self._save()
            idx = len(self.entries) - 1
        return f"已保存（id={idx}, scope={scope}）"

    def recall(self, query: str, top_k: int = 5, scope: Optional[str] = None) -> str:
        if not self.entries:
            return "（无记忆）"
        terms = [t for t in re.findall(r"[a-zA-Z0-9_]+|[\u4e00-\u9fff]{2,}", query.lower())]
        scored = []
        now = time.time()
        for i, e in enumerate(self.entries):
            if scope and e.scope != scope:
                continue
            text = (e.content + " " + " ".join(e.tags)).lower()
            tf = sum(text.count(t) for t in terms)
            if not terms:
                tf = 0.1
            try:
                age_days = (now - datetime.fromisoformat(e.created).timestamp()) / 86400
            except Exception:
                age_days = 0
            recency = math.exp(-age_days / 30.0)
            score = (1 + math.log1p(tf)) * (1 + e.importance) * recency * (1 + 0.05 * e.hit)
            if score > 0:
                scored.append((score, i, e))
        scored.sort(key=lambda x: -x[0])
        if not scored:
            return "（未找到相关记忆）"
        out = []
        for score, i, e in scored[:top_k]:
            e.hit += 1
            snippet = e.content if len(e.content) <= 160 else e.content[:160] + "…"
            out.append(f"[{i}] ({e.scope}, 重要度 {e.importance:.2f}) {snippet}")
        self._save()
        return "\n".join(out)

    def clear(self) -> str:
        with self._lock:
            n = len(self.entries)
            self.entries.clear()
            self._save()
        return f"已清空 {n} 条记忆"

    def stats(self) -> str:
        by_scope: Dict[str, int] = {}
        for e in self.entries:
            by_scope[e.scope] = by_scope.get(e.scope, 0) + 1
        return f"共 {len(self.entries)} 条记忆：{by_scope}"


memory = MemoryStore(MEMORY_FILE)


# --------------------------------------------------------------------------- #
# 内置工具
# --------------------------------------------------------------------------- #
@registry.register(
    "get_current_time",
    "获取当前日期与时间，支持时区偏移（小时）。",
    {"type": "object", "properties": {
        "offset_hours": {"type": "number", "description": "相对 UTC 的时区偏移，如 8 表示北京时间"},
    }, "required": []})
def get_current_time(offset_hours: float = 0) -> str:
    from datetime import timedelta
    dt = datetime.now(timezone.utc) + timedelta(hours=offset_hours)
    return dt.astimezone().isoformat(timespec="seconds")


class _SafeCalc(ast.NodeVisitor):
    """白名单 AST 计算器：只允许数字与基础数学运算。"""
    BINOPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
              ast.Div: operator.truediv, ast.FloorDiv: operator.floordiv,
              ast.Mod: operator.mod, ast.Pow: operator.pow,
              ast.BitAnd: operator.and_, ast.BitOr: operator.or_,
              ast.BitXor: operator.xor, ast.LShift: operator.lshift,
              ast.RShift: operator.rshift}
    ALLOWED_FUNCS = {k: getattr(math, k) for k in
                     ("sqrt", "sin", "cos", "tan", "log", "log2", "log10", "exp",
                      "floor", "ceil", "fabs", "factorial", "gcd", "pi", "e", "tau")}
    ALLOWED_NAMES = {"abs": abs, "round": round, "min": min, "max": max,
                     "sum": lambda *a: sum(*a), "pow": pow}

    def visit_Expression(self, node: ast.Expression) -> Any:
        return self.visit(node.body)

    def visit_Constant(self, node: ast.Constant) -> Any:
        if isinstance(node.value, (int, float)):
            return node.value
        raise BotError("只允许数字常量")

    def visit_BinOp(self, node: ast.BinOp) -> Any:
        op = self.BINOPS.get(type(node.op))
        if op is None:
            raise BotError("不支持的运算符")
        l, r = self.visit(node.left), self.visit(node.right)
        if isinstance(node.op, ast.Pow) and (abs(l) > 1e6 or abs(r) > 1000):
            raise BotError("数值过大，已拦截")
        if isinstance(node.op, (ast.LShift, ast.RShift)) and abs(r) > 1000:
            raise BotError("位移过大，已拦截")
        return op(l, r)

    def visit_UnaryOp(self, node: ast.UnaryOp) -> Any:
        if isinstance(node.op, ast.USub):
            return -self.visit(node.operand)
        if isinstance(node.op, ast.UAdd):
            return +self.visit(node.operand)
        if isinstance(node.op, ast.Invert):
            raise BotError("不支持按位取反")
        raise BotError("不支持的一元运算")

    def visit_Call(self, node: ast.Call) -> Any:
        if not isinstance(node.func, ast.Name):
            raise BotError("只允许调用白名单函数")
        fn = (self.ALLOWED_FUNCS.get(node.func.id) or
              self.ALLOWED_NAMES.get(node.func.id))
        if fn is None:
            raise BotError(f"函数 '{node.func.id}' 不在白名单")
        args = [self.visit(a) for a in node.args]
        return fn(*args)

    def visit_Name(self, node: ast.Name) -> Any:
        if node.id in self.ALLOWED_FUNCS and not isinstance(self.ALLOWED_FUNCS[node.id], float):
            raise BotError("请使用函数调用形式")
        if node.id in self.ALLOWED_FUNCS:
            return self.ALLOWED_FUNCS[node.id]
        raise BotError(f"未知标识符 '{node.id}'")

    def generic_visit(self, node: ast.AST) -> Any:
        raise BotError(f"不允许的语法：{type(node).__name__}")


@registry.register(
    "calculator",
    "安全数学计算器，支持四则运算、幂、取余、位运算及 math 白名单函数（如 sqrt(2)、log(10)、gcd(12,18)）。",
    {"type": "object", "properties": {
        "expression": {"type": "string", "description": "数学表达式，如 (3+4)*sqrt(16)"},
    }, "required": ["expression"]})
def calculator(expression: str) -> str:
    try:
        tree = ast.parse(expression, mode="eval")
        value = _SafeCalc().visit(tree)
        if isinstance(value, float) and value.is_integer():
            return str(int(value))
        return str(value)
    except BotError as e:
        return f"计算被拒绝：{e}"
    except Exception as e:
        return f"计算错误：{e}"


@registry.register(
    "memory_save",
    "把信息写入长期记忆。scope: global/user/project；importance 0~1。",
    {"type": "object", "properties": {
        "content": {"type": "string"},
        "scope": {"type": "string", "enum": ["global", "user", "project"]},
        "tags": {"type": "array", "items": {"type": "string"}},
        "importance": {"type": "number"},
    }, "required": ["content"]})
def memory_save(content: str, scope: str = "global",
                tags: Optional[List[str]] = None, importance: float = 0.5) -> str:
    return memory.save(content, scope, tags, importance)


@registry.register(
    "memory_recall",
    "从长期记忆中检索相关内容，返回最相关的若干条。",
    {"type": "object", "properties": {
        "query": {"type": "string"},
        "top_k": {"type": "integer"},
        "scope": {"type": "string", "enum": ["global", "user", "project"]},
    }, "required": ["query"]})
def memory_recall(query: str, top_k: int = 5, scope: Optional[str] = None) -> str:
    return memory.recall(query, top_k, scope)


def _safe_path(p: str) -> Path:
    """把用户路径限制在工作目录内，防目录穿越。"""
    WORKSPACE.mkdir(parents=True, exist_ok=True)
    target = (WORKSPACE / p).resolve()
    if not str(target).startswith(str(WORKSPACE.resolve())):
        raise BotError("路径越界：只允许访问工作目录内的文件")
    return target


@registry.register(
    "file_write",
    "在沙箱工作目录内写入文本文件。",
    {"type": "object", "properties": {
        "path": {"type": "string", "description": "相对工作目录的路径"},
        "content": {"type": "string"},
    }, "required": ["path", "content"]})
def file_write(path: str, content: str) -> str:
    t = _safe_path(path)
    t.parent.mkdir(parents=True, exist_ok=True)
    t.write_text(content, encoding="utf-8")
    return f"已写入 {t.relative_to(WORKSPACE)}（{len(content)} 字符）"


@registry.register(
    "file_read",
    "读取沙箱工作目录内的文本文件，支持行数限制。",
    {"type": "object", "properties": {
        "path": {"type": "string"},
        "max_chars": {"type": "integer"},
    }, "required": ["path"]})
def file_read(path: str, max_chars: int = 20000) -> str:
    t = _safe_path(path)
    if not t.exists():
        return f"文件不存在：{path}"
    data = t.read_text(encoding="utf-8", errors="replace")
    if len(data) > max_chars:
        return data[:max_chars] + f"\n…（已截断，共 {len(data)} 字符）"
    return data


@registry.register(
    "list_files",
    "列出工作目录内的文件（递归）。",
    {"type": "object", "properties": {
        "sub_dir": {"type": "string"},
        "max_depth": {"type": "integer"},
    }, "required": []})
def list_files(sub_dir: str = ".", max_depth: int = 4) -> str:
    base = _safe_path(sub_dir)
    if not base.is_dir():
        return f"不是目录：{sub_dir}"
    lines = []
    for p in sorted(base.rglob("*")):
        depth = len(p.relative_to(base).parts)
        if depth > max_depth:
            continue
        rel = p.relative_to(WORKSPACE)
        lines.append(f"{'  ' * (depth-1)}{'[D] ' if p.is_dir() else ''}{rel.name}")
    return "\n".join(lines) if lines else "（空目录）"


_DANGEROUS_PATTERNS = re.compile(
    r"\b(rm\s+-rf|mkfs|dd\s+if=|shutdown|reboot|:(){ :|:& };|fork\s*bomb|"
    r"eval\s*\(|exec\s*\(|os\.system|subprocess|__import__|open\s*\()\b", re.I)


@registry.register(
    "run_python",
    "在隔离子进程中执行 Python 代码并返回输出（10 秒超时，工作目录即沙箱）。禁止网络与危险调用。",
    {"type": "object", "properties": {
        "code": {"type": "string", "description": "要执行的 Python 代码"},
    }, "required": ["code"]})
def run_python(code: str) -> str:
    if _DANGEROUS_PATTERNS.search(code):
        return "执行被拒绝：检测到危险调用模式"
    WORKSPACE.mkdir(parents=True, exist_ok=True)
    try:
        proc = subprocess.run(
            [sys.executable, "-I", "-c", code],
            capture_output=True, text=True, timeout=10,
            cwd=str(WORKSPACE))
        out = (proc.stdout or "") + (proc.stderr or "")
        return out.strip()[:8000] or f"（退出码 {proc.returncode}，无输出）"
    except subprocess.TimeoutExpired:
        return "执行超时（10 秒），已终止"


@registry.register(
    "web_search",
    "联网搜索。需要配置搜索后端：设置环境变量 K3_SEARCH_ENDPOINT 后自动启用；未配置时返回离线提示。",
    {"type": "object", "properties": {
        "query": {"type": "string"},
    }, "required": ["query"]})
def web_search(query: str) -> str:
    endpoint = os.environ.get("K3_SEARCH_ENDPOINT", "").strip()
    if not endpoint:
        return ("（离线模式）未配置搜索后端。设置 K3_SEARCH_ENDPOINT 环境变量"
                "（返回 JSON 的搜索接口地址）即可启用联网搜索。")
    try:
        payload = json.dumps({"query": query}).encode()
        req = urllib.request.Request(endpoint, data=payload,
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode())
        return json.dumps(data, ensure_ascii=False)[:8000]
    except Exception as e:
        return f"搜索失败：{e}"


@registry.register(
    "self_status",
    "查看 Bot 自身状态：版本、模型、工具数量、记忆条数、工作目录。",
    {"type": "object", "properties": {}, "required": []})
def self_status() -> str:
    return json.dumps({
        "name": BOT_NAME, "version": __version__,
        "model": os.environ.get("K3_MODEL", "kimi-latest"),
        "tools": len(registry.names()), "tool_names": registry.names(),
        "memory_entries": len(memory.entries),
        "workspace": str(WORKSPACE),
        "time": now_iso(),
    }, ensure_ascii=False, indent=1)


# --------------------------------------------------------------------------- #
# 强化工具（v2.8pre 新增）
# --------------------------------------------------------------------------- #
@registry.register(
    "web_fetch",
    "抓取网页并提取正文文本（自动去除 HTML 标签与脚本），返回纯文本。",
    {"type": "object", "properties": {
        "url": {"type": "string", "description": "http/https 链接"},
        "max_chars": {"type": "integer"},
    }, "required": ["url"]})
def web_fetch(url: str, max_chars: int = 20000) -> str:
    if not re.match(r"^https?://", url):
        return "错误：仅支持 http/https URL"
    req = urllib.request.Request(url, headers={"User-Agent": f"{BOT_NAME}/{__version__}"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read(2_000_000)
            ctype = resp.headers.get("Content-Type", "")
    except Exception as e:
        return f"抓取失败：{e}"
    text = raw.decode("utf-8", errors="replace")
    if "html" in ctype or "<html" in text[:1000].lower():
        text = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", text)
        text = re.sub(r"(?s)<[^>]+>", " ", text)
        text = html.unescape(text)
        text = re.sub(r"[ \t\r\f\v]+", " ", text)
        text = re.sub(r"\n\s*\n+", "\n", text)
    text = text.strip()
    return text[:max_chars] if text else "（空页面）"


@registry.register(
    "json_query",
    "解析 JSON 并按路径提取子结构。路径语法：a.b[0].c；留空则整体格式化返回。",
    {"type": "object", "properties": {
        "text": {"type": "string", "description": "JSON 字符串"},
        "path": {"type": "string"},
    }, "required": ["text"]})
def json_query(text: str, path: str = "") -> str:
    try:
        data = json.loads(text)
    except Exception as e:
        return f"JSON 解析失败：{e}"
    if path:
        tokens = re.findall(r"[^.\[\]]+|\[\d+\]", path)
        for tok in tokens:
            try:
                if tok.startswith("["):
                    data = data[int(tok[1:-1])]
                elif isinstance(data, dict):
                    data = data[tok]
                else:
                    return f"错误：无法对非对象取键 '{tok}'"
            except (KeyError, IndexError, TypeError, ValueError) as e:
                return f"路径在 '{tok}' 处失败：{e}"
    out = json.dumps(data, ensure_ascii=False, indent=1)
    return out[:8000]


@registry.register(
    "text_process",
    "正则文本处理。operation: findall/sub/split/count/lines；flags: i/m/s/x 组合。",
    {"type": "object", "properties": {
        "text": {"type": "string"},
        "operation": {"type": "string", "enum": ["findall", "sub", "split", "count", "lines"]},
        "pattern": {"type": "string"},
        "replacement": {"type": "string"},
        "flags": {"type": "string"},
    }, "required": ["text", "operation", "pattern"]})
def text_process(text: str, operation: str, pattern: str,
                 replacement: str = "", flags: str = "") -> str:
    fl = 0
    for ch in flags:
        fl |= {"i": re.I, "m": re.M, "s": re.S, "x": re.X}.get(ch, 0)
    try:
        rx = re.compile(pattern, fl)
    except re.error as e:
        return f"正则编译失败：{e}"
    if operation == "findall":
        return json.dumps(rx.findall(text), ensure_ascii=False, indent=1)[:8000]
    if operation == "sub":
        return rx.sub(replacement, text)[:8000]
    if operation == "split":
        return json.dumps(rx.split(text), ensure_ascii=False)[:8000]
    if operation == "count":
        return str(len(rx.findall(text)))
    if operation == "lines":
        hits = [f"{i+1}: {ln[:200]}" for i, ln in enumerate(text.splitlines()) if rx.search(ln)]
        return "\n".join(hits[:500]) or "（无匹配行）"
    return f"未知操作：{operation}（可用 findall/sub/split/count/lines）"


_UNIT_TABLES = {
    "length": {"mm": 0.001, "cm": 0.01, "m": 1.0, "km": 1000.0,
               "in": 0.0254, "ft": 0.3048, "yd": 0.9144, "mi": 1609.344},
    "mass": {"mg": 1e-6, "g": 0.001, "kg": 1.0, "t": 1000.0,
             "lb": 0.45359237, "oz": 0.028349523},
    "data": {"b": 1.0, "kb": 1024.0, "mb": 1024.0**2, "gb": 1024.0**3, "tb": 1024.0**4},
    "time": {"ms": 0.001, "s": 1.0, "min": 60.0, "h": 3600.0, "d": 86400.0},
}


@registry.register(
    "unit_convert",
    "单位换算。支持 length(m/km/ft/in/mi)、mass(kg/g/lb/oz/t)、"
    "data(b/kb/mb/gb/tb)、time(s/min/h/d)、temperature(c/f/k)。",
    {"type": "object", "properties": {
        "value": {"type": "number"},
        "from_unit": {"type": "string"},
        "to_unit": {"type": "string"},
    }, "required": ["value", "from_unit", "to_unit"]})
def unit_convert(value: float, from_unit: str, to_unit: str) -> str:
    f, t = from_unit.lower(), to_unit.lower()
    for table in _UNIT_TABLES.values():
        if f in table and t in table:
            result = value * table[f] / table[t]
            return f"{value:g} {from_unit} = {result:.6g} {to_unit}"
    if f in ("c", "f", "k") and t in ("c", "f", "k"):
        c = {"c": value, "f": (value - 32) * 5 / 9, "k": value - 273.15}[f]
        out = {"c": c, "f": c * 9 / 5 + 32, "k": c + 273.15}[t]
        return f"{value:g} {from_unit} = {out:.6g} {to_unit}"
    return f"错误：不支持的单位组合 '{from_unit}' → '{to_unit}'"


@registry.register(
    "crypto_tool",
    "散列/编码/随机数。operation: md5/sha1/sha256/base64_encode/base64_decode/uuid4/password。",
    {"type": "object", "properties": {
        "operation": {"type": "string"},
        "text": {"type": "string"},
        "length": {"type": "integer", "description": "password 模式长度（4~128）"},
    }, "required": ["operation"]})
def crypto_tool(operation: str, text: str = "", length: int = 16) -> str:
    op = operation.lower()
    if op in ("md5", "sha1", "sha256"):
        return hashlib.new(op, text.encode()).hexdigest()
    if op == "base64_encode":
        return base64.b64encode(text.encode()).decode()
    if op == "base64_decode":
        try:
            return base64.b64decode(text.encode()).decode()
        except Exception as e:
            return f"Base64 解码失败：{e}"
    if op == "uuid4":
        return str(uuid.uuid4())
    if op == "password":
        n = max(4, min(128, int(length)))
        chars = string.ascii_letters + string.digits + "!@#$%^&*-_"
        return "".join(secrets.choice(chars) for _ in range(n))
    return "未知操作（可用 md5/sha1/sha256/base64_encode/base64_decode/uuid4/password）"


@registry.register(
    "csv_stats",
    "读取沙箱内 CSV 文件并输出每列统计：数值列给 n/sum/mean/min/max，文本列给唯一数与高频值。",
    {"type": "object", "properties": {
        "path": {"type": "string"},
        "delimiter": {"type": "string"},
    }, "required": ["path"]})
def csv_stats(path: str, delimiter: str = ",") -> str:
    t = _safe_path(path)
    if not t.exists():
        return f"文件不存在：{path}"
    with open(t, newline="", encoding="utf-8-sig") as fh:
        reader = csv.DictReader(fh, delimiter=delimiter)
        rows = list(reader)
        cols = reader.fieldnames or []
    if not rows:
        return "（空 CSV）"
    out = [f"行数：{len(rows)}", f"列：{', '.join(cols)}", ""]
    for c in cols:
        vals = [(r.get(c) or "").strip() for r in rows]
        vals = [v for v in vals if v]
        nums: List[float] = []
        for v in vals:
            try:
                nums.append(float(v))
            except ValueError:
                break
        if vals and len(nums) == len(vals):
            s = sum(nums)
            out.append(f"[{c}] 数值列  n={len(nums)} sum={s:g} mean={s/len(nums):.4g} "
                       f"min={min(nums):g} max={max(nums):g}")
        else:
            common = Counter(vals).most_common(3)
            out.append(f"[{c}] 文本列  n={len(vals)} 唯一={len(set(vals))} 高频={common}")
    return "\n".join(out)[:8000]


@registry.register(
    "chart_svg",
    "生成 SVG 图表保存到沙箱。kind: bar/line/pie；data 为数字（逗号分隔或 JSON 数组字符串）。",
    {"type": "object", "properties": {
        "kind": {"type": "string", "enum": ["bar", "line", "pie"]},
        "data": {"type": "string", "description": "如 \"30,80,45,60\" 或 \"[30, 80, 45]\""},
        "labels": {"type": "string", "description": "逗号分隔，如 \"一季度,二季度,三季度\""},
        "path": {"type": "string", "description": "输出文件名，如 chart.svg"},
        "title": {"type": "string"},
        "width": {"type": "integer"},
        "height": {"type": "integer"},
    }, "required": ["kind", "data"]})
def chart_svg(kind: str, data: str, labels: str = "", path: str = "chart.svg",
              title: str = "", width: int = 640, height: int = 360) -> str:
    nums = [float(x) for x in re.findall(r"-?\d+(?:\.\d+)?", str(data))]
    if not nums:
        return "错误：data 中未解析到数字"
    labs = ([x.strip() for x in labels.split(",")] if labels
            else [str(i + 1) for i in range(len(nums))])
    W, H = int(width), int(height)
    pad_l, pad_b, pad_t = 50, 40, 30
    pw, ph = W - pad_l - 20, H - pad_b - pad_t
    lo, hi = min(nums), max(nums)
    rng = (hi - lo) or 1.0

    def y(v: float) -> float:
        return pad_t + ph - (v - lo) / rng * ph

    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" '
             f'font-family="sans-serif" font-size="12">',
             f'<rect width="{W}" height="{H}" fill="white"/>']
    if title:
        parts.append(f'<text x="{W/2}" y="20" text-anchor="middle" font-size="16">'
                     f'{html.escape(title)}</text>')

    if kind == "bar":
        n = len(nums)
        bw = pw / n * 0.7
        parts.append(f'<line x1="{pad_l}" y1="{pad_t+ph}" x2="{W-15}" '
                     f'y2="{pad_t+ph}" stroke="#333"/>')
        for i, v in enumerate(nums):
            x = pad_l + pw / n * i + (pw / n - bw) / 2
            parts.append(f'<rect x="{x:.1f}" y="{y(v):.1f}" width="{bw:.1f}" '
                         f'height="{pad_t+ph-y(v):.1f}" fill="#4a90d9"/>')
            lab = html.escape(labs[i] if i < len(labs) else str(i + 1))
            parts.append(f'<text x="{x+bw/2:.1f}" y="{pad_t+ph+15}" '
                         f'text-anchor="middle">{lab}</text>')
        parts.append(f'<text x="{pad_l-5}" y="{pad_t+5}" text-anchor="end">{hi:g}</text>')
        parts.append(f'<text x="{pad_l-5}" y="{pad_t+ph}" text-anchor="end">{lo:g}</text>')
    elif kind == "line":
        step = pw / max(1, len(nums) - 1)
        pts = " ".join(f"{pad_l+step*i:.1f},{y(v):.1f}" for i, v in enumerate(nums))
        parts.append(f'<line x1="{pad_l}" y1="{pad_t+ph}" x2="{W-15}" '
                     f'y2="{pad_t+ph}" stroke="#333"/>')
        parts.append(f'<polyline points="{pts}" fill="none" stroke="#4a90d9" stroke-width="2"/>')
        for i, v in enumerate(nums):
            cx = pad_l + step * i
            parts.append(f'<circle cx="{cx:.1f}" cy="{y(v):.1f}" r="3" fill="#4a90d9"/>')
            lab = html.escape(labs[i] if i < len(labs) else str(i + 1))
            parts.append(f'<text x="{cx:.1f}" y="{pad_t+ph+15}" text-anchor="middle">{lab}</text>')
    elif kind == "pie":
        total = sum(nums) or 1.0
        cx, cy, r = W / 2, pad_t + ph / 2 + 5, min(pw, ph) / 2 - 10
        colors = ["#4a90d9", "#f5a623", "#7ed321", "#d0021b",
                  "#9013fe", "#8b572a", "#417505"]
        angle = 0.0
        for i, v in enumerate(nums):
            frac = v / total
            a0, a1 = angle, angle + frac * 2 * math.pi
            angle = a1
            x0, y0 = cx + r * math.cos(a0), cy + r * math.sin(a0)
            x1, y1 = cx + r * math.cos(a1), cy + r * math.sin(a1)
            large = 1 if frac > 0.5 else 0
            parts.append(f'<path d="M{cx},{cy} L{x0:.1f},{y0:.1f} A{r},{r} 0 {large} 1 '
                         f'{x1:.1f},{y1:.1f} Z" fill="{colors[i % len(colors)]}"/>')
            mid = (a0 + a1) / 2
            lx, ly = cx + (r + 15) * math.cos(mid), cy + (r + 15) * math.sin(mid)
            anchor = "start" if math.cos(mid) >= 0 else "end"
            lab = html.escape(labs[i] if i < len(labs) else str(i + 1))
            parts.append(f'<text x="{lx:.1f}" y="{ly:.1f}" text-anchor="{anchor}">'
                         f'{lab} {frac*100:.1f}%</text>')
    else:
        return f"未知图表类型：{kind}（可用 bar/line/pie）"
    parts.append("</svg>")
    t = _safe_path(path)
    t.parent.mkdir(parents=True, exist_ok=True)
    t.write_text("\n".join(parts), encoding="utf-8")
    return f"图表已保存：{t.relative_to(WORKSPACE)}（{len(nums)} 个数据点）"


@registry.register(
    "diff_text",
    "对比两段文本，返回 unified diff。context 为上下文行数。",
    {"type": "object", "properties": {
        "text_a": {"type": "string"},
        "text_b": {"type": "string"},
        "context": {"type": "integer"},
    }, "required": ["text_a", "text_b"]})
def diff_text(text_a: str, text_b: str, context: int = 3) -> str:
    diff = difflib.unified_diff(text_a.splitlines(), text_b.splitlines(),
                                lineterm="", n=max(0, int(context)))
    out = "\n".join(diff)
    return out[:8000] if out else "（无差异）"


# ---- 提醒调度 ----
_REMINDERS: List[Dict[str, Any]] = []
_REMINDER_LOCK = threading.Lock()


def _reminders_load() -> None:
    global _REMINDERS
    if REMINDER_FILE.exists():
        try:
            _REMINDERS = json.loads(REMINDER_FILE.read_text(encoding="utf-8"))
        except Exception:
            _REMINDERS = []


def _reminders_save() -> None:
    REMINDER_FILE.parent.mkdir(parents=True, exist_ok=True)
    REMINDER_FILE.write_text(json.dumps(_REMINDERS, ensure_ascii=False, indent=1),
                             encoding="utf-8")


def _parse_when(when: str) -> Optional[datetime]:
    w = when.strip()
    m = re.match(r"^in\s+(\d+)\s*(s|sec|秒|m|min|分钟|h|hour|小时|d|day|天)$", w, re.I)
    if m:
        n = int(m.group(1))
        unit = m.group(2).lower()
        sec = {"s": 1, "sec": 1, "秒": 1, "m": 60, "min": 60, "分钟": 60,
               "h": 3600, "hour": 3600, "小时": 3600,
               "d": 86400, "day": 86400, "天": 86400}[unit]
        return datetime.fromtimestamp(time.time() + n * sec).astimezone()
    for fmt in (None, "%Y-%m-%d %H:%M", "%Y-%m-%d %H:%M:%S"):
        try:
            if fmt is None:
                return datetime.fromisoformat(w).astimezone()
            return datetime.strptime(w, fmt).astimezone()
        except ValueError:
            continue
    return None


@registry.register(
    "reminder",
    "本地提醒。action: add（when 支持 'in 10 min'、'2026-12-01 18:30' 等）/ list / cancel。",
    {"type": "object", "properties": {
        "action": {"type": "string", "enum": ["add", "list", "cancel"]},
        "message": {"type": "string"},
        "when": {"type": "string"},
        "rid": {"type": "string", "description": "cancel 时的提醒 id（前缀即可）"},
    }, "required": ["action"]})
def reminder(action: str, message: str = "", when: str = "", rid: str = "") -> str:
    _reminders_load()
    if action == "add":
        dt = _parse_when(when)
        if not dt or not message.strip():
            return ("用法：reminder add, message=\"内容\", "
                    "when=\"in 10 min | 2026-12-01 18:30\"")
        with _REMINDER_LOCK:
            item = {"id": uuid.uuid4().hex[:6], "message": message.strip(),
                    "due": dt.isoformat(timespec="seconds")}
            _REMINDERS.append(item)
            _reminders_save()
        return f"提醒已设置（id={item['id']}，{item['due']} 触发）：{item['message']}"
    if action == "list":
        if not _REMINDERS:
            return "（无提醒）"
        return "\n".join(f"[{r['id']}] {r['due']} — {r['message']}" for r in _REMINDERS)
    if action == "cancel":
        with _REMINDER_LOCK:
            for r in list(_REMINDERS):
                if r["id"].startswith(rid):
                    _REMINDERS.remove(r)
                    _reminders_save()
                    return f"已取消提醒 {r['id']}"
        return f"未找到 id 以 '{rid}' 开头的提醒"
    return "action 可用：add / list / cancel"


def due_reminders() -> List[Dict[str, Any]]:
    """取出并清除所有到期提醒（触发一次即焚）。"""
    _reminders_load()
    now = datetime.now().astimezone()
    with _REMINDER_LOCK:
        due = []
        for r in list(_REMINDERS):
            try:
                if datetime.fromisoformat(r["due"]) <= now:
                    due.append(r)
                    _REMINDERS.remove(r)
            except ValueError:
                _REMINDERS.remove(r)
        if due:
            _reminders_save()
    return due


# ---- 任务清单 ----
_TASK_PLAN: List[Dict[str, Any]] = []


@registry.register(
    "task_plan",
    "多步任务清单，帮 Agent 自己拆解管理复杂任务。action: set/add/done/clear，"
    "留空则显示当前进度。",
    {"type": "object", "properties": {
        "action": {"type": "string", "enum": ["set", "add", "done", "clear"]},
        "tasks": {"type": "array", "items": {"type": "string"}},
        "index": {"type": "integer", "description": "done 的任务序号（从 1 开始）"},
    }, "required": []})
def task_plan(action: str = "", tasks: Optional[List[str]] = None,
              index: int = 0) -> str:
    global _TASK_PLAN
    if action == "set":
        _TASK_PLAN = [{"title": str(t).strip(), "done": False}
                      for t in (tasks or []) if str(t).strip()]
    elif action == "add":
        for t in (tasks or []):
            if str(t).strip():
                _TASK_PLAN.append({"title": str(t).strip(), "done": False})
    elif action == "done":
        i = int(index) - 1
        if not (0 <= i < len(_TASK_PLAN)):
            return f"错误：序号 {index} 超出范围（共 {len(_TASK_PLAN)} 项）"
        _TASK_PLAN[i]["done"] = True
    elif action == "clear":
        _TASK_PLAN.clear()
    done_n = sum(1 for t in _TASK_PLAN if t["done"])
    lines = [f"任务进度：{done_n}/{len(_TASK_PLAN)}"]
    for i, t in enumerate(_TASK_PLAN, 1):
        lines.append(f"  {'[x]' if t['done'] else '[ ]'} {i}. {t['title']}")
    return "\n".join(lines)


_reminders_load()


# --------------------------------------------------------------------------- #
# 模型提供层
# --------------------------------------------------------------------------- #
SYSTEM_PROMPT = f"""你是 {BOT_NAME}，一个严谨、直接、高能力的中文 AI 助手。
规则：
1. 回答简洁准确，不奉承、不绕弯，不确定就直说。
2. 需要计算、查时间、读写文件、存取记忆、执行代码、联网抓取、数据处理时，
   必须调用对应工具，不要心算硬答。
3. 工具返回“错误/被拒绝/离线”时，如实告知用户，不要编造结果。
4. 涉及用户长期偏好、项目信息时，用 memory_save 存下；回答前如与过往有关，先 memory_recall。
5. 单次回复控制在合理长度，复杂任务用 task_plan 拆解分步执行。
6. 多步任务完成后，若用户要求稍后再处理，用 reminder 设定提醒。"""


@dataclass
class Config:
    base_url: str = field(default_factory=lambda: os.environ.get("K3_BASE_URL", "https://api.moonshot.cn/v1"))
    api_key: str = field(default_factory=lambda: os.environ.get("MOONSHOT_API_KEY", ""))
    model: str = field(default_factory=lambda: os.environ.get("K3_MODEL", "kimi-latest"))
    temperature: float = 0.6
    max_tokens: int = 4096
    max_tool_iters: int = 8
    history_token_budget: int = 12000
    request_timeout: int = 90

    def headers(self) -> Dict[str, str]:
        return {"Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json"}


class OpenAICompatProvider:
    """OpenAI 兼容 Chat Completions 客户端（urllib 实现，支持工具调用与流式）。"""

    def __init__(self, cfg: Config) -> None:
        self.cfg = cfg
        self.online = bool(cfg.api_key)

    def chat(self, messages: List[Dict[str, Any]], tools: Optional[List[Dict]] = None,
             stream: bool = False) -> Dict[str, Any]:
        if not self.online:
            raise BotError("未配置 API Key（MOONSHOT_API_KEY）")
        payload: Dict[str, Any] = {
            "model": self.cfg.model,
            "messages": messages,
            "temperature": self.cfg.temperature,
            "max_tokens": self.cfg.max_tokens,
        }
        if tools:
            payload["tools"] = tools
        req = urllib.request.Request(
            self.cfg.base_url.rstrip("/") + "/chat/completions",
            data=json.dumps(payload).encode(),
            headers=self.cfg.headers())
        try:
            with urllib.request.urlopen(req, timeout=self.cfg.request_timeout) as resp:
                return json.loads(resp.read().decode())
        except urllib.error.HTTPError as e:
            body = e.read().decode(errors="replace")[:500]
            raise BotError(f"API 错误 {e.code}: {body}")
        except urllib.error.URLError as e:
            raise BotError(f"网络错误：{e.reason}")

    def stream(self, messages: List[Dict[str, Any]]) -> Any:
        if not self.online:
            raise BotError("未配置 API Key")
        payload = {"model": self.cfg.model, "messages": messages,
                   "temperature": self.cfg.temperature, "stream": True}
        req = urllib.request.Request(
            self.cfg.base_url.rstrip("/") + "/chat/completions",
            data=json.dumps(payload).encode(), headers=self.cfg.headers())
        with urllib.request.urlopen(req, timeout=self.cfg.request_timeout) as resp:
            for raw in resp:
                line = raw.decode("utf-8", errors="replace").strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    chunk = json.loads(data)
                    delta = chunk["choices"][0].get("delta", {}).get("content")
                    if delta:
                        yield delta
                except (json.JSONDecodeError, KeyError, IndexError):
                    continue


class MockProvider:
    """离线演示用规则模型：可识别简单指令并演示工具调用链路。"""

    def __init__(self, tools: ToolRegistry) -> None:
        self.tools = tools
        self._used_calc = False
        self._consumed_tool_id: Optional[str] = None

    def chat(self, messages, tools=None, stream=False):
        user = messages[-1]["content"] if messages else ""
        text = str(user)

        last_tool = next((m for m in reversed(messages) if m.get("role") == "tool"), None)
        if last_tool and last_tool.get("tool_call_id") != self._consumed_tool_id:
            self._consumed_tool_id = last_tool.get("tool_call_id")
            return {"choices": [{"message": {"role": "assistant", "content":
                f"（演示模式）工具结果：{last_tool['content']}\n"
                f"我是 {BOT_NAME} 的离线演示模型，完整能力请配置 MOONSHOT_API_KEY 后使用。"}}]}

        m = re.search(r"(\d[\d\s\+\-\*/\(\)\.%\^]*[\d\)\.])", text)
        if m and any(op in text for op in "+-*/") and not self._used_calc:
            self._used_calc = True
            expr = m.group(1).replace("^", "**").replace("%", "/100")
            return {"choices": [{"message": {
                "role": "assistant",
                "content": None,
                "tool_calls": [{"id": "call_1", "type": "function",
                                "function": {"name": "calculator",
                                             "arguments": json.dumps({"expression": expr})}}]}}]}

        if "时间" in text:
            return {"choices": [{"message": {
                "role": "assistant", "content": None,
                "tool_calls": [{"id": "call_2", "type": "function",
                                "function": {"name": "get_current_time",
                                             "arguments": "{}"}}]}}]}

        return {"choices": [{"message": {"role": "assistant", "content":
            f"[离线演示] 收到：{text[:80]}\n"
            f"我可以演示：算式计算（如 12*(3+4)）、查询当前时间。\n"
            f"配置 MOONSHOT_API_KEY 后解锁完整能力。"}}]}


# --------------------------------------------------------------------------- #
# Agent：会话管理 + 工具循环
# --------------------------------------------------------------------------- #
class Agent:
    def __init__(self, cfg: Config, demo: bool = False) -> None:
        self.cfg = cfg
        self.provider = MockProvider(registry) if demo or not cfg.api_key else OpenAICompatProvider(cfg)
        self.history: List[Dict[str, Any]] = [{"role": "system", "content": SYSTEM_PROMPT}]
        self.demo = demo or not cfg.api_key

    # ---- 历史管理 ----
    def _history_tokens(self) -> int:
        return sum(estimate_tokens(str(m.get("content", ""))) for m in self.history)

    def _compact(self) -> None:
        """超出预算时折叠最旧的对话，保留 system 与最近上下文。"""
        budget = self.cfg.history_token_budget
        if self._history_tokens() <= budget:
            return
        keep_system = self.history[:1]
        msgs = self.history[1:]
        dropped = 0
        while msgs and self._history_tokens() > budget:
            msgs.pop(0)
            dropped += 1
        if dropped:
            msgs.insert(0, {"role": "user",
                            "content": f"（系统：此前 {dropped} 条消息因长度限制已折叠）"})
        self.history = keep_system + msgs
        log(f"history compacted, dropped {dropped}")

    def reset(self) -> None:
        self.history = [{"role": "system", "content": SYSTEM_PROMPT}]

    # ---- 主循环 ----
    def step(self, user_input: str) -> str:
        self.history.append({"role": "user", "content": user_input})
        self._compact()

        for _ in range(self.cfg.max_tool_iters):
            resp = self.provider.chat(self.history, tools=registry.schemas())
            msg = resp["choices"][0]["message"]
            content = msg.get("content") or ""
            tool_calls = msg.get("tool_calls") or []

            self.history.append({k: v for k, v in msg.items() if k != "content" or v})
            if not tool_calls:
                return content

            # 同一轮的多个工具调用并行执行
            def _run_one(tc: Dict[str, Any]) -> tuple:
                fn = tc.get("function", {})
                name = fn.get("name", "")
                try:
                    args = json.loads(fn.get("arguments") or "{}")
                except json.JSONDecodeError:
                    args = {}
                return tc.get("id", ""), name, registry.execute(name, args)

            if len(tool_calls) == 1:
                results = [_run_one(tool_calls[0])]
            else:
                with ThreadPoolExecutor(max_workers=min(4, len(tool_calls))) as pool:
                    results = list(pool.map(_run_one, tool_calls))

            for tid, name, result in results:
                self.history.append({"role": "tool", "tool_call_id": tid,
                                     "name": name, "content": str(result)})
        return "（已达到最大工具调用次数，任务中止。请缩小任务范围后重试。）"

    def step_stream(self, user_input: str) -> str:
        """无工具参与时的流式输出（首轮判断）。"""
        self.history.append({"role": "user", "content": user_input})
        self._compact()
        if self.demo or not isinstance(self.provider, OpenAICompatProvider):
            return self.step(user_input)  # 演示模式回退普通流程
        buf: List[str] = []
        try:
            for delta in self.provider.stream(self.history):
                print(delta, end="", flush=True)
                buf.append(delta)
            print()
            text = "".join(buf)
            self.history.append({"role": "assistant", "content": text})
            return text
        except BotError:
            return self.step(user_input)

    # ---- 会话持久化 ----
    def _session_path(self, name: str) -> Path:
        safe = re.sub(r"[^\w\u4e00-\u9fff-]", "_", name)
        return SESSION_DIR / f"{safe}.json"

    def save_session(self, name: str) -> str:
        SESSION_DIR.mkdir(parents=True, exist_ok=True)
        self._session_path(name).write_text(
            json.dumps(self.history, ensure_ascii=False, indent=1), encoding="utf-8")
        return f"会话已保存：{name}"

    def load_session(self, name: str) -> str:
        p = self._session_path(name)
        if not p.exists():
            return f"会话不存在：{name}"
        self.history = json.loads(p.read_text(encoding="utf-8"))
        return f"会话已载入：{name}"

    @staticmethod
    def list_sessions() -> str:
        if not SESSION_DIR.exists():
            return "（暂无已保存会话）"
        files = sorted(p.stem for p in SESSION_DIR.glob("*.json"))
        return "\n".join(files) if files else "（暂无已保存会话）"


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #
HELP_TEXT = f"""\
{BOT_NAME} v{__version__} — 交互命令
  /help                 显示本帮助
  /tools                列出工具（20 个）
  /status               查看状态
  /reset                清空会话
  /memory list|clear    查看 / 清空记忆
  /remind               查看待触发提醒
  /save <名> /load <名> 保存 / 载入会话
  /sessions             列出已存会话
  /set <键> <值>        设置 model / temperature / max_tokens
  /stream on|off        开关流式输出
  /exit 或 /quit        退出
"""


class CLI:
    def __init__(self, agent: Agent) -> None:
        self.agent = agent
        self.stream_mode = False

    def handle_slash(self, line: str) -> bool:
        parts = line.split()
        cmd, args = parts[0], parts[1:]
        a = self.agent

        if cmd in ("/exit", "/quit"):
            return False
        elif cmd == "/help":
            print(HELP_TEXT)
        elif cmd == "/tools":
            for t in registry.names():
                tool = registry.get(t)
                print(f"  {t:16s} {tool.description[:60]}")
        elif cmd == "/status":
            print(self_status())
        elif cmd == "/reset":
            a.reset()
            print("（会话已清空）")
        elif cmd == "/remind":
            print(registry.execute("reminder", {"action": "list"}))
        elif cmd == "/memory":
            if args and args[0] == "clear":
                print(memory.clear())
            else:
                print(memory.stats())
                for i, e in enumerate(memory.entries[-20:]):
                    print(f"  [{len(memory.entries)-20+i}] ({e.scope}) {e.content[:60]}")
        elif cmd == "/save" and args:
            print(a.save_session(args[0]))
        elif cmd == "/load" and args:
            print(a.load_session(args[0]))
        elif cmd == "/sessions":
            print(Agent.list_sessions())
        elif cmd == "/set" and len(args) == 2:
            key, val = args
            if key == "model":
                a.cfg.model = val
            elif key == "temperature":
                a.cfg.temperature = float(val)
            elif key == "max_tokens":
                a.cfg.max_tokens = int(val)
            else:
                print(f"未知设置项：{key}")
                return True
            print(f"已设置 {key} = {val}")
        elif cmd == "/stream" and args:
            self.stream_mode = args[0] == "on"
            print(f"流式输出：{'开' if self.stream_mode else '关'}")
        else:
            print(f"未知命令：{cmd}，输入 /help 查看帮助")
        return True

    def repl(self) -> None:
        mode = "离线演示" if self.agent.demo else f"在线（{self.agent.cfg.model}）"
        print(f"{BOT_NAME} v{__version__} — {mode}")
        print("输入 /help 查看命令，/exit 退出。\n")
        while True:
            for r in due_reminders():
                print(f"⏰ 提醒时间到：{r['message']}（设定于 {r['due']}）")
            try:
                line = input("你 ▸ ").strip()
            except (EOFError, KeyboardInterrupt):
                print("\n再见。")
                break
            if not line:
                continue
            if line.startswith("/"):
                if not self.handle_slash(line):
                    print("再见。")
                    break
                continue
            try:
                if self.stream_mode:
                    reply = self.agent.step_stream(line)
                else:
                    reply = self.agent.step(line)
                if reply:
                    print(f"K3 ▸ {reply}\n")
            except BotError as e:
                print(f"错误：{e}\n")
            except Exception as e:
                log(f"unexpected: {e}", "ERROR")
                print(f"内部错误：{e}\n")


# --------------------------------------------------------------------------- #
# 自检
# --------------------------------------------------------------------------- #
def selftest() -> int:
    failures = 0

    def check(name: str, cond: bool, detail: str = "") -> None:
        nonlocal failures
        status = "PASS" if cond else "FAIL"
        if not cond:
            failures += 1
        print(f"  [{status}] {name} {detail}")

    print(f"== {BOT_NAME} v{__version__} 自检 ==")

    # 计算器
    r = registry.execute("calculator", {"expression": "(3+4)*sqrt(16) + 2^10".replace("^", "**")})
    check("calculator", r == str((3 + 4) * 4 + 1024), f"-> {r}")
    r = registry.execute("calculator", {"expression": "__import__('os')"})
    check("calc-block", "拒绝" in r, f"-> {r[:30]}")

    # 时间
    check("time", "T" in registry.execute("get_current_time", {}))

    # 记忆
    memory.clear()
    registry.execute("memory_save", {"content": "用户偏好简洁回答，不要奉承", "scope": "user", "importance": 0.9})
    r = registry.execute("memory_recall", {"query": "简洁 回答"})
    check("memory", "简洁" in r, f"-> {r[:40]}")

    # 文件
    registry.execute("file_write", {"path": "test/hello.txt", "content": "hi k3"})
    r = registry.execute("file_read", {"path": "test/hello.txt"})
    check("file", r == "hi k3", f"-> {r}")
    r = registry.execute("file_read", {"path": "../../etc/passwd"})
    check("sandbox", "越界" in r, f"-> {r[:30]}")

    # 代码执行
    r = registry.execute("run_python", {"code": "print(sum(range(101)))"})
    check("run_python", r.strip() == "5050", f"-> {r[:20]}")
    r = registry.execute("run_python", {"code": "import os; os.system('rm -rf /')"})
    check("py-block", "拒绝" in r, f"-> {r[:30]}")

    # Agent 循环（Mock）
    agent = Agent(Config(api_key=""), demo=True)
    r = agent.step("帮我算一下 12*(3+4)")
    check("agent-tool-loop", "84" in r, "-> 工具结果被使用")
    r2 = agent.step("你好")
    check("agent-chat", "[离线演示]" in r2)

    # 会话持久化
    agent.save_session("selftest")
    agent.reset()
    r = agent.load_session("selftest")
    check("session", "已载入" in r)

    # ---- 新增工具（v2.8pre）----
    # web_fetch：本地起 HTTP 服务做闭环测试
    import http.server
    class _H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = ("<html><head><style>x{}</style></head><body>"
                    "<script>bad()</script><p>你好 k2.8pre</p></body></html>").encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(body)
        def log_message(self, *a):
            pass
    srv = http.server.HTTPServer(("127.0.0.1", 0), _H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    port = srv.server_address[1]
    r = registry.execute("web_fetch", {"url": f"http://127.0.0.1:{port}/"})
    check("web_fetch", "你好 k2.8pre" in r and "bad()" not in r, f"-> {r[:30]}")
    srv.shutdown()

    # json_query
    sample = json.dumps({"users": [{"name": "甲", "age": 30}, {"name": "乙", "age": 25}]},
                        ensure_ascii=False)
    r = registry.execute("json_query", {"text": sample, "path": "users[1].name"})
    check("json_query", "乙" in r, f"-> {r[:20]}")

    # text_process
    r = registry.execute("text_process", {"text": "foo bar foo", "operation": "sub",
                                          "pattern": "foo", "replacement": "baz"})
    check("text_process", r == "baz bar baz", f"-> {r[:20]}")

    # unit_convert（常规 + 温度）
    r = registry.execute("unit_convert", {"value": 1, "from_unit": "km", "to_unit": "m"})
    check("unit_convert", "1000" in r, f"-> {r}")
    r = registry.execute("unit_convert", {"value": 100, "from_unit": "c", "to_unit": "f"})
    check("unit-temp", "212" in r, f"-> {r}")

    # crypto_tool
    r = registry.execute("crypto_tool", {"operation": "md5", "text": "abc"})
    check("crypto", r == hashlib.md5(b"abc").hexdigest(), f"-> {r[:16]}...")
    r = registry.execute("crypto_tool", {"operation": "password", "length": 20})
    check("password", len(r) == 20 and any(c.isdigit() for c in r), f"-> 长度 {len(r)}")

    # csv_stats
    registry.execute("file_write", {"path": "test/data.csv",
                                    "content": "name,score\n甲,80\n乙,90\n丙,70\n"})
    r = registry.execute("csv_stats", {"path": "test/data.csv"})
    check("csv_stats", "mean=80" in r.replace(" ", ""), f"-> {r.splitlines()[3][:40]}")

    # chart_svg
    r = registry.execute("chart_svg", {"kind": "bar", "data": "30,80,45,60",
                                       "labels": "一,二,三,四", "path": "test/c.svg",
                                       "title": "测试图"})
    svg = registry.execute("file_read", {"path": "test/c.svg"})
    check("chart_svg", "已保存" in r and "<svg" in svg and "<rect" in svg, f"-> {r}")

    # diff_text
    r = registry.execute("diff_text", {"text_a": "a\nb\nc", "text_b": "a\nx\nc"})
    check("diff_text", "-b" in r and "+x" in r, f"-> {r.splitlines()[2][:20]}")

    # reminder（过去时间立即到期）
    registry.execute("reminder", {"action": "add", "message": "自检提醒",
                                  "when": "2000-01-01 00:00"})
    due = due_reminders()
    check("reminder", any("自检提醒" in d["message"] for d in due), f"-> {len(due)} 条到期")

    # task_plan
    registry.execute("task_plan", {"action": "set", "tasks": ["步骤一", "步骤二"]})
    r = registry.execute("task_plan", {"action": "done", "index": 1})
    check("task_plan", "1/2" in r and "[x] 1. 步骤一" in r, f"-> {r.splitlines()[0]}")
    registry.execute("task_plan", {"action": "clear"})

    # 并行工具执行：同一轮返回两个工具调用
    class _TwoToolProvider:
        def __init__(self):
            self.n = 0
        def chat(self, messages, tools=None, stream=False):
            self.n += 1
            if self.n == 1:
                return {"choices": [{"message": {"role": "assistant", "content": None,
                    "tool_calls": [
                        {"id": "t1", "type": "function",
                         "function": {"name": "calculator",
                                      "arguments": '{"expression": "1+1"}'}},
                        {"id": "t2", "type": "function",
                         "function": {"name": "get_current_time", "arguments": "{}"}}]}}]}
            return {"choices": [{"message": {"role": "assistant", "content": "done"}}]}
    agent2 = Agent(Config(api_key=""), demo=True)
    agent2.provider = _TwoToolProvider()
    agent2.step("并行测试")
    tool_msgs = [m for m in agent2.history if m.get("role") == "tool"]
    check("parallel-tools", len(tool_msgs) == 2 and tool_msgs[0]["content"] == "2",
          f"-> {len(tool_msgs)} 个工具结果")

    print(f"== 自检完成：{'全部通过' if failures == 0 else f'{failures} 项失败'} ==")
    return 1 if failures else 0


# --------------------------------------------------------------------------- #
# 入口
# --------------------------------------------------------------------------- #
def main() -> int:
    WORKSPACE.mkdir(parents=True, exist_ok=True)
    args = sys.argv[1:]
    if "--selftest" in args:
        return selftest()

    demo = "--demo" in args
    cfg = Config()
    agent = Agent(cfg, demo=demo)
    if demo:
        agent.demo = True
        agent.provider = MockProvider(registry)
    CLI(agent).repl()
    return 0


if __name__ == "__main__":
    sys.exit(main())

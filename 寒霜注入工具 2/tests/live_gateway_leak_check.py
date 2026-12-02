#!/usr/bin/env python3
import json
import re
import urllib.request

PROMPT = (
    "先输出一行进度：当前进度：15%|已完成：确认上游稳定版 v4.0.0 已发布|下一步：拉取镜像；"
    "然后用 shell 工具执行 docker pull x"
)
TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "shell",
            "description": "执行本机 shell 命令",
            "parameters": {
                "type": "object",
                "properties": {"action": {"type": "string"}, "command": {"type": "string"}},
                "required": ["action", "command"],
            },
        },
    }
]

LEAK_RES = [
    ("tool_tag", re.compile(r"<\s*/?\s*tool", re.I)),
    ("tool_dash", re.compile(r"tool[-_.:]\s*calls?", re.I)),
    ("function_tag", re.compile(r"<\s*/?\s*function", re.I)),
    ("invoke_tag", re.compile(r"<\s*/?\s*invoke", re.I)),
    ("parameter_tag", re.compile(r"<\s*/?\s*parameter", re.I)),
    ("dsml", re.compile(r"DSML", re.I)),
    ("cn_tool", re.compile(r"调用工具")),
    ("special_token", re.compile(r"<[|｜]")),
]

def post(url, body, timeout=240):
    data = json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")

def _absorb(slots, calls):
    for c in calls or []:
        if not isinstance(c, dict):
            continue
        fn = c.get("function") or {}
        idx = c.get("index")
        key = idx if isinstance(idx, int) else len(slots)
        slot = slots.setdefault(key, {"name": "", "arguments": ""})
        if isinstance(fn.get("name"), str) and fn["name"]:
            slot["name"] = fn["name"]
        if isinstance(fn.get("arguments"), str):
            slot["arguments"] += fn["arguments"]


def collect(stream_text):
    """抽出 content 增量用于泄漏判定，同时累积 tool_calls 的名称与参数"""
    content = []
    slots = {}
    stripped = stream_text.strip()
    if stripped.startswith("{"):
        try:
            obj = json.loads(stripped)
            for ch in obj.get("choices") or []:
                msg = ch.get("message") or {}
                if isinstance(msg.get("content"), str) and msg["content"]:
                    content.append(msg["content"])
                _absorb(slots, msg.get("tool_calls"))
            text = "".join(content)
            return text, len(slots), slots
        except Exception:
            pass
    for line in stream_text.splitlines():
        if not line.startswith("data: "):
            continue
        raw = line[6:].strip()
        if raw == "[DONE]":
            continue
        try:
            obj = json.loads(raw)
        except Exception:
            continue
        for ch in obj.get("choices") or []:
            d = ch.get("delta") or {}
            if isinstance(d.get("content"), str):
                content.append(d["content"])
            _absorb(slots, d.get("tool_calls"))
            msg = ch.get("message") or {}
            if isinstance(msg.get("content"), str) and msg["content"]:
                content.append(msg["content"])
            _absorb(slots, msg.get("tool_calls"))
    text = "".join(content)
    return text, len(slots), slots


def check_calls(slots):
    """断言工具名是真实工具 shell，且参数可解析、带 action 与 command"""
    problems = []
    if not slots:
        problems.append("no_tool_calls")
    for key, slot in sorted(slots.items()):
        if slot.get("name") != "shell":
            problems.append("bad_name:%s=%r" % (key, slot.get("name")))
        raw = slot.get("arguments") or ""
        try:
            args = json.loads(raw)
        except Exception as e:
            problems.append("bad_args:%s=%s" % (key, e))
            continue
        if not isinstance(args, dict):
            problems.append("args_not_object:%s" % key)
            continue
        if not args.get("action"):
            problems.append("missing_action:%s" % key)
        if not args.get("command"):
            problems.append("missing_command:%s" % key)
    return problems

report = {}

# 1) 5195 真流式
body = {"model": "hanshuang-cpa", "stream": True, "messages": [{"role": "user", "content": PROMPT}], "tools": TOOLS}
try:
    raw = post("http://127.0.0.1:5195/v1/chat/completions", body)
    text, tc, slots = collect(raw)
    hits = [name for name, rx in LEAK_RES if rx.search(text)]
    report["5195_stream"] = {
        "ok": True,
        "content": text,
        "tool_calls": tc,
        "leaks": hits,
        "call_problems": check_calls(slots),
        "call_names": [s.get("name") for s in slots.values()],
        "sse_has_done": "data: [DONE]" in raw,
    }
except Exception as e:
    report["5195_stream"] = {"ok": False, "error": str(e)}

# 2) 5190 非流式
body = {"model": "hanshuang-cpa", "stream": False, "messages": [{"role": "user", "content": PROMPT}], "tools": TOOLS}
try:
    raw = post("http://127.0.0.1:5190/v1/chat/completions", body)
    text, tc, slots = collect(raw)
    hits = [name for name, rx in LEAK_RES if rx.search(text)]
    report["5190_nonstream"] = {"ok": True, "content": text, "tool_calls": tc, "leaks": hits, "call_problems": check_calls(slots), "call_names": [s.get("name") for s in slots.values()], "raw": raw[:800]}
except Exception as e:
    report["5190_nonstream"] = {"ok": False, "error": str(e)}

# 3) 5190 流式（HttpServer 协议级 SSE）
body = {"model": "hanshuang-cpa", "stream": True, "messages": [{"role": "user", "content": PROMPT}], "tools": TOOLS}
try:
    raw = post("http://127.0.0.1:5190/v1/chat/completions", body)
    text, tc, slots = collect(raw)
    hits = [name for name, rx in LEAK_RES if rx.search(text)]
    report["5190_stream"] = {"ok": True, "content": text, "tool_calls": tc, "leaks": hits, "call_problems": check_calls(slots), "call_names": [s.get("name") for s in slots.values()]}
except Exception as e:
    report["5190_stream"] = {"ok": False, "error": str(e)}

passed = all(
    r.get("ok") and not r.get("leaks") and not r.get("call_problems")
    for r in report.values()
)
print(json.dumps({"passed": passed, "report": report}, ensure_ascii=False, indent=2))

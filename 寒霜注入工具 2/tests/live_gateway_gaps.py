#!/usr/bin/env python3
"""残余缺口实测：并行工具调用 / tool_result 回灌 / 超长上下文。"""
import json, re, time, urllib.error, urllib.request

G5190 = "http://127.0.0.1:5190"
G5195 = "http://127.0.0.1:5195"
MODEL = "hanshuang-cpa"
LEAK = re.compile(r"<tool_?calls?\b|tool_invoke|<function=|antml:invoke|\|\|DSML", re.I)

SHELL_TOOL = {
    "type": "function",
    "function": {
        "name": "shell",
        "description": "执行 shell 命令",
        "parameters": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["exec"]},
                "command": {"type": "string"},
                "intent": {"type": "string"},
            },
            "required": ["action", "intent", "command"],
        },
    },
}

FILE_TOOL = {
    "type": "function",
    "function": {
        "name": "file_tool",
        "description": "读写文件",
        "parameters": {
            "type": "object",
            "properties": {
                "command": {"type": "string", "enum": ["read", "write"]},
                "path": {"type": "string"},
                "intent": {"type": "string"},
            },
            "required": ["command", "path", "intent"],
        },
    },
}


def post(url, payload, timeout=600):
    data = json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8", "replace"), round(time.time() - t0, 1)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace"), round(time.time() - t0, 1)
    except Exception as e:
        return 0, f"EXC {type(e).__name__}: {e}", round(time.time() - t0, 1)


def msg_of(body):
    try:
        return json.loads(body)["choices"][0]["message"]
    except Exception:
        return {}


def norm_call(tc, problems, label):
    fn = tc.get("function") or {}
    name = fn.get("name") or ""
    args_raw = fn.get("arguments") or ""
    if not name:
        problems.append(f"{label}: 工具名为空")
        return None
    try:
        args = json.loads(args_raw)
    except Exception:
        problems.append(f"{label}: arguments 非法 JSON: {args_raw[:100]}")
        return None
    if not isinstance(args, dict):
        problems.append(f"{label}: arguments 非对象")
        return None
    if "arguments" in args and len(args) <= 3:
        problems.append(f"{label}: arguments 多包一层")
    return {"name": name, "args": args}


def main():
    rep = {"checks": {}, "problems": [], "passed": False}
    P = rep["problems"]

    # ---------- A. 并行工具调用（2 个工具同时触发） ----------
    body = {
        "model": MODEL,
        "stream": False,
        "tools": [SHELL_TOOL, FILE_TOOL],
        "parallel_tool_calls": True,
        "messages": [{
            "role": "user",
            "content": "一次性同时做两件事，必须两个工具都调用，不要只调用一个：\n1) 用 shell 执行 echo parallel-A\n2) 用 file_tool 读取 /tmp/parallel-b.txt",
        }],
    }
    s, raw, dt = post(f"{G5190}/v1/chat/completions", body)
    m = msg_of(raw)
    tcs = m.get("tool_calls") or []
    parsed = [c for i, t in enumerate(tcs) if (c := norm_call(t, P, f"parallel[{i}]"))]
    chk = {
        "status": s,
        "elapsed": dt,
        "tool_call_count": len(tcs),
        "names": [c["name"] for c in parsed],
        "content_head": (m.get("content") or "")[:150],
        "leak": bool(LEAK.search(m.get("content") or "")),
    }
    if s != 200:
        P.append(f"并行调用 HTTP {s}: {raw[:200]}")
    if len(tcs) < 2:
        P.append(f"并行调用只返回 {len(tcs)} 个 tool_call（期望 2）")
    if chk["leak"]:
        P.append("并行调用正文出现工具标签残留")
    rep["checks"]["A_parallel_tool_calls"] = chk

    # ---------- B. tool_result 回灌后的第二轮 ----------
    base_calls = tcs if tcs else [{
        "id": "call_x",
        "type": "function",
        "function": {"name": "shell", "arguments": json.dumps({"action": "exec", "command": "echo roundtrip", "intent": "验证回灌"})},
    }]
    messages = [
        {"role": "user", "content": "执行 echo roundtrip 并把结果告诉我。"},
        {"role": "assistant", "content": m.get("content") or "", "tool_calls": base_calls},
    ]
    for tc in base_calls:
        messages.append({"role": "tool", "tool_call_id": tc.get("id") or "call_x", "content": "roundtrip-ok"})
    body2 = {
        "model": MODEL,
        "stream": False,
        "tools": [SHELL_TOOL, FILE_TOOL],
        "messages": messages,
    }
    s2, raw2, dt2 = post(f"{G5190}/v1/chat/completions", body2)
    m2 = msg_of(raw2)
    c2 = (m2.get("content") or "")
    tcs2 = m2.get("tool_calls") or []
    chk2 = {
        "status": s2,
        "elapsed": dt2,
        "content_head": c2[:300],
        "again_tool_calls": len(tcs2),
        "mentions_result": ("roundtrip-ok" in c2 or "roundtrip" in c2),
        "leak": bool(LEAK.search(c2)),
    }
    if s2 != 200:
        P.append(f"回灌 HTTP {s2}: {raw2[:300]}")
    if not c2.strip() and not tcs2:
        P.append("回灌后无任何输出")
    if chk2["leak"]:
        P.append("回灌正文出现工具标签残留")
    rep["checks"]["B_tool_result_roundtrip"] = chk2

    # ---------- C. 超长上下文（分档压测） ----------
    filler_unit = "这是一段用于压测网关上下文承载能力的填充文本，内容无意义仅占位。\n"
    long_results = []
    for target_chars in (40000, 120000, 300000):
        filler = (filler_unit * (target_chars // len(filler_unit) + 1))[:target_chars]
        content = (
            "下面是一大段填充文本。请忽略它，只回答最后的问题。\n\n"
            + filler
            + "\n\n【问题】上面填充文本里反复出现的第一个名词是什么？只回答该名词。"
        )
        body3 = {
            "model": MODEL,
            "stream": False,
            "max_tokens": 64,
            "messages": [{"role": "user", "content": content}],
        }
        s3, raw3, dt3 = post(f"{G5190}/v1/chat/completions", body3, timeout=900)
        m3 = msg_of(raw3)
        c3 = (m3.get("content") or "").strip()
        long_results.append({
            "target_chars": target_chars,
            "status": s3,
            "elapsed": dt3,
            "answer": c3[:80],
            "answer_len": len(c3),
            "hit_keyword": ("填充" in c3 or "文本" in c3),
            "err": None if s3 == 200 else raw3[:200],
        })
    rep["checks"]["C_long_context"] = long_results
    for r in long_results:
        if r["status"] != 200:
            P.append(f"长上下文 {r['target_chars']} 字 HTTP {r['status']}: {(r['err'] or '')[:120]}")
        elif not r["answer_len"]:
            P.append(f"长上下文 {r['target_chars']} 字返回空内容")

    rep["passed"] = len(P) == 0
    print(json.dumps(rep, ensure_ascii=False, indent=2))
    return 0 if rep["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

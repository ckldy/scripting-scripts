#!/usr/bin/env python3
"""探测 5190 在线状态，并用带尾部提问的超长消息判断截断修复是否已生效。"""
import json, urllib.error, urllib.request

G = "http://127.0.0.1:5190"
MODEL = "hanshuang-cpa"


def req(url, payload=None, timeout=90):
    data = json.dumps(payload).encode() if payload is not None else None
    r = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            return resp.status, resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except Exception as e:
        return 0, f"EXC {type(e).__name__}: {e}"


out = {}

# 1. 在线探测
s, b = req(f"{G}/v1/models", timeout=15)
out["models"] = {"status": s, "head": b[:200]}

# 2. 超长消息 + 末尾唯一标记，判断尾部是否被保留
MARK = "判据标记ZULU-9174"
filler = "填充占位内容，无实际含义。\n" * 3000          # ≈ 45000 字符
content = f"{filler}\n\n请只回答下面这一行里的标记原文，不要任何解释：{MARK}"
s2, b2 = req(f"{G}/v1/chat/completions", {
    "model": MODEL,
    "stream": False,
    "max_tokens": 64,
    "messages": [{"role": "user", "content": content}],
}, timeout=180)
try:
    msg = json.loads(b2)["choices"][0]["message"].get("content") or ""
except Exception:
    msg = ""
out["long_msg"] = {
    "sent_chars": len(content),
    "status": s2,
    "answer": msg[:200],
    "saw_mark": MARK in msg or "ZULU-9174" in msg,
    "tail_lost": ("省略" in msg and "ZULU-9174" not in msg),
    "raw_head": None if s2 == 200 else b2[:300],
}

print(json.dumps(out, ensure_ascii=False, indent=2))

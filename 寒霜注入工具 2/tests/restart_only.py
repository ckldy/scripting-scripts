#!/usr/bin/env python3
"""只重启网关：openurl run_single -> 等 keepalive startTime 变化。"""
import json, subprocess, time, urllib.request


def keepalive():
    try:
        with urllib.request.urlopen("http://127.0.0.1:5190/api/keepalive", timeout=8) as r:
            return json.loads(r.read().decode())
    except Exception as e:
        return {"error": f"{type(e).__name__}: {e}"}


before = keepalive()
old_t = (before.get("keepAlive") or {}).get("startTime")
print("before startTime:", old_t, "| err:", before.get("error"))

for cmd in (["openurl", "scripting://run_single/寒霜注入工具 2"],
            ["open", "scripting://run_single/寒霜注入工具 2"]):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        print("launch:", cmd[0], "rc=", p.returncode,
              (p.stdout or "").strip()[:200], (p.stderr or "").strip()[:200])
        if p.returncode == 0:
            break
    except Exception as e:
        print("launch:", cmd[0], "failed:", type(e).__name__, e)

new_t = old_t
for i in range(24):
    time.sleep(5)
    after = keepalive()
    if after.get("error"):
        continue
    new_t = (after.get("keepAlive") or {}).get("startTime")
    print(f"  poll {i+1}: startTime={new_t} active={(after.get('keepAlive') or {}).get('active')}")
    if new_t and new_t != old_t:
        break

print(json.dumps({"old": old_t, "new": new_t, "restarted": bool(new_t and new_t != old_t)},
                 ensure_ascii=False, indent=2))

#!/usr/bin/env python3
"""推送 NetRadio 到 ckldy/scripting-scripts（token 从本机 Storage plist 读取，不打印）。

用法：
  python3 tools/push_netradio.py --check    # 只核对身份与仓库权限
  python3 tools/push_netradio.py            # 打包 + 原子提交 + 校验
"""

import base64
import json
import os
import plistlib
import re
import sys
import urllib.request
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
# 不硬编码 App Group UUID：HOME 就是共享 App Group 根
APP_GROUP = os.environ.get("HOME", "")
PLIST = os.path.join(APP_GROUP, "Library", "Preferences", "group.com.scripting.ios.plist")
OWNER, REPO, BRANCH, PROJECT = "ckldy", "scripting-scripts", "main", "NetRadio"
API = "https://api.github.com"
ZIP_PATH = os.path.join(APP_GROUP, "Documents", "NetRadio-release.zip")

# 仓库内路径 ← 本地相对路径
FILES = [
    "index.tsx", "view.tsx", "script.json", "README.md", "stations.json",
    "web/index.html", "web/vendor/maplibre-gl.js", "web/vendor/maplibre-gl.css",
    "tools/sync-radiocast.py", "tools/gen-country-map.py", "tools/lint-web.py",
    "tools/push_netradio.py",
]


def tokens():
    raw = open(PLIST, "rb").read()
    seen = []
    for m in re.finditer(rb"github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}", raw):
        t = m.group(0).decode()
        if t not in seen:
            seen.append(t)
    return seen


def call(token, method, path, body=None):
    url = path if path.startswith("http") else API + path
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", "Bearer " + token)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("User-Agent", "NetRadio-release")
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            body = resp.read().decode()
            return resp.status, (json.loads(body) if body else {})
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode() or "{}")


def pick_token():
    cands = tokens()
    print("发现凭据数量:", len(cands))
    best = None
    for idx, t in enumerate(cands):
        st, user = call(t, "GET", "/user")
        if st != 200:
            print("  候选%d: 认证失败 %s" % (idx + 1, st))
            continue
        st2, repo = call(t, "GET", "/repos/%s/%s" % (OWNER, REPO))
        perm = (repo.get("permissions") or {}) if st2 == 200 else {}
        print("  候选%d: user=%s push=%s admin=%s" % (idx + 1, user.get("login"), perm.get("push"), perm.get("admin")))
        if perm.get("push"):
            best = t
            break
    return best


def build_zip():
    if os.path.exists(ZIP_PATH):
        os.remove(ZIP_PATH)
    with zipfile.ZipFile(ZIP_PATH, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for base, dirs, names in os.walk(ROOT):
            dirs[:] = [d for d in dirs if d not in (".git", "dist", "__pycache__", "node_modules")]
            for n in names:
                if n.startswith(".") or n.endswith(".pyc"):
                    continue
                full = os.path.join(base, n)
                rel = os.path.relpath(full, ROOT)
                z.write(full, rel)
    return ZIP_PATH


def main():
    check_only = "--check" in sys.argv
    token = pick_token()
    if not token:
        print("没有可用的推送凭据")
        return 1
    print("凭据可用")

    if check_only:
        st, ref = call(token, "GET", "/repos/%s/%s/git/ref/heads/%s" % (OWNER, REPO, BRANCH))
        print("HEAD:", ref.get("object", {}).get("sha"))
        return 0

    # 1. 打包
    z = build_zip()
    size = os.path.getsize(z)
    print("zip:", size, "bytes")

    # 2. 当前 HEAD
    st, ref = call(token, "GET", "/repos/%s/%s/git/ref/heads/%s" % (OWNER, REPO, BRANCH))
    head = ref["object"]["sha"]
    st, commit = call(token, "GET", "/repos/%s/%s/git/commits/%s" % (OWNER, REPO, head))
    base_tree = commit["tree"]["sha"]
    print("base:", head[:10], "tree:", base_tree[:10])

    # 3. 建 blob
    tree = []
    for rel in FILES:
        local = os.path.join(ROOT, rel)
        data = open(local, "rb").read()
        st, blob = call(token, "POST", "/repos/%s/%s/git/blobs" % (OWNER, REPO), {
            "content": base64.b64encode(data).decode(),
            "encoding": "base64",
        })
        if st not in (200, 201):
            print("blob 失败", rel, st, blob.get("message"))
            return 2
        tree.append({"path": PROJECT + "/" + rel, "mode": "100644", "type": "blob", "sha": blob["sha"]})
        print("  blob %-38s %8d" % (rel, len(data)))

    zip_bytes = open(z, "rb").read()
    st, blob = call(token, "POST", "/repos/%s/%s/git/blobs" % (OWNER, REPO), {
        "content": base64.b64encode(zip_bytes).decode(),
        "encoding": "base64",
    })
    if st not in (200, 201):
        print("zip blob 失败", st, blob.get("message"))
        return 2
    tree.append({"path": "dist/NetRadio.zip", "mode": "100644", "type": "blob", "sha": blob["sha"]})
    print("  blob %-38s %8d" % ("dist/NetRadio.zip", len(zip_bytes)))

    # 4. tree + commit + 移动分支
    st, new_tree = call(token, "POST", "/repos/%s/%s/git/trees" % (OWNER, REPO), {
        "base_tree": base_tree, "tree": tree,
    })
    if st not in (200, 201):
        print("tree 失败", st, new_tree.get("message"))
        return 2

    version = json.load(open(os.path.join(ROOT, "script.json")))["version"]
    st, new_commit = call(token, "POST", "/repos/%s/%s/git/commits" % (OWNER, REPO), {
        "message": "NetRadio %s: MapLibre globe, release zip, vinyl fix" % version,
        "tree": new_tree["sha"],
        "parents": [head],
    })
    if st not in (200, 201):
        print("commit 失败", st, new_commit.get("message"))
        return 2

    st, upd = call(token, "PATCH", "/repos/%s/%s/git/refs/heads/%s" % (OWNER, REPO, BRANCH), {
        "sha": new_commit["sha"], "force": False,
    })
    if st not in (200, 201):
        print("更新分支失败", st, upd.get("message"))
        return 2

    print("commit:", new_commit["sha"])
    print("url:", new_commit.get("html_url"))

    # 5. 校验
    st, f = call(token, "GET", "/repos/%s/%s/contents/%s/script.json?ref=%s" % (OWNER, REPO, PROJECT, BRANCH))
    if st == 200:
        txt = base64.b64decode(f["content"]).decode()
        print("remote script.json version:", json.loads(txt)["version"])
    st, f = call(token, "GET", "/repos/%s/%s/contents/dist/NetRadio.zip?ref=%s" % (OWNER, REPO, BRANCH))
    if st == 200:
        print("remote zip size:", f.get("size"))
    return 0


if __name__ == "__main__":
    sys.exit(main())

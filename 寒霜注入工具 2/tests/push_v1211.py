import os
import base64
import json
import urllib.request
import urllib.error
import subprocess

OWNER = "ckldy"
SRC = "/var/mobile/Library/Mobile Documents/iCloud~com~thomfang~Scripting/Documents/scripts/寒霜载入分析工具 2"
PUSH = "/var/mobile/Library/Mobile Documents/iCloud~com~thomfang~Scripting/Documents/scripting-repos/scripting-scripts-push"

# 1. 提取 token
def get_token():
    cmd = ["scripting-ts", "run", "-e", "import { Script } from 'scripting'; Script.exit(String(Keychain.get('isomorphic_git_token') || ''));"]
    p = subprocess.run(cmd, capture_output=True, text=True)
    for line in p.stdout.splitlines():
        if line.startswith("Script result:"):
            t = line.replace("Script result:", "").strip().strip('"')
            if t.startswith("Bearer "):
                t = t[7:].strip()
            return t
    raise RuntimeError("Cannot get token: " + p.stdout + p.stderr)

TOKEN = get_token()

def gh_req(method, url, data=None):
    req = urllib.request.Request(url, method=method)
    req.add_header("Authorization", f"token {TOKEN}")
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("User-Agent", "Hanshuang-Pusher-Py/1.2.11")
    body_bytes = None
    if data is not None:
        req.add_header("Content-Type", "application/json")
        body_bytes = json.dumps(data).encode("utf-8")
    try:
        with urllib.request.urlopen(req, data=body_bytes) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err = e.read().decode("utf-8")
        raise RuntimeError(f"{method} {url} -> {e.code}: {err}")

def push_repo(repo, message, file_specs, tag=None, tag_msg=None):
    base = f"https://api.github.com/repos/{OWNER}/{repo}"
    ref = gh_req("GET", f"{base}/git/ref/heads/main")
    parent = ref["object"]["sha"]
    parent_commit = gh_req("GET", f"{base}/git/commits/{parent}")
    base_tree = parent_commit["tree"]["sha"]

    tree_items = []
    for local_path, repo_path in file_specs:
        if not os.path.exists(local_path):
            print(f"[skip missing] {local_path}")
            continue
        with open(local_path, "rb") as f:
            content = f.read()
        b64 = base64.b64encode(content).decode("utf-8")
        blob = gh_req("POST", f"{base}/git/blobs", {"content": b64, "encoding": "base64"})
        tree_items.append({
            "path": repo_path,
            "mode": "100644",
            "type": "blob",
            "sha": blob["sha"]
        })
        print(f"[{repo}] blob created: {repo_path} ({len(content)} B)")

    new_tree = gh_req("POST", f"{base}/git/trees", {"base_tree": base_tree, "tree": tree_items})
    new_commit = gh_req("POST", f"{base}/git/commits", {
        "message": message,
        "tree": new_tree["sha"],
        "parents": [parent]
    })
    gh_req("PATCH", f"{base}/git/refs/heads/main", {"sha": new_commit["sha"], "force": False})
    print(f"[{repo}] HEAD updated to {new_commit['sha']}")

    tag_sha = None
    if tag:
        tag_obj = gh_req("POST", f"{base}/git/tags", {
            "tag": tag,
            "message": tag_msg or tag,
            "object": new_commit["sha"],
            "type": "commit",
            "tagger": {"name": "ckldy", "email": "ckldy@users.noreply.github.com", "date": "2026-12-01T00:10:00Z"}
        })
        gh_req("POST", f"{base}/git/refs", {"ref": f"refs/tags/{tag}", "sha": tag_obj["sha"]})
        tag_sha = tag_obj["sha"]
        print(f"[{repo}] tag {tag} created: {tag_sha}")

    return {"repo": repo, "commit": new_commit["sha"], "tag": tag_sha, "files_count": len(tree_items)}

def main():
    tests = [
        "test_tool_tag_variants.ts",
        "test_stream_guard.ts",
        "test_stream_leak.ts",
        "test_armor_loop.ts",
        "test_judge.ts",
        "live_gateway_leak_check.py",
        "restart_and_verify.py",
        "restart_and_verify.ts",
        "stage_release.py",
    ]

    # 1. 独立仓 ckldy/hanshuang-load-tool
    repo1_files = [
        (os.path.join(SRC, "server.ts"), "server.ts"),
        (os.path.join(SRC, "stream_engine.ts"), "stream_engine.ts"),
        (os.path.join(SRC, "index.tsx"), "index.tsx"),
        (os.path.join(SRC, "script.json"), "script.json"),
    ] + [(os.path.join(SRC, "tests", t), f"tests/{t}") for t in tests]

    res1 = push_repo(
        "hanshuang-load-tool",
        "chore: 升版至 v1.2.11——强化工具标记防泄漏、清洗备用引擎回退文本、容错单对象工具调用",
        repo1_files,
        tag="v1.2.11",
        tag_msg="v1.2.11: 增强工具标记防泄漏与备用引擎回退文本清洗"
    )
    print("Repo 1 result:", res1)

    # 2. 合集仓 ckldy/scripting-scripts
    repo2_files = [
        (os.path.join(PUSH, "寒霜载入分析工具 2", "server.ts"), "寒霜载入分析工具 2/server.ts"),
        (os.path.join(PUSH, "寒霜载入分析工具 2", "stream_engine.ts"), "寒霜载入分析工具 2/stream_engine.ts"),
        (os.path.join(PUSH, "寒霜载入分析工具 2", "index.tsx"), "寒霜载入分析工具 2/index.tsx"),
        (os.path.join(PUSH, "寒霜载入分析工具 2", "script.json"), "寒霜载入分析工具 2/script.json"),
        (os.path.join(PUSH, "dist", "寒霜载入分析工具 2.zip"), "dist/寒霜载入分析工具 2.zip"),
    ] + [(os.path.join(PUSH, "寒霜载入分析工具 2", "tests", t), f"寒霜载入分析工具 2/tests/{t}") for t in tests]

    res2 = push_repo(
        "scripting-scripts",
        "feat: 寒霜载入分析工具 2 v1.2.11 - 增强工具标记防泄漏与备用引擎回退文本清洗，重建 dist 安装包",
        repo2_files
    )
    print("Repo 2 result:", res2)

if __name__ == "__main__":
    main()

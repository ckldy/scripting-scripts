"""v1.2.10 归档：把源码/测试同步到推送仓暂存目录，并重建 dist zip。

只用临时文件 + os.replace，避免 iOS 上 open('w') 先截断再失败。
"""
import os
import shutil
import zipfile

SRC = "/var/mobile/Library/Mobile Documents/iCloud~com~thomfang~Scripting/Documents/scripts/寒霜注入工具 2"
PUSH_ROOT = "/var/mobile/Library/Mobile Documents/iCloud~com~thomfang~Scripting/Documents/scripting-repos/scripting-scripts-push"
STAGE = os.path.join(PUSH_ROOT, "寒霜注入工具 2")
DIST = os.path.join(PUSH_ROOT, "dist")
ZIP_PATH = os.path.join(DIST, "寒霜注入工具 2.zip")

TOP_FILES = ["script.json", "index.tsx", "server.ts", "stream_engine.ts", "README.md"]
DIRS = ["data", "docs", "prompts", "tests"]
SKIP_EXT = (".bak",)

os.makedirs(STAGE, exist_ok=True)
os.makedirs(DIST, exist_ok=True)

copied = []


def copy_one(src_path, dst_path):
    os.makedirs(os.path.dirname(dst_path), exist_ok=True)
    tmp = dst_path + ".tmp"
    with open(src_path, "rb") as f:
        payload = f.read()
    with open(tmp, "wb") as f:
        f.write(payload)
    os.replace(tmp, dst_path)
    copied.append((os.path.relpath(dst_path, STAGE), len(payload)))


for name in TOP_FILES:
    src_path = os.path.join(SRC, name)
    if os.path.isfile(src_path):
        copy_one(src_path, os.path.join(STAGE, name))

for d in DIRS:
    src_dir = os.path.join(SRC, d)
    if not os.path.isdir(src_dir):
        continue
    for root, _dirs, files in os.walk(src_dir):
        for fn in files:
            if fn.endswith(SKIP_EXT):
                continue
            src_path = os.path.join(root, fn)
            rel = os.path.relpath(src_path, SRC)
            copy_one(src_path, os.path.join(STAGE, rel))

# 重建 zip：只装安装所需的核心文件（与历次发布一致，不把 data/docs/prompts 塞进安装包）
ZIP_DIRS = []
entries = []
for name in TOP_FILES:
    if os.path.isfile(os.path.join(STAGE, name)):
        entries.append(name)
for d in ZIP_DIRS:
    base = os.path.join(STAGE, d)
    if not os.path.isdir(base):
        continue
    for root, _dirs, files in os.walk(base):
        for fn in files:
            if fn.endswith(SKIP_EXT):
                continue
            full = os.path.join(root, fn)
            entries.append(os.path.relpath(full, STAGE))

tmp_zip = ZIP_PATH + ".tmp"
with zipfile.ZipFile(tmp_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for rel in entries:
        zf.write(os.path.join(STAGE, rel), rel)
os.replace(tmp_zip, ZIP_PATH)

size = os.path.getsize(ZIP_PATH)
with zipfile.ZipFile(ZIP_PATH) as zf:
    names = zf.namelist()
    bad = zf.testzip()

print("staged_files=%d" % len(copied))
print("zip_bytes=%d entries=%d bad=%s" % (size, len(names), bad))
print("has_script_json=%s has_index=%s has_server=%s has_engine=%s" % (
    "script.json" in names, "index.tsx" in names, "server.ts" in names, "stream_engine.ts" in names))
print("top=" + ",".join(names[:8]))

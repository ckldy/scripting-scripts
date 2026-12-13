#!/usr/bin/env python3
"""把 tools/sync-radiocast.py 里的国家码表同步进 web/index.html。

前端 `web/index.html` 用两个静态常量决定国家侧栏：
  CONTINENT_COUNTRY_CODES —— 大洲 -> 国家码（决定侧栏分组与可见性）
  ISO2_ZH_COUNTRY_NAMES   —— 国家码 -> 中文名
本脚本按「原有顺序优先 + 新增码按字母排序」重建这两个常量，保持原有 UI 排序习惯。

用法：python3 tools/gen-country-map.py
"""

import importlib.util
import os
import re
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(HERE)
SYNC = os.path.join(HERE, "sync-radiocast.py")
INDEX = os.path.join(PROJECT, "web", "index.html")

# 前端里原有国家码的展示顺序（新增码会追加在各自大洲末尾）
ORIGINAL_ORDER = {
    "africa": "za ng eg ke et gh tz ug dz ma",
    "asia": "cn hk mo tw jp kr in id sa ir tr pk th vn my sg ph",
    "europe": "gb de fr ru it es nl pl ua se no ch at be ie fi",
    "north-america": "us ca",
    "central-america-caribbean": "mx cu do gt cr pa hn jm",
    "south-america": "br ar co cl pe ve ec uy",
    "oceania": "au nz fj",
    "antarctica": "aq",
}
CONTINENT_KEYS = ["africa", "asia", "europe", "north-america",
                  "central-america-caribbean", "south-america",
                  "oceania", "antarctica"]
ORIGINAL_ZH = ("cn hk tw mo us gb jp kr fr de ca au nl it es ru br in sg th my id "
               "mx ch se no fi dk be at za ng eg ke et gh tz ug dz ma sa ir tr pk vn "
               "ph ar co cl pe ve ec uy nz fj do gt cr pa hn jm cu aq").split()


def load_sync_module():
    spec = importlib.util.spec_from_file_location("sync_radiocast", SYNC)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def build_continent_block(continent_of):
    lines = ["    const CONTINENT_COUNTRY_CODES = {"]
    for idx, key in enumerate(CONTINENT_KEYS):
        head = ORIGINAL_ORDER[key].split()
        rest = sorted(code for code in continent_of.get(key, []) if code not in head)
        codes = head + rest
        quoted = ",".join("'%s'" % code for code in codes)
        name = "'%s'" % key if "-" in key else key
        tail = "," if idx < len(CONTINENT_KEYS) - 1 else ""
        lines.append("      %s: [%s]%s" % (name, quoted, tail))
    lines.append("    };")
    return "\n".join(lines)


def build_iso_block(country_zh):
    others = sorted(code for code in country_zh if code not in ORIGINAL_ZH)
    codes = ORIGINAL_ZH + others
    body = ", ".join("%s:'%s'" % (code, country_zh[code]) for code in codes)
    return "    const ISO2_ZH_COUNTRY_NAMES = { %s };" % body


def main():
    sync = load_sync_module()
    with open(INDEX, "r", encoding="utf-8") as fh:
        html = fh.read()

    cont_block = build_continent_block(sync.CONTINENT_OF)
    iso_block = build_iso_block(sync.COUNTRY_ZH)

    html, n_cont = re.subn(r"    const CONTINENT_COUNTRY_CODES = \{.*?\n    \};",
                           lambda _m: cont_block, html, count=1, flags=re.S)
    html, n_iso = re.subn(r"    const ISO2_ZH_COUNTRY_NAMES = \{.*?\};",
                          lambda _m: iso_block, html, count=1, flags=re.S)
    if n_cont != 1 or n_iso != 1:
        raise SystemExit("常量块定位失败：continent=%d iso=%d" % (n_cont, n_iso))

    fd, tmp = tempfile.mkstemp(dir=PROJECT, suffix=".html")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(html)
        os.replace(tmp, INDEX)
        os.chmod(INDEX, 0o644)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)

    total = sum(len(v) for v in sync.CONTINENT_OF.values())
    print("已更新 %s：大洲映射 %d 个国家码，中文名 %d 个" % (INDEX, total, len(sync.COUNTRY_ZH)))


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""web/index.html 静态自检：CSS 变量覆盖、括号平衡、DOM id 引用、内联脚本语法。

用法：python3 tools/lint-web.py
退出码 0 表示全部通过；失败时打印具体项。
"""

import re
import sys

INDEX = "web/index.html"


def main():
    with open(INDEX, encoding="utf-8") as fh:
        html = fh.read()

    styles = re.findall(r"<style[^>]*>(.*?)</style>", html, re.S)
    blocks = re.findall(r"<script([^>]*)>(.*?)</script>", html, re.S)
    # 内联数据块（type=application/json）不算可执行脚本
    scripts = [body for attrs, body in blocks if "application/json" not in attrs and "src=" not in attrs]
    if len(styles) != 1:
        print("FAIL 样式块数量异常：%d" % len(styles))
        return 1
    if len(scripts) != 1:
        print("FAIL 内联脚本数量异常：%d" % len(scripts))
        return 1

    css = styles[0]
    failures = []

    if css.count("{") != css.count("}"):
        failures.append("CSS 花括号不平衡：{ %d / } %d" % (css.count("{"), css.count("}")))

    used = set(re.findall(r"var\((--[A-Za-z0-9_-]+)", css))
    defined = set(re.findall(r"(--[A-Za-z0-9_-]+)\s*:", css))
    missing = sorted(used - defined)
    if missing:
        failures.append("未定义的 CSS 变量：%s" % missing)

    ids = set(re.findall(r'id="([A-Za-z0-9_]+)"', html))
    refs = set(re.findall(r"getElementById\('([A-Za-z0-9_]+)'\)", html))
    dangling = sorted(r for r in refs if r not in ids)
    if dangling:
        failures.append("JS 引用了不存在的 id：%s" % dangling)

    # 关键广播接口仍在
    for fn in ["__setStations", "__appendStations", "__onNativePlaybackState", "__syncSystemVolume"]:
        if fn not in html:
            failures.append("缺少前端回调：%s" % fn)

    with open(".tmp-lint.js", "w", encoding="utf-8") as fh:
        fh.write(scripts[0])

    print("CSS 变量 %d 个（使用 %d）｜id %d 个｜脚本 %d 字符" % (len(defined), len(used), len(ids), len(scripts[0])))
    if failures:
        for f in failures:
            print("FAIL", f)
        return 1
    print("OK 静态检查通过（脚本语法请再跑 node 校验 .tmp-lint.js）")
    return 0


if __name__ == "__main__":
    sys.exit(main())

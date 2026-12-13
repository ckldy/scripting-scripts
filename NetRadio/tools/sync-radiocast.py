#!/usr/bin/env python3
"""同步 https://radiocast.co 的电台清单到本项目 stations.json。

radiocast.co 的目录完全来自 radio-browser.info：
  GET /json/stations/search?offset=&limit=&hidebroken=true&has_geo_info=true
      &order=clickcount&reverse=true
分批 limit 500/1000/1500/2000/2500/3000，累计上限 10000；另外内有 2 个精选台
（Radio Meuh、Nordic Chillout Indie Radio）写死在前端 bundle 里，这里一并收录。

用法：
  python3 tools/sync-radiocast.py                 # 全量（上限 10000）合并进 stations.json
  python3 tools/sync-radiocast.py --limit 1200    # 只取榜单前 1200 条候选
  python3 tools/sync-radiocast.py --dry-run       # 只统计，不写文件
  python3 tools/sync-radiocast.py --codes-json    # 额外输出新增国家码，便于扩展前端映射

只往 stations.json 的 channels 数组尾部追加，已有条目原样保留。
"""

import argparse
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(HERE)
STATIONS_PATH = os.path.join(PROJECT, "stations.json")

UA = "radiocast/2.0"
SERVERS = [
    "https://de2.api.radio-browser.info",
    "https://de1.api.radio-browser.info",
    "https://nl1.api.radio-browser.info",
    "https://fr1.api.radio-browser.info",
]
# 与 radiocast.co 完全一致的批量大小
BATCH_LIMITS = [500, 1000, 1500, 2000, 2500, 3000]
MAX_TOTAL = 10000
TAG_LIMIT = 6

# radiocast 前端 bundle 里写死（不在 radio-browser 榜单里）的精选台
FEATURED = [
    {
        "name": "Radio Meuh",
        "url_resolved": "https://radiomeuh.ice.infomaniak.ch/radiomeuh-128.mp3",
        "homepage": "https://www.radiomeuh.com/",
        "favicon": "https://www.radiomeuh.com/apple-icon-120x120.png",
        "country": "France",
        "countrycode": "FR",
        "state": "",
        "city": "La Clusaz",
        "stationuuid": "radiomeuh-fr",
        "tags": "electronic,funk,music",
        "codec": "MP3",
        "bitrate": 128,
        "clickcount": 0,
    },
    {
        "name": "Nordic Chillout Indie Radio",
        "url_resolved": "https://play.radioking.io/nordic-chillout-indie/835763",
        "homepage": "https://www.nordichilloutradio.com/",
        "favicon": "https://nordichilloutradio.com/wp-content/themes/nordichillout/media/apple-touch-icon.png",
        "country": "Latvia",
        "countrycode": "LV",
        "state": "Riga",
        "city": "Riga",
        "stationuuid": "nordic-chillout-indie-lv",
        "tags": "indie,chillout,alternative",
        "codec": "MP3",
        "bitrate": 128,
        "clickcount": 0,
    },
]

# ISO 3166-1 alpha-2 -> 中文国家/地区名
COUNTRY_ZH = {
    "ad": "安道尔", "ae": "阿联酋", "af": "阿富汗", "ag": "安提瓜和巴布达", "ai": "安圭拉",
    "al": "阿尔巴尼亚", "am": "亚美尼亚", "ao": "安哥拉", "aq": "南极洲", "ar": "阿根廷",
    "as": "美属萨摩亚", "at": "奥地利", "au": "澳大利亚", "aw": "阿鲁巴", "az": "阿塞拜疆",
    "ba": "波黑", "bb": "巴巴多斯", "bd": "孟加拉国", "be": "比利时", "bf": "布基纳法索",
    "bg": "保加利亚", "bh": "巴林", "bi": "布隆迪", "bj": "贝宁", "bl": "圣巴泰勒米",
    "bm": "百慕大", "bn": "文莱", "bo": "玻利维亚", "bq": "荷兰加勒比", "br": "巴西",
    "bs": "巴哈马", "bt": "不丹", "bw": "博茨瓦纳", "by": "白俄罗斯", "bz": "伯利兹",
    "ca": "加拿大", "cc": "科科斯群岛", "cd": "刚果（金）", "cf": "中非", "cg": "刚果（布）",
    "ch": "瑞士", "ci": "科特迪瓦", "ck": "库克群岛", "cl": "智利", "cm": "喀麦隆",
    "cn": "中国", "co": "哥伦比亚", "cr": "哥斯达黎加", "cu": "古巴", "cv": "佛得角",
    "cw": "库拉索", "cx": "圣诞岛", "cy": "塞浦路斯", "cz": "捷克", "de": "德国",
    "dj": "吉布提", "dk": "丹麦", "dm": "多米尼克", "do": "多米尼加", "dz": "阿尔及利亚",
    "ec": "厄瓜多尔", "ee": "爱沙尼亚", "eg": "埃及", "eh": "西撒哈拉", "er": "厄立特里亚",
    "es": "西班牙", "et": "埃塞俄比亚", "fi": "芬兰", "fj": "斐济", "fk": "福克兰群岛",
    "fm": "密克罗尼西亚", "fo": "法罗群岛", "fr": "法国", "ga": "加蓬", "gb": "英国",
    "gd": "格林纳达", "ge": "格鲁吉亚", "gf": "法属圭亚那", "gg": "根西", "gh": "加纳",
    "gi": "直布罗陀", "gl": "格陵兰", "gm": "冈比亚", "gn": "几内亚", "gp": "瓜德罗普",
    "gq": "赤道几内亚", "gr": "希腊", "gt": "危地马拉", "gu": "关岛", "gw": "几内亚比绍",
    "gy": "圭亚那", "hk": "香港", "hn": "洪都拉斯", "hr": "克罗地亚", "ht": "海地",
    "hu": "匈牙利", "id": "印度尼西亚", "ie": "爱尔兰", "il": "以色列", "im": "马恩岛",
    "in": "印度", "io": "英属印度洋领地", "iq": "伊拉克", "ir": "伊朗", "is": "冰岛",
    "it": "意大利", "je": "泽西", "jm": "牙买加", "jo": "约旦", "jp": "日本",
    "ke": "肯尼亚", "kg": "吉尔吉斯斯坦", "kh": "柬埔寨", "ki": "基里巴斯", "km": "科摩罗",
    "kn": "圣基茨和尼维斯", "kp": "朝鲜", "kr": "韩国", "kw": "科威特", "ky": "开曼群岛",
    "kz": "哈萨克斯坦", "la": "老挝", "lb": "黎巴嫩", "lc": "圣卢西亚", "li": "列支敦士登",
    "lk": "斯里兰卡", "lr": "利比里亚", "ls": "莱索托", "lt": "立陶宛", "lu": "卢森堡",
    "lv": "拉脱维亚", "ly": "利比亚", "ma": "摩洛哥", "mc": "摩纳哥", "md": "摩尔多瓦",
    "me": "黑山", "mf": "法属圣马丁", "mg": "马达加斯加", "mh": "马绍尔群岛", "mk": "北马其顿",
    "ml": "马里", "mm": "缅甸", "mn": "蒙古", "mo": "澳门", "mp": "北马里亚纳群岛",
    "mq": "马提尼克", "mr": "毛里塔尼亚", "ms": "蒙特塞拉特", "mt": "马耳他", "mu": "毛里求斯",
    "mv": "马尔代夫", "mw": "马拉维", "mx": "墨西哥", "my": "马来西亚", "mz": "莫桑比克",
    "na": "纳米比亚", "nc": "新喀里多尼亚", "ne": "尼日尔", "nf": "诺福克岛", "ng": "尼日利亚",
    "ni": "尼加拉瓜", "nl": "荷兰", "no": "挪威", "np": "尼泊尔", "nr": "瑙鲁",
    "nu": "纽埃", "nz": "新西兰", "om": "阿曼", "pa": "巴拿马", "pe": "秘鲁",
    "pf": "法属波利尼西亚", "pg": "巴布亚新几内亚", "ph": "菲律宾", "pk": "巴基斯坦", "pl": "波兰",
    "pm": "圣皮埃尔和密克隆", "pn": "皮特凯恩群岛", "pr": "波多黎各", "ps": "巴勒斯坦", "pt": "葡萄牙",
    "pw": "帕劳", "py": "巴拉圭", "qa": "卡塔尔", "re": "留尼汪", "ro": "罗马尼亚",
    "rs": "塞尔维亚", "ru": "俄罗斯", "rw": "卢旺达", "sa": "沙特阿拉伯", "sb": "所罗门群岛",
    "sc": "塞舌尔", "sd": "苏丹", "se": "瑞典", "sg": "新加坡", "sh": "圣赫勒拿",
    "si": "斯洛文尼亚", "sk": "斯洛伐克", "sl": "塞拉利昂", "sm": "圣马力诺", "sn": "塞内加尔",
    "so": "索马里", "sr": "苏里南", "ss": "南苏丹", "st": "圣多美和普林西比", "sv": "萨尔瓦多",
    "sx": "荷属圣马丁", "sy": "叙利亚", "sz": "斯威士兰", "tc": "特克斯和凯科斯群岛", "td": "乍得",
    "tg": "多哥", "th": "泰国", "tj": "塔吉克斯坦", "tk": "托克劳", "tl": "东帝汶", "tf": "法属南部领地",
    "tm": "土库曼斯坦", "tn": "突尼斯", "to": "汤加", "tr": "土耳其", "tt": "特立尼达和多巴哥",
    "tv": "图瓦卢", "tw": "台湾", "tz": "坦桑尼亚", "ua": "乌克兰", "ug": "乌干达",
    "us": "美国", "uy": "乌拉圭", "uz": "乌兹别克斯坦", "um": "美国本土外小岛屿", "va": "梵蒂冈", "vc": "圣文森特和格林纳丁斯",
    "ve": "委内瑞拉", "vg": "英属维尔京群岛", "vi": "美属维尔京群岛", "vn": "越南", "vu": "瓦努阿图",
    "wf": "瓦利斯和富图纳", "ws": "萨摩亚", "xk": "科索沃", "ye": "也门", "yt": "马约特", "za": "南非",
    "zm": "赞比亚", "zw": "津巴布韦",
}

# 大洲归属：仅用于给新增国家码一个默认值，前端另有静态映射
CONTINENT_OF = {
    "africa": "dz ao bj bw bf bi cm cv cf td km cd cg ci dj eg gq er sz et ga gm gh gn gw ke ls lr ly mg mw ml mr mu ma mz na ne ng re rw sh st sn sc sl so za ss sd tz tg tn ug eh zm zw".split(),
    "asia": "af am az bh bd bt bn kh cn cx cc cy ge hk in id ir iq il jp jo kz kp kr kw kg la lb mo my mv mn mm np om pk ps ph qa sa sg lk sy tw tj th tl tr tm ae uz vn ye".split(),
    "europe": "al ad at by be ba bg hr cz dk ee fi fr de gi gr gg hu is ie im it je li lt lu lv mk mt md mc me nl no pl pt ro ru sm rs sk si es se ch ua gb va fo xk".split(),
    "north-america": "us ca bm gl pm um".split(),
    "central-america-caribbean": "mx bz cr sv gt hn ni pa ag ai aw bs bb bq cu cw dm do gd gp ht jm mq ms pr kn ky lc mf vc sx tt tc vg vi".split(),
    "south-america": "ar bo br cl co ec fk gf gy py pe sr uy ve".split(),
    "oceania": "au nz fj as ck gu fm ki mh mp nc nr nu nf pw pg pn pf ws sb tk to tv vu wf".split(),
    "antarctica": ["aq", "tf"],
}


def country_of(code):
    for cont, codes in CONTINENT_OF.items():
        if code in codes:
            return cont
    return ""


def fetch_json(url, retries=3, timeout=60):
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8", "replace"))
        except Exception as exc:  # noqa: BLE001 - 重试后统一抛出
            last_err = exc
            time.sleep(1.5 * (attempt + 1))
    raise last_err


def search(server, offset, limit):
    url = (
        "%s/json/stations/search?offset=%d&limit=%d&hidebroken=true"
        "&has_geo_info=true&order=clickcount&reverse=true" % (server, offset, limit)
    )
    return fetch_json(url)


def collect(limit):
    """按 radiocast 的分批策略抓取，最多 limit 条（默认 10000）。"""
    rows = []
    seen_uuids = set()
    server_idx = 0
    offset = 0
    for batch in BATCH_LIMITS:
        if len(rows) >= limit:
            break
        size = min(batch, limit - len(rows))
        data = None
        for _ in range(len(SERVERS)):
            server = SERVERS[server_idx % len(SERVERS)]
            try:
                data = search(server, offset, size)
                if data:
                    break
            except Exception as exc:  # noqa: BLE001 - 换服务器重试
                print("  ! %s 失败：%s" % (server, exc), file=sys.stderr)
                server_idx += 1
        if not data:
            print("  ! offset=%d 全部服务器失败，停止抓取" % offset, file=sys.stderr)
            break
        for item in data:
            uuid = item.get("stationuuid")
            if uuid and uuid in seen_uuids:
                continue
            if uuid:
                seen_uuids.add(uuid)
            rows.append(item)
        offset += len(data)
        print("  · 批次 limit=%d 取回 %d 条，累计 %d" % (size, len(data), len(rows)))
        if len(data) < size:
            break
    return rows


def norm_url(url):
    return (url or "").strip().rstrip("/").lower()


def norm_name(name):
    return " ".join((name or "").split()).lower()


def normalize(raw):
    """转成本项目 stations.json 的字段结构（字段裁剪以控制文件体积）。"""
    url = (raw.get("url_resolved") or raw.get("url") or "").strip()
    if not url:
        return None
    code = (raw.get("countrycode") or "").strip().lower()
    if not code:
        return None
    name = " ".join(str(raw.get("name") or "").split()) or "未命名电台"
    tags = [t.strip() for t in str(raw.get("tags") or "").split(",") if t.strip()]
    tags = tags[:TAG_LIMIT]
    genre = "|".join(tags)
    is_hls = 1 if (raw.get("hls") in (1, True) or ".m3u8" in url.lower()) else 0

    # 只保留 UI 与播放真正用到的字段（title / largeimage / homepage 都是冗余拷贝，
    # 全量 1 万条时能省下上百万字节）
    item = {
        "stationuuid": str(raw.get("stationuuid") or "u:" + url[:120]),
        "name": name,
        "country": COUNTRY_ZH.get(code) or str(raw.get("country") or code.upper()),
        "countrycode": code,
        "url_resolved": url,
        "bitrate": int(raw.get("bitrate") or 0),
        "codec": str(raw.get("codec") or "").strip() or "UNKNOWN",
        "hls": is_hls,
        "genre": genre,
        "popularity": int(raw.get("clickcount") or raw.get("votes") or 0),
        "source": "radiocast",
    }
    favicon = str(raw.get("favicon") or "").strip()
    if favicon:
        item["image"] = favicon
    # 地图坐标：radio-browser 的 has_geo_info=true 会带 geo_lat/geo_long
    try:
        lat = float(raw.get("geo_lat"))
        lng = float(raw.get("geo_long"))
        if -90 <= lat <= 90 and -180 <= lng <= 180 and not (lat == 0 and lng == 0):
            item["lat"] = round(lat, 3)
            item["lng"] = round(lng, 3)
    except (TypeError, ValueError):
        pass
    return item


def load_stations():
    with open(STATIONS_PATH, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    if isinstance(data, list):
        data = {"channels": data}
    # 统一小写国家码：前端国家侧栏用小写 code 匹配，历史数据里大写的那批会漏出侧栏
    for item in data.get("channels") or []:
        code = str(item.get("countrycode") or "").strip()
        if len(code) == 2:
            item["countrycode"] = code.lower()
        zh = COUNTRY_ZH.get(code.lower())
        if zh:
            current = str(item.get("country") or "").strip()
            # 只补空值或纯英文名（如 "Kosovo" / "The United States ..."），不动已有中文名
            if not current or not re.search(r"[\u4e00-\u9fff]", current):
                item["country"] = zh
    return data


def write_stations(data):
    """原子写入，避免 iOS 上直接覆盖写坏文件。"""
    payload = json.dumps(data, ensure_ascii=False, indent=2)
    fd, tmp = tempfile.mkstemp(prefix=".stations.", suffix=".json", dir=PROJECT)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
        os.replace(tmp, STATIONS_PATH)
        os.chmod(STATIONS_PATH, 0o644)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    return len(payload.encode("utf-8"))


def main():
    parser = argparse.ArgumentParser(description="同步 radiocast.co 电台清单到 stations.json")
    parser.add_argument("--limit", type=int, default=MAX_TOTAL, help="抓取上限（默认 10000，即全量）")
    parser.add_argument("--dry-run", action="store_true", help="只统计，不写入文件")
    parser.add_argument("--codes-json", action="store_true", help="输出新增国家码 JSON")
    parser.add_argument("--min-bitrate", type=int, default=0, help="低于该码率的台跳过（默认 0）")
    parser.add_argument("--normalize-only", action="store_true", help="只把现有数据的国家码统一小写，不联网")
    parser.add_argument("--update-geo", action="store_true", help="只回填已有条目的经纬度（地图用），不新增电台")
    args = parser.parse_args()

    data = load_stations()
    channels = data.get("channels") or []

    if args.normalize_only:
        size = write_stations(data)
        print("已统一国家码小写：%d 条，%.2f MB" % (len(channels), size / 1048576.0))
        return

    if args.update_geo:
        print("回填经纬度：现有 %d 条，开始拉取榜单……" % len(channels))
        rows = collect(args.limit)
        by_uuid = {str(c.get("stationuuid") or ""): c for c in channels}
        by_url = {norm_url(c.get("url_resolved")): c for c in channels}
        filled = 0
        for raw in rows:
            item = normalize(raw)
            if not item or "lat" not in item:
                continue
            target = by_uuid.get(item["stationuuid"]) or by_url.get(norm_url(item["url_resolved"]))
            if not target or ("lat" in target and "lng" in target):
                continue
            target["lat"] = item["lat"]
            target["lng"] = item["lng"]
            filled += 1
        have = sum(1 for c in channels if "lat" in c)
        size = write_stations(data)
        print("回填完成：本次新增 %d 条坐标，共 %d/%d 条有坐标，%.2f MB" % (filled, have, len(channels), size / 1048576.0))
        return
    existing_urls = {norm_url(c.get("url_resolved")) for c in channels}
    existing_names = {norm_name(c.get("name")) for c in channels}
    existing_uuid = {str(c.get("stationuuid") or "") for c in channels}

    print("本地现有 %d 条，开始抓取 radiocast 榜单（上限 %d）…" % (len(channels), args.limit))
    rows = collect(args.limit)
    rows.extend(FEATURED)
    print("抓取完成：%d 条，开始规范化与去重…" % len(rows))

    added = []
    new_codes = set()
    for raw in rows:
        item = normalize(raw)
        if not item:
            continue
        url = norm_url(item["url_resolved"])
        name = norm_name(item["name"])
        if url in existing_urls or item["stationuuid"] in existing_uuid:
            continue
        if name in existing_names:
            continue
        if args.min_bitrate and item["bitrate"] < args.min_bitrate:
            continue
        existing_urls.add(url)
        existing_names.add(name)
        existing_uuid.add(item["stationuuid"])
        new_codes.add(item["countrycode"])
        added.append(item)

    merged = channels + added
    print("可新增 %d 条，合并后总计 %d 条" % (len(added), len(merged)))

    if args.codes_json:
        codes = sorted(new_codes)
        print(json.dumps({"codes": codes, "continent": {c: country_of(c) for c in codes}}, ensure_ascii=False))

    if args.dry_run:
        est = len(json.dumps({"channels": merged}, ensure_ascii=False, indent=2).encode("utf-8"))
        print("dry-run：未写入，预估 stations.json ≈ %.2f MB" % (est / 1048576.0))
        return

    if not added:
        print("没有新增内容，stations.json 保持不变")
        return

    data["channels"] = merged
    size = write_stations(data)
    print("已写入 stations.json：%d 条，%.2f MB" % (len(merged), size / 1048576.0))


if __name__ == "__main__":
    main()

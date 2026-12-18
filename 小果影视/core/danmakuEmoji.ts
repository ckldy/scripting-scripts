/**
 * 红果弹幕表情映射（移植自上游 lib/danmaku_emoji.dart）。
 * Scripting 原生弹幕仅支持文本，因此把 [表情名] 转换为对应的 Unicode emoji 字符。
 */
const DANMAKU_EMOJI_CODEPOINTS: Record<string, string> = {
  "爽": "1f60c",
  "偷笑": "1f60f",
  "没看够": "1f97a",
  "笑": "1f604",
  "笑哭": "1f602",
  "尬笑": "1f605",
  "奸笑": "1f63c",
  "捂脸": "1f926",
  "爱慕": "1f60d",
  "飞吻": "1f618",
  "鼓掌": "1f44f",
  "赞": "1f44d",
  "送花": "1f490",
  "震惊": "1f631",
  "思考": "1f914",
  "抓狂": "1f62b",
  "怒": "1f620",
  "害羞": "1f60a",
  "哭": "1f622",
  "快哭了": "1f979",
  "求爆更": "1f64f",
  "OK": "1f44c",
  "什么": "2753",
  "流泪": "1f62d",
  "大笑": "1f606",
  "微笑": "1f642",
  "坏笑": "1f608",
  "白眼": "1f644",
  "疑问": "2754",
  "闭嘴": "1f910",
  "色": "1f61b",
  "调皮": "1f61c",
  "难过": "1f614",
  "馋": "1f924",
  "晕": "1f635",
  "流汗": "1f613",
  "生病": "1f912",
  "睡着": "1f634",
  "狗头": "1f436",
  "比心": "1f91f",
  "火": "1f525",
  "加油": "1f4aa",
  "抱抱": "1f917",
  "吃瓜": "1f349",
  "无语": "1f611",
  "666": "1f44c",
  "爱心": "2764-fe0f",
  "拳头": "1f44a",
  "狂笑": "1f923",
  "惊喜": "1f929",
  "送心": "1faf6",
  "舔屏": "1f60b",
  "撇嘴": "1f612",
  "探究": "1f9d0",
  "酷": "1f60e",
  "惊呆": "1f632",
  "敬礼": "1fae1",
  "顶帖": "1f199",
  "懂了": "1f913",
  "你细品": "1f375",
  "做鬼脸": "1f92a",
  "石化": "1f5ff",
  "恐惧": "1f628",
  "委屈": "1f625",
  "重拳出击": "1f94a",
  "学会了": "1f4dd",
  "码住": "1f4cc",
  "饱了": "1f970",
  "注意": "2757",
  "吐": "1f92e",
  "翻白眼": "1f644",
  "盯": "1f440",
  "跪了": "1f647",
  "马上有福": "1f9e7",
  "KISS": "1f48b",
  "泪目": "1f979",
  "赶稿中": "270d-fe0f",
  "强": "1f44d",
  "点赞": "1f44d",
  "感动": "1f979",
  "伤心": "1f494",
  "虐死我了": "1f629",
  "嗑瓜子": "1f37f",
  "裂开": "1f92f",
  "发呆": "1f636",
  "发怒": "1f621",
  "呲牙": "1f601",
  "憨笑": "1f603",
  "抠鼻": "1f928",
  "得意": "1f60f",
  "大哭": "1f62d",
  "泪奔": "1f62d",
  "泣不成声": "1f62d",
  "哭哭": "1f622",
  "可怜": "1f97a",
  "求求了": "1f97a",
  "星星眼": "1f929",
  "惊恐": "1f631",
  "擦汗": "1f613",
  "困": "1f62a",
  "哈欠": "1f971",
  "睡": "1f634",
  "嘘": "1f92b",
  "吐舌": "1f61b",
  "鄙视": "1f612",
  "斜眼": "1f612",
  "阴险": "1f60f",
  "冷漠": "1f610",
  "皱眉": "1f626",
  "衰": "1f629",
  "懵": "1f635-200d-1f4ab",
  "热化了": "1fae0",
  "叹气": "1f62e-200d-1f4a8",
  "机智": "1f4a1",
  "灵机一动": "1f4a1",
  "黑脸": "1f624",
  "暗中观察": "1f440",
  "吐血": "1f92e",
  "钱": "1f911",
  "心碎": "1f494",
  "打脸": "1f926",
  "不看": "1f648",
  "再见": "1f44b",
  "拜拜": "1f44b",
  "摊手": "1f937",
  "举手": "1f64b",
  "耶": "270c-fe0f",
  "胜利": "270c-fe0f",
  "握手": "1f91d",
  "抱拳": "1f64f",
  "给跪了": "1f647",
  "求抱抱": "1f917",
  "抱抱你": "1f917",
  "弱": "1f44e",
  "打call": "1f44f",
  "小鼓掌": "1f44f",
  "一起加油": "1f4aa",
  "玫瑰": "1f339",
  "心": "2764-fe0f",
  "亲亲": "1f618",
  "吻": "1f48b",
  "kiss": "1f48b",
  "ok": "1f44c",
  "菜刀": "1f52a",
  "炸弹": "1f4a3",
  "干杯": "1f37b",
  "庆祝": "1f389",
  "撒花": "1f389",
  "烟花": "1f386",
  "礼物": "1f381",
  "蛋糕": "1f382",
  "红包": "1f9e7",
  "西瓜": "1f349",
  "吃瓜群众": "1f349",
  "猪头": "1f437",
  "二哈": "1f436",
  "柴犬": "1f436",
  "doge": "1f436",
}

const DANMAKU_EMOJI_PATTERN = /\[([^\[\]\s]{1,8})\]/g

function codepointToChar(codepoint: string): string | null {
  const parts = codepoint.split("-").map((part) => parseInt(part, 16))
  if (parts.length === 0 || parts.some((n) => !Number.isFinite(n) || n <= 0 || n > 0x10ffff)) return null
  try {
    return String.fromCodePoint(...parts)
  } catch {
    return null
  }
}

const EMOJI_CHAR_CACHE = new Map<string, string | null>()

/** 表情名 → Unicode emoji 字符；未收录返回 null */
export function danmakuEmojiChar(name: string): string | null {
  if (EMOJI_CHAR_CACHE.has(name)) return EMOJI_CHAR_CACHE.get(name) ?? null
  const codepoint = DANMAKU_EMOJI_CODEPOINTS[name]
  const char = codepoint ? codepointToChar(codepoint) : null
  EMOJI_CHAR_CACHE.set(name, char)
  return char
}

/** 是否包含可识别的弹幕表情标记 */
export function hasDanmakuEmoji(text: string): boolean {
  if (!text || !text.includes("[")) return false
  DANMAKU_EMOJI_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = DANMAKU_EMOJI_PATTERN.exec(text)) !== null) {
    if (DANMAKU_EMOJI_CODEPOINTS[match[1]] !== undefined) return true
  }
  return false
}

/** 把 [表情名] 替换为对应 Unicode emoji；未收录的标记保持原样 */
export function replaceDanmakuEmoji(text: string): string {
  if (!text || !text.includes("[")) return text
  DANMAKU_EMOJI_PATTERN.lastIndex = 0
  return text.replace(DANMAKU_EMOJI_PATTERN, (whole, name: string) => {
    const char = danmakuEmojiChar(name)
    return char ?? whole
  })
}

export function danmakuEmojiCount(): number {
  return Object.keys(DANMAKU_EMOJI_CODEPOINTS).length
}

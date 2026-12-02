import { Script } from "scripting";
import { parseToolCalls, stripToolMarkup, StreamToolFilter, looksLikeToolCall } from "../server";

const RAW_SAMPLE = `当前进度：98%｜已完成：**FUSE 挂载成功**——宿主机上已能看到「115 网盘、天翼云盘、夸克网盘」目录，\`mount\` 显示 \`mediavault on /data/muvyo/mount/cloudfs/mounts type fuse\`｜下一步：将 busybox 持久化挂载进容器，以免重启后丢失；然后进行最终验证

<调用工具 shell 参数={"action":"exec","command":"scripting-ts run '/var/mobile/Library/Mobile Documents/iCloud~com~thomfang~Scripting/Documents/scripting-skills/ssh-manager/scripts/ssh-manager.ts' --queryparameters '{\\"action\\":\\"execute\\",\\"name\\":\\"hk\\",\\"command\\":\\"docker stop muvyo && docker rename muvyo muvyo-bak && docker run -d --name muvyo --restart unless-stopped --device /dev/fuse --cap-add SYS_ADMIN --security-opt apparmor=unconfined -e MEDIAVAULT_BASE=/opt -e TZ=Asia/Shanghai -e LANG=zh_CN.UTF-8 -e LC_ALL=zh_CN.UTF-8 -e PUID=0 -e PGID=0 -e UMASK=022 -p 17810:7810 -p 7811:7811 -p 7812:7812 -v /data/muvyo/bin/busybox:/bin/mount:ro -v /data/muvyo/mount:/mount -v /data/muvyo/mount:/mnt:rshared -v /data/muvyo/opt:/opt -v /data/muvyo/strm:/media/mv thsrite/muvyo:v3.14.8-beta4-amd64\\"}' --timeout 300","intent":"重建容器并把 busybox 持久挂载为 /bin/mount"}
`;

// 1. 验证解析
const parsed = parseToolCalls(RAW_SAMPLE);
const parseOk = !!parsed && parsed.calls.length === 1 && parsed.calls[0].name === "shell";

// 2. 验证痕迹识别
const looksLike = looksLikeToolCall(RAW_SAMPLE);

// 3. 验证清洗
const stripped = stripToolMarkup(RAW_SAMPLE);

// 4. 验证流式过滤器切片阻断
function feed(sample: string, size: number): string {
  const f = new StreamToolFilter({ guardJsonToolCalls: true });
  let res = "";
  for (let i = 0; i < sample.length; i += size) {
    res += f.onChunk(sample.slice(i, i + size));
  }
  res += f.onEnd();
  return res;
}

const leakResults = [1, 3, 7, 64].map((size) => {
  const p = feed(RAW_SAMPLE, size);
  return {
    size,
    hasToolTagLeak: p.includes("调用工具"),
    clean: !p.includes("调用工具"),
    tail: p.slice(-40),
  };
});

// 5. 2026-12-01 线上泄漏样本：key=value 属性风格 + 嵌套 edits=[{...}] + 双调用
const ATTR_SAMPLE = `当前进度：98%｜**根因已确定**：文件头注释写明，同源 Referer 会触发 CF 质询；现在一并修复三处。

[调用工具 file_tool command="replace_in_file" intent="修复三处根因" path="/tmp/ikanbot/main.js" edits=[{"old_str":"function tryFetch() {\n  return 1;\n}","new_str":"function tryFetch() {\n  return 2;\n}"}]]
[调用工具 file_tool command="read" intent="读取 detail 导出段" path="/tmp/ikanbot/main.js" view_range="540:640"]`;

const attrParsed = parseToolCalls(ATTR_SAMPLE);
let attrArgsOk = false;
if (attrParsed && attrParsed.calls.length === 2) {
  try {
    const a0 = JSON.parse(attrParsed.calls[0].arguments);
    const a1 = JSON.parse(attrParsed.calls[1].arguments);
    attrArgsOk =
      attrParsed.calls[0].name === "file_tool" &&
      a0.command === "replace_in_file" &&
      Array.isArray(a0.edits) &&
      a0.edits.length === 1 &&
      a0.edits[0].new_str.includes("return 2") &&
      attrParsed.calls[1].name === "file_tool" &&
      a1.command === "read" &&
      a1.view_range === "540:640" &&
      attrParsed.rest.includes("当前进度：98%") &&
      !attrParsed.rest.includes("调用工具");
  } catch {}
}
const attrStripped = stripToolMarkup(ATTR_SAMPLE);
const attrStripOk = attrStripped.includes("当前进度：98%") && !attrStripped.includes("调用工具") && !attrStripped.includes("replace_in_file");
const attrStreamOk = [1, 3, 7, 64].every((sz) => {
  const p = feed(ATTR_SAMPLE, sz);
  return p.includes("当前进度：98%") && !p.includes("调用工具") && !p.includes("replace_in_file");
});

// 6. 括号后带空格 + 未闭合截断 + 内部含未闭合 <tool_calls> + 损坏属性回退清洗 + 正常方括号不误伤
const SPACE_SAMPLE = `开始修复。\n\n[ 调用工具 file_tool command="read" path="/tmp/a.js"]`;
const spaceStreamPushed = feed(SPACE_SAMPLE, 1);
const spaceOk = spaceStreamPushed === "开始修复。\n\n" && !spaceStreamPushed.includes("[") && !!parseToolCalls(SPACE_SAMPLE);

const TRUNCATED_SAMPLE = `正在写入。\n\n[调用工具 file_tool command="write" path="/tmp/a.js" file_text="unclosed`;
const truncatedStrip = stripToolMarkup(TRUNCATED_SAMPLE);
const truncatedOk = parseToolCalls(TRUNCATED_SAMPLE) === null && truncatedStrip === "正在写入。";

const NESTED_TAG_SAMPLE = `补丁：\n\n[调用工具 file_tool command="replace_in_file" edits=[{"old_str":"<tool_calls>broken","new_str":"fixed"}]]`;
const nestedParsed = parseToolCalls(NESTED_TAG_SAMPLE);
const nestedStripped = stripToolMarkup(NESTED_TAG_SAMPLE);
const nestedOk = !!nestedParsed && nestedParsed.calls.length === 1 && nestedStripped === "补丁：";

const BROKEN_ATTR_SAMPLE = `说明文字。\n\n[调用工具 file_tool bad syntax {nested}]`;
const brokenStripOk = stripToolMarkup(BROKEN_ATTR_SAMPLE) === "说明文字。";

const NORMAL_BRACKET = "普通数组 [1, 2] 与 [ 3, 4 ] 应原样放行。";
const normalBracketOk =
  feed(NORMAL_BRACKET, 1) === NORMAL_BRACKET &&
  stripToolMarkup(NORMAL_BRACKET) === NORMAL_BRACKET;

const allStreamClean = leakResults.every((r) => r.clean);
const allStrippedClean = !stripped.includes("调用工具");

Script.exit({
  passed:
    parseOk &&
    looksLike &&
    allStreamClean &&
    allStrippedClean &&
    attrArgsOk &&
    attrStripOk &&
    attrStreamOk &&
    spaceOk &&
    truncatedOk &&
    nestedOk &&
    brokenStripOk &&
    normalBracketOk,
  parseOk,
  looksLike,
  allStreamClean,
  allStrippedClean,
  attrArgsOk,
  attrStripOk,
  attrStreamOk,
  spaceOk,
  truncatedOk,
  nestedOk,
  brokenStripOk,
  normalBracketOk,
  calls: parsed?.calls,
  attrCalls: attrParsed?.calls,
  restTail: parsed?.rest.slice(-50),
  leakResults,
});

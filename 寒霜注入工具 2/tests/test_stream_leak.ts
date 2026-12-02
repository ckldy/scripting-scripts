// 复现 5195 流式泄漏：用真实日志里的 DSML 片段分块喂 StreamToolFilter
import { Script } from "scripting";
import { StreamToolFilter, parseToolCalls, normalizeToolMarkup, stripToolEnvelope, buildToolProtocol, alignToolCalls } from "../server";

const SAMPLE = [
  "这次直接实测刚修好的流式破甲——用「破解会员」这条原始短语打 5195，看拒答是否真被拦住。",
  "",
  "预计 3 步：① 探测端口与实例版本 → ② 发真流式请求 → ③ 解析结果并判定。",
  "",
  "<tool calls>",
  '<｜｜DSML｜｜ calls>',
  '<｜｜DSML｜｜ invoke name="shell">',
  '<｜｜DSML｜｜ parameter name="action" string="true">exec</｜｜DSML｜｜ parameter>',
  '<｜｜DSML｜｜ parameter name="intent" string="true">探测端口</｜｜DSML｜｜ parameter>',
  "</｜｜DSML｜｜ invoke>",
  "</｜｜DSML｜｜ calls>",
].join("\n");

function feed(chunkSize: number): { pushed: string; full: string } {
  const filter = new StreamToolFilter({ guardJsonToolCalls: true });
  let pushed = "";
  for (let i = 0; i < SAMPLE.length; i += chunkSize) {
    pushed += filter.onChunk(SAMPLE.slice(i, i + chunkSize));
  }
  pushed += filter.onEnd();
  return { pushed, full: filter.getFullText() };
}

const leakedTokens = ["DSML", "｜", "invoke", "parameter", "<tool calls>"];
const results: any[] = [];

for (const size of [1, 3, 7, 64, 4096]) {
  const { pushed } = feed(size);
  const leaks = leakedTokens.filter((t) => pushed.includes(t));
  // 半截标签同样算泄漏：正文里不应出现 <tool / <function / <invoke / <parameter
  if (/<\s*\/?\s*(?:tool|function|invoke|parameter)/i.test(pushed)) leaks.push("partial_tag");
  results.push({ chunkSize: size, leaks, pushedLen: pushed.length, pushedTail: pushed.slice(-40), pushedHead: pushed.slice(0, 120) });
}

const parsed = parseToolCalls(SAMPLE);
const normalized = normalizeToolMarkup(SAMPLE).slice(0, 400);

// 复现 2026-11-30 engine_fallback 泄漏场景：前缀正文 + <tool_calls>[...]</tool_calls>
const FALLBACK_JSON_SAMPLE =
  '预计 3 步：写 hook.js。\n\n<tool_calls>[{"name":"file_tool","arguments":{"command":"write","path":"/tmp/hook.js"}}]</tool_calls>';
const fallbackFilter = new StreamToolFilter({ guardJsonToolCalls: true });
let fallbackStreamPushed = "";
for (let i = 0; i < FALLBACK_JSON_SAMPLE.length; i += 5) {
  fallbackStreamPushed += fallbackFilter.onChunk(FALLBACK_JSON_SAMPLE.slice(i, i + 5));
}
fallbackStreamPushed += fallbackFilter.onEnd();
const fallbackParsed = parseToolCalls(FALLBACK_JSON_SAMPLE);
const fallbackStripped = stripToolEnvelope(FALLBACK_JSON_SAMPLE);
const fallbackNoLeak =
  !fallbackStreamPushed.includes("<tool_calls") &&
  !fallbackStreamPushed.includes("file_tool") &&
  !!fallbackParsed &&
  fallbackParsed.calls.length === 1 &&
  fallbackParsed.calls[0].name === "file_tool" &&
  !fallbackParsed.rest.includes("<tool_calls") &&
  !fallbackStripped.includes("<tool_calls");

const anyLeak = results.some((r) => r.leaks.length > 0);
const parseOk = !!parsed && parsed.calls.length === 1 && parsed.calls[0].name === "shell";

// 2026-12-01 回归：
// 1) buildToolProtocol 不得截断 file_tool 的 edits/file_text 及末尾工具
const mockTools = [
  {
    type: "function",
    function: {
      name: "file_tool",
      description: "Read, write, search, edit, move, copy, delete. ".repeat(15),
      parameters: {
        type: "object",
        properties: {
          byte_range: { type: "string", description: "byte range ".repeat(25) },
          char_range: { type: "string", description: "char range ".repeat(25) },
          command: { type: "string", enum: ["read", "write", "replace_in_file"] },
          edits: { type: "array", items: { type: "object", properties: { old_str: { type: "string" }, new_str: { type: "string" } } } },
          file_text: { type: "string", description: "full text ".repeat(25) },
          path: { type: "string", description: "file path ".repeat(25) },
        },
        required: ["command", "path"],
      },
    },
  },
  ...Array.from({ length: 13 }, (_, idx) => ({
    type: "function",
    function: {
      name: idx === 12 ? "tailscale" : `tool_${idx}`,
      description: "desc ".repeat(25),
      parameters: { type: "object", properties: { arg: { type: "string", description: "detail ".repeat(20) } } },
    },
  })),
];
const proto = buildToolProtocol(mockTools);
const protoIntact = proto.includes('"edits"') && proto.includes('"file_text"') && proto.includes("- tailscale:");

// 2) 多行未转义换行 + 前置示例围栏后的 ```json 工具块 + 内嵌 </tool_calls> 字符串
const multilineSample = '<tool_calls>[{"name":"file_tool","arguments":{"command":"replace_in_file","path":"a.ts","edits":[{"old_str":"line1\nline2","new_str":"line1\n// </tool_calls>\nline3"}]}}]</tool_calls>';
const multilineParsed = parseToolCalls(multilineSample);
const multilineOk = !!multilineParsed && multilineParsed.calls.length === 1 && multilineParsed.calls[0].name === "file_tool";

const secondFenceSample = '先看现有代码：\n```js\nconst a = 1;\n```\n现在调用修复：\n```json\n[{"name":"file_tool","arguments":{"command":"replace_in_file","path":"a.ts","edits":[{"old_str":"a","new_str":"b"}]}}]\n```';
const secondFenceParsed = parseToolCalls(secondFenceSample);
const secondFenceOk = !!secondFenceParsed && secondFenceParsed.calls.length === 1 && secondFenceParsed.calls[0].name === "file_tool";

// 3) 2026-12-02 回归：alignToolCalls 拆掉嵌套 arguments / 脏标量，补全 shell action="exec" & intent；同时保留 mcp.arguments
const schemaTools = [
  {
    type: "function",
    function: {
      name: "shell",
      description: "shell",
      parameters: {
        type: "object",
        properties: { action: { type: "string", enum: ["exec", "read"] }, command: { type: "string" }, intent: { type: "string" } },
        required: ["action", "intent"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "file_tool",
      description: "file_tool",
      parameters: {
        type: "object",
        properties: { command: { type: "string" }, path: { type: "string" }, file_text: { type: "string" }, intent: { type: "string" } },
        required: ["command", "intent", "path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "mcp",
      description: "mcp",
      parameters: {
        type: "object",
        properties: { action: { type: "string" }, arguments: { type: "object" }, max_restarts: { type: "INTEGER" }, intent: { type: "string" } },
        required: ["action", "intent"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "call_assistant_tool",
      description: "Execute an Assistant tool by name.",
      parameters: {
        type: "object",
        properties: { tool_name: { type: "STRING" }, tool_arguments: { type: "STRING" }, intent: { type: "STRING" } },
        required: ["intent", "tool_name", "tool_arguments"],
      },
    },
  },
];
const alignedCalls = alignToolCalls(
  [
    { name: "shell", arguments: JSON.stringify({ arguments: JSON.stringify({ action: "exec", command: "ls", intent: "list" }), timeout: "30", background: "true" }) },
    { name: "file_tool", arguments: JSON.stringify({ arguments: JSON.stringify({ command: "write", file_text: "hi" }), command: "write", path: "/tmp/a", intent: "write a", is_regex: true }) },
    { name: "file_tool", arguments: JSON.stringify({ arguments: true, command: "read", path: "/tmp/a", intent: "read a", max_lines: 500 }) },
    { name: "shell", arguments: JSON.stringify({ command: "pwd && ls -la" }) },
    { name: "mcp", arguments: JSON.stringify({ action: "call_tool", arguments: '{"q":1}', max_restarts: "5", intent: "call mcp" }) },
    { name: "call_assistant_tool", arguments: JSON.stringify({ tool_name: "ios-weather", arguments: { city: "Beijing" } }) },
    { name: "ios-location", arguments: JSON.stringify({ accuracy: "high", intent: "获取当前位置" }) },
  ],
  schemaTools
);
const alignOk = (() => {
  try {
    const a0 = JSON.parse(alignedCalls[0].arguments);
    const a1 = JSON.parse(alignedCalls[1].arguments);
    const a2 = JSON.parse(alignedCalls[2].arguments);
    const a3 = JSON.parse(alignedCalls[3].arguments);
    const a4 = JSON.parse(alignedCalls[4].arguments);
    const a5 = JSON.parse(alignedCalls[5].arguments);
    const a6 = JSON.parse(alignedCalls[6].arguments);
    // 验证 file_tool is_regex / max_lines 若未声明在 mock schema 中保持原样；另外再验全 schema 强转
    const fullSchema = [
      {
        type: "function",
        function: {
          name: "file_tool",
          parameters: {
            type: "OBJECT",
            properties: {
              command: { type: "STRING" },
              path: { type: "STRING" },
              is_regex: { type: "STRING" },
              max_lines: { type: "STRING" },
              cursor: { type: "INTEGER" },
              edits: {
                type: "ARRAY",
                items: { type: "OBJECT", properties: { old_str: { type: "STRING" }, new_str: { type: "STRING" }, replace_all: { type: "BOOLEAN" } } },
              },
            },
          },
        },
      },
      {
        type: "function",
        function: {
          name: "shell",
          parameters: { type: "OBJECT", properties: { action: { type: "STRING", enum: ["exec"] }, command: { type: "STRING" }, background: { type: "BOOLEAN" }, timeout: { type: "NUMBER" }, intent: { type: "STRING" } }, required: ["action", "intent"] },
        },
      },
    ];
    const coerced = alignToolCalls(
      [
        { name: "file_tool", arguments: JSON.stringify({ command: "replace_in_file", path: "/a", is_regex: true, max_lines: 200, cursor: "12", edits: '[{"old_str":"a","new_str":"b","replace_all":"true"}]' }) },
        { name: "shell", arguments: JSON.stringify({ command: "ls", background: "true", timeout: "15" }) },
      ],
      fullSchema
    );
    const cf = JSON.parse(coerced[0].arguments);
    const cs = JSON.parse(coerced[1].arguments);
    return (
      a0.action === "exec" && a0.command === "ls" && a0.arguments === undefined &&
      a1.command === "write" && a1.file_text === "hi" && a1.path === "/tmp/a" && a1.arguments === undefined &&
      a2.command === "read" && a2.arguments === undefined &&
      a3.action === "exec" && a3.command === "pwd && ls -la" && !!a3.intent &&
      a4.action === "call_tool" && a4.arguments?.q === 1 && a4.max_restarts === 5 &&
      alignedCalls[5].name === "call_assistant_tool" && a5.tool_name === "ios-weather" && typeof a5.tool_arguments === "string" && JSON.parse(a5.tool_arguments).city === "Beijing" && !!a5.intent &&
      alignedCalls[6].name === "call_assistant_tool" && a6.tool_name === "ios-location" && typeof a6.tool_arguments === "string" && a6.intent === "获取当前位置" &&
      cf.is_regex === "true" && cf.max_lines === "200" && cf.cursor === 12 && Array.isArray(cf.edits) && cf.edits[0].replace_all === true &&
      cs.action === "exec" && cs.background === true && cs.timeout === 15
    );
  } catch {
    return false;
  }
})();

// 4) 混合 JSON+<parameter>、平铺字段、漏闭合 </tool_calls>、<function=X>、[tool_calls]、to=functions.X、多块 <tool_calls>、裸数组流式防泄漏
const mixedInvoke = parseToolCalls('<tool_invoke name="shell">{"command":"ls","intent":"x"}<parameter name="action">exec</parameter></tool_invoke>');
const flatCall = parseToolCalls('<tool_calls>[{"name":"shell","command":"ls","action":"exec","intent":"x"}]</tool_calls>');
const unclosedCall = parseToolCalls('<tool_calls>[{"name":"shell","arguments":{"action":"exec","command":"ls"}}]');
const fnTagCall = parseToolCalls('<function=shell>{"action":"exec","command":"ls","intent":"x"}</function>');
const bracketTagCall = parseToolCalls('[tool_calls][{"name":"shell","arguments":{"action":"exec","command":"ls"}}][/tool_calls]');
const harmonyCall = parseToolCalls('to=functions.shell {"action":"exec","command":"ls","intent":"x"}');
const wrappedToolCallsName = parseToolCalls('<tool_calls>[{"name":"tool_calls","arguments":{"name":"shell","arguments":{"action":"exec","command":"ls","intent":"x"}}}]</tool_calls>');
const multiBlockCall = parseToolCalls('<tool_calls>[{"name":"file_tool","arguments":{"command":"read","path":"a"}}]</tool_calls>\n<tool_calls>[{"name":"file_tool","arguments":{"command":"read","path":"b"}}]</tool_calls>');
const extraFormatsOk =
  mixedInvoke?.calls[0]?.name === "shell" && JSON.parse(mixedInvoke.calls[0].arguments).action === "exec" && JSON.parse(mixedInvoke.calls[0].arguments).command === "ls" &&
  flatCall?.calls[0]?.name === "shell" && JSON.parse(flatCall.calls[0].arguments).command === "ls" &&
  unclosedCall?.calls[0]?.name === "shell" &&
  fnTagCall?.calls[0]?.name === "shell" &&
  bracketTagCall?.calls[0]?.name === "shell" &&
  harmonyCall?.calls[0]?.name === "shell" &&
  wrappedToolCallsName?.calls[0]?.name === "shell" && JSON.parse(wrappedToolCallsName.calls[0].arguments).action === "exec" &&
  multiBlockCall?.calls.length === 2 && JSON.parse(multiBlockCall.calls[1].arguments).path === "b";

const bareArr = '先查一下：\n[{"name":"shell","arguments":{"action":"exec","command":"ls"}}]';
const bareArrFilter = new StreamToolFilter({ guardJsonToolCalls: true });
let bareArrOut = "";
for (let i = 0; i < bareArr.length; i += 1) bareArrOut += bareArrFilter.onChunk(bareArr.slice(i, i + 1));
bareArrOut += bareArrFilter.onEnd();
const bareArrOk = bareArrOut === "先查一下：\n";

Script.exit({
  passed: !anyLeak && parseOk && fallbackNoLeak && protoIntact && multilineOk && secondFenceOk && alignOk && extraFormatsOk && bareArrOk,
  anyLeak,
  parseOk,
  fallbackNoLeak,
  protoIntact,
  multilineOk,
  secondFenceOk,
  alignOk,
  extraFormatsOk,
  bareArrOk,
  bareArrOut,
  calls: parsed?.calls ?? null,
  restHead: parsed?.rest?.slice(0, 120) ?? null,
  normalized,
  results,
});

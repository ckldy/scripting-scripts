// v1.2.12 增量推送：把本地最新 server.ts / stream_engine.ts / 测试与 dist 推到两个远端仓
// 关键点：
//  - hanshuang-load-tool 私有仓：全量核心文件 + tag v1.2.12（已存在则强制指向新 commit）
//  - scripting-scripts 合集仓：脚本目录 + dist zip；README.md 只替换寒霜那一行，
//    因为远端 README 已被其他脚本（LocalDNS 等）更新，整文件覆盖会回退别人的内容
import { Script } from "scripting";
import fs from "node:fs";

declare const fetch: any;

const OWNER = "ckldy";
const DOCS = "/var/mobile/Library/Mobile Documents/iCloud~com~thomfang~Scripting/Documents";
const SRC = `${DOCS}/scripts/寒霜注入工具 2`;
const PUSH = `${DOCS}/scripting-repos/scripting-scripts-push`;
const APP_DIR = "寒霜注入工具 2";
const VERSION = "1.2.12";

const CORE = ["serializer.ts", "script.json", "index.tsx", "server.ts", "stream_engine.ts", "README.md"]
  .filter((n) => n !== "serializer.ts");

function token(): string {
  const t = String(Keychain.get("isomorphic_git_token") || "");
  if (!t) throw new Error("no token in keychain");
  return t;
}

async function gh(method: string, path: string, body?: any): Promise<any> {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token()}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "hanshuang-gateway",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let obj: any = null;
  try {
    obj = JSON.parse(text);
  } catch {
    obj = { raw: text.slice(0, 300) };
  }
  if (res.status >= 400) {
    const err: any = new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(obj).slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return obj;
}

function listTests(localDir: string): string[] {
  if (!fs.existsSync(localDir)) return [];
  return fs
    .readdirSync(localDir)
    .filter((n: string) => !n.endsWith(".bak") && !n.startsWith(".") && !n.endsWith(".tmp"))
    .filter((n: string) => {
      const p = `${localDir}/${n}`;
      try {
        return fs.statSync(p).isFile();
      } catch {
        return false;
      }
    });
}

async function pushRepo(opts: {
  repo: string;
  message: string;
  files: Array<{ local: string; repoPath: string; inline?: string }>;
  tag?: string;
  tagMessage?: string;
}) {
  const base = `/repos/${OWNER}/${opts.repo}`;
  const ref = await gh("GET", `${base}/git/ref/heads/main`);
  const parent: string = ref.object.sha;
  const parentCommit = await gh("GET", `${base}/git/commits/${parent}`);
  const baseTree: string = parentCommit.tree.sha;

  const tree: any[] = [];
  const uploaded: any[] = [];
  for (const f of opts.files) {
    let buf: any = null;
    if (f.inline !== undefined) buf = Buffer.from(f.inline, "utf-8");
    else if (fs.existsSync(f.local)) buf = fs.readFileSync(f.local);
    if (!buf) {
      uploaded.push({ path: f.repoPath, skipped: "missing-local" });
      continue;
    }
    const blob = await gh("POST", `${base}/git/blobs`, { content: buf.toString("base64"), encoding: "base64" });
    tree.push({ path: f.repoPath, mode: "100644", type: "blob", sha: blob.sha });
    uploaded.push({ path: f.repoPath, bytes: buf.length });
  }

  const newTree = await gh("POST", `${base}/git/trees`, { base_tree: baseTree, tree });
  const commit = await gh("POST", `${base}/git/commits`, { message: opts.message, tree: newTree.sha, parents: [parent] });
  await gh("PATCH", `${base}/git/refs/heads/main`, { sha: commit.sha, force: false });

  let tagSha: any = null;
  if (opts.tag) {
    const tagObj = await gh("POST", `${base}/git/tags`, {
      tag: opts.tag,
      message: opts.tagMessage || opts.tag,
      object: commit.sha,
      type: "commit",
    });
    try {
      await gh("POST", `${base}/git/refs`, { ref: `refs/tags/${opts.tag}`, sha: tagObj.sha });
      tagSha = `${tagObj.sha} (ref created)`;
    } catch {
      await gh("PATCH", `${base}/git/refs/tags/${opts.tag}`, { sha: tagObj.sha, force: true });
      tagSha = `${tagObj.sha} (ref updated)`;
    }
  }

  return { repo: opts.repo, baseCommitSha: parent, commitSha: commit.sha, treeSha: newTree.sha, files: uploaded, tagSha };
}

/** 读远端 README，只替换寒霜条目那一行，其余脚本内容原样保留 */
async function buildCollectionReadme(): Promise<string> {
  const base = `/repos/${OWNER}/scripting-scripts`;
  const res = await gh("GET", `${base}/contents/README.md`);
  const remote = Buffer.from(String(res.content || "").replace(/\n/g, ""), "base64").toString("utf-8");
  const desc =
    "本地提示词注入与 OpenAI/Anthropic 双协议网关：5190 管理网关 + 5195 原生 TCP 真流式端口，支持 OpenAI 流式/非流式、/v1/models 探测与 Anthropic /v1/messages（thinking / text / tool_use）。" +
    "v1.2.12 强化工具标记防泄漏：中文「调用工具」块、方括号 tool_calls/function_calls/tool_invoke、连字符/点号/冒号/空格分隔变体、<function= 前缀与截断残块全量清洗，并保留完整工具 schema 不截断 file_tool/edits；" +
    "新增宽松 JSON 解析（多行字符串未转义换行与尾逗号）、损坏工具块自动修复轮与备用引擎回退文本清洗；长任务全周期心跳与 abort 传播防断流";
  const lines = remote.split("\n");
  const idx = lines.findIndex((l: string) => l.includes("| 寒霜注入工具 2") && l.includes("| [安装]"));
  if (idx < 0) throw new Error("README 中未找到寒霜条目行");
  const install = (lines[idx].match(/\[安装\]\([^)]*\)/) || [""])[0];
  lines[idx] = `| 寒霜注入工具 2（本地破甲网关） | ${VERSION} | ${desc} | ${install} |`;
  return lines.join("\n");
}

async function main() {
  const results: any[] = [];
  const localTests = listTests(`${SRC}/tests`);
  const pushTests = listTests(`${PUSH}/${APP_DIR}/tests`);

  // 1) 私有仓 hanshuang-load-tool
  try {
    results.push(
      await pushRepo({
        repo: "hanshuang-load-tool",
        message:
          "fix(tools): 工具标记分隔符容错单源化与中文块清洗、宽松 JSON 解析、损坏工具块自动修复轮、长上下文工具 schema 不截断；升版至 v1.2.12",
        files: [
          ...CORE.map((n) => ({ local: `${SRC}/${n}`, repoPath: n })),
          ...localTests.map((n) => ({ local: `${SRC}/tests/${n}`, repoPath: `tests/${n}` })),
        ],
        tag: `v${VERSION}`,
        tagMessage: `v${VERSION}: 工具标记容错 + 修复轮 + schema 不截断`,
      })
    );
  } catch (e: any) {
    results.push({ repo: "hanshuang-load-tool", error: String(e?.message || e) });
  }

  // 2) 合集仓 scripting-scripts
  try {
    const readme = await buildCollectionReadme();
    results.push(
      await pushRepo({
        repo: "scripting-scripts",
        message: `feat: 寒霜注入工具 2 v${VERSION} - 工具标记防泄漏容错、损坏工具块修复轮与长上下文工具 schema 不截断，重建 dist 安装包`,
        files: [
          ...CORE.map((n) => ({ local: `${PUSH}/${APP_DIR}/${n}`, repoPath: `${APP_DIR}/${n}` })),
          ...pushTests.map((n) => ({ local: `${PUSH}/${APP_DIR}/tests/${n}`, repoPath: `${APP_DIR}/tests/${n}` })),
          { local: `${PUSH}/dist/${APP_DIR}.zip`, repoPath: `dist/${APP_DIR}.zip` },
          { local: "", repoPath: "README.md", inline: readme },
        ],
      })
    );
  } catch (e: any) {
    results.push({ repo: "scripting-scripts", error: String(e?.message || e) });
  }

  Script.exit({ localTestCount: localTests.length, pushTestCount: pushTests.length, results });
}

main().catch((e) => Script.exit({ fatal: String(e?.message || e) }));

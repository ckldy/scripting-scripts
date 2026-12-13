import { Script } from "scripting";

// FileManager / Archive 是全局命名空间，从 scripting 里 import 会是 undefined
const FM: any = (globalThis as any).FileManager;

/**
 * NetRadio 发布推送脚本（dry-run 默认）
 * 用法：scripting-ts run tools/push-release.tsx
 *       正式推送：--queryparameters '{"push":true}'
 *
 * 日志会写到 App Group 的 netradio_release.log，便于后台运行超时后排查。
 */

const OWNER = "ckldy";
const REPO = "scripting-scripts";
const BRANCH = "main";
const PROJECT = "NetRadio";

const G: any = (globalThis as any).GitHub;
const LOG_PATH = FM.appGroupDocumentsDirectory + "/netradio_release.log";

function log(msg: string) {
  try {
    FM.appendTextSync(LOG_PATH, `[${new Date().toISOString()}] ${msg}\n`);
  } catch (e) {}
}

async function main() {
  try { FM.writeAsStringSync(LOG_PATH, ""); } catch (e) {}
  const params = (Script.queryParameters as any) || {};
  const doPush = params.push === true || params.push === "true";
  const root = Script.directory;
  const out: any = { mode: doPush ? "push" : "dry-run", root };
  log("start mode=" + out.mode + " root=" + root);

  // ---- 1. 打包 ----
  const zipPath = FM.appGroupDocumentsDirectory + "/NetRadio-release.zip";
  try {
    if (FM.existsSync(zipPath)) FM.removeSync(zipPath);
  } catch (e) { log("remove old zip err " + String(e)); }
  let t0 = Date.now();
  await FM.zip(root, zipPath, false);
  const st = await FM.stat(zipPath);
  out.zip = { path: zipPath, bytes: st.size, ms: Date.now() - t0 };
  log("zip done " + st.size + " bytes in " + out.zip.ms + "ms");

  // ---- 2. 权限 ----
  let canWrite = false;
  if (G) {
    try {
      const read = await G.getPermissionStatus({ permission: "read_repos" });
      const writeC = await G.getPermissionStatus({ permission: "write_contents" });
      out.perm = { read_repos: read, write_contents: writeC };
      canWrite = read === "allowed" && writeC === "allowed";
    } catch (e) { out.permErr = String(e); }
  } else out.permErr = "no global GitHub";
  out.canWrite = canWrite;
  log("perm " + JSON.stringify(out.perm || out.permErr));

  if (!doPush) {
    out.next = "确认无误后加 {\"push\":true} 运行";
    log("dry-run done");
    Script.exit(out);
    return;
  }
  if (!canWrite) {
    out.error = "缺少 GitHub 权限（read_repos / write_contents）";
    log("abort: no permission");
    Script.exit(out);
    return;
  }

  // ---- 3. 上传源码 ----
  const TEXT_FILES = [
    "index.tsx", "view.tsx", "script.json", "README.md",
    "web/index.html", "web/vendor/maplibre-gl.js", "web/vendor/maplibre-gl.css",
    "tools/sync-radiocast.py", "tools/gen-country-map.py", "tools/lint-web.py",
    "tools/push-release.tsx",
  ];
  const uploaded: any[] = [];
  const failed: any[] = [];
  for (const rel of TEXT_FILES) {
    const local = root + "/" + rel;
    const path = PROJECT + "/" + rel;
    try {
      if (!(await FM.exists(local))) { failed.push({ path, error: "local missing" }); continue; }
      const content = await FM.readAsString(local);
      const existing = await G.getContent({ owner: OWNER, repo: REPO, path, ref: BRANCH }).catch(() => null);
      await G.putContent({
        owner: OWNER, repo: REPO, path,
        message: "NetRadio: update " + rel,
        content,
        sha: existing && existing.sha ? existing.sha : undefined,
        branch: BRANCH,
      });
      uploaded.push(path);
      log("put " + path + " " + content.length + " chars");
    } catch (e) {
      failed.push({ path, error: String(e) });
      log("FAIL " + path + " " + String(e));
    }
  }

  // ---- 4. 上传 stations.json（大文件，Data 二进制）----
  try {
    const path = PROJECT + "/stations.json";
    const content = await FM.readAsData(root + "/stations.json");
    const existing = await G.getContent({ owner: OWNER, repo: REPO, path, ref: BRANCH }).catch(() => null);
    await G.putContent({
      owner: OWNER, repo: REPO, path,
      message: "NetRadio: update stations.json",
      content,
      sha: existing && existing.sha ? existing.sha : undefined,
      branch: BRANCH,
    });
    uploaded.push(path + " (" + (await FM.stat(root + "/stations.json")).size + " bytes)");
    log("put stations.json");
  } catch (e) {
    failed.push({ path: PROJECT + "/stations.json", error: String(e) });
    log("FAIL stations.json " + String(e));
  }

  // ---- 5. 上传发布 zip ----
  let zipResult: any = null;
  try {
    const path = "dist/NetRadio.zip";
    const content = await FM.readAsData(zipPath);
    const existing = await G.getContent({ owner: OWNER, repo: REPO, path, ref: BRANCH }).catch(() => null);
    await G.putContent({
      owner: OWNER, repo: REPO, path,
      message: "NetRadio: release zip",
      content,
      sha: existing && existing.sha ? existing.sha : undefined,
      branch: BRANCH,
    });
    zipResult = { ok: true, path };
    log("put dist/NetRadio.zip");
  } catch (e) {
    zipResult = { ok: false, error: String(e) };
    log("FAIL dist/NetRadio.zip " + String(e));
  }

  out.uploaded = uploaded;
  out.failed = failed;
  out.zipUpload = zipResult;
  log("done uploaded=" + uploaded.length + " failed=" + failed.length);
  Script.exit(out);
}

main();

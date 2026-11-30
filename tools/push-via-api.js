#!/usr/bin/env node
// 通过 GitHub REST API 推送提交（绕过 git 协议）。
//
// 为什么需要它：本机代理只放行 api.github.com / codeload.github.com，
//   github.com:443 被挡（CONNECT 502），所以 `git push` 连不上。
//   但 REST API 走 api.github.com 是通的 —— 于是改用 git-data API 手工构造提交。
//
// 做法：
//   ① 取远端 main 的当前 commit 与 tree
//   ② 对每个要改的文件：POST /repos/{o}/{r}/git/blobs（拿 blob sha）
//      → POST /repos/{o}/{r}/git/trees（建新 tree）
//   ③ POST /repos/{o}/{r}/git/commits（建 commit）
//   ④ PATCH /repos/{o}/{r}/git/refs/heads/main（推 ref）
//
// 用法：node tools/push-via-api.js            （推送当前 HEAD 相对 origin/main 的全部改动）
//       node tools/push-via-api.js --dry-run  （只看要推哪些文件）
//
// ⚠ 令牌从 git credential manager 读（git credential fill），不落盘、不打印。

const { execFileSync, spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");

const OWNER = "mazi20081990";
const REPO = "deskoverlay";
const BRANCH = "main";
const ROOT = path.join(__dirname, "..");
const PROXY = process.env.HTTPS_PROXY || process.env.https_proxy || "";
const DRY = process.argv.includes("--dry-run");

// ---------- 凭据 ----------
function getToken() {
  const out = execFileSync("git", ["credential", "fill"], {
    input: "protocol=https\nhost=github.com\n\n",
    encoding: "utf8",
    windowsHide: true,
  });
  const m = out.match(/^password=(.+)$/m);
  if (!m) throw new Error("git credential manager 里没有 github.com 的凭据");
  return m[1].trim();
}

// ---------- HTTP（走代理） ----------
// 用 curl 而不是原生 https.request —— 本机代理只放行 api.github.com，
// curl 自带的 CONNECT 隧道处理已经验证可用，自己实现容易踩协议细节。
function request(method, apiPath, body) {
  const token = getToken();
  const args = [
    "-s", "--fail-with-body",
    "-X", method,
    "-H", "Authorization: Bearer " + token,
    "-H", "Accept: application/vnd.github+json",
    "-H", "X-GitHub-Api-Version: 2022-11-28",
    "-H", "User-Agent: deskoverlay-push-script",
    "https://api.github.com" + apiPath,
  ];
  if (body !== undefined) {
    args.push("-H", "Content-Type: application/json");
    args.push("--data-binary", "@-");
  }
  const r = spawnSync("curl", args, {
    input: body === undefined ? undefined : JSON.stringify(body),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`HTTP 请求失败 ${method} ${apiPath}\n${(r.stderr || r.stdout || "").slice(0, 600)}`);
  }
  const txt = (r.stdout || "").trim();
  if (!txt) return {};
  try { return JSON.parse(txt); } catch (_) { return txt; }
}

// ---------- 主流程 ----------
(async () => {
  // 1) 本次要推的文件：HEAD 相对 origin/main 的差异
  let diff;
  try {
    diff = execFileSync("git", ["diff", "--name-only", "origin/main", "HEAD"], {
      cwd: ROOT, encoding: "utf8", windowsHide: true,
    });
  } catch (e) {
    diff = execFileSync("git", ["diff", "--name-only", "HEAD~1", "HEAD"], {
      cwd: ROOT, encoding: "utf8", windowsHide: true,
    });
  }
  const files = diff.split("\n").map((s) => s.trim()).filter(Boolean);
  if (!files.length) { console.log("没有需要推送的改动"); return; }

  console.log("待推送文件 " + files.length + " 个：");
  files.forEach((f) => console.log("  · " + f));
  if (DRY) return;

  // 2) 远端当前 ref
  const ref = await request("GET", `/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`);
  const baseCommit = ref.object.sha;
  const base = await request("GET", `/repos/${OWNER}/${REPO}/git/commits/${baseCommit}`);
  const baseTree = base.tree.sha;

  // 3) 逐文件建 blob
  const treeEntries = [];
  for (const f of files) {
    const abs = path.join(ROOT, f);
    if (!fs.existsSync(abs)) { console.log("  ! 本地缺失，跳过：" + f); continue; }
    const content = fs.readFileSync(abs);
    const blob = await request("POST", `/repos/${OWNER}/${REPO}/git/blobs`, {
      content: content.toString("base64"),
      encoding: "base64",
    });
    treeEntries.push({ path: f, mode: "100644", type: "blob", sha: blob.sha });
    console.log("  ✓ blob " + f + " → " + blob.sha.slice(0, 8));
  }

  // 4) 建 tree
  const newTree = await request("POST", `/repos/${OWNER}/${REPO}/git/trees`, {
    base_tree: baseTree,
    tree: treeEntries,
  });
  console.log("  ✓ tree " + newTree.sha.slice(0, 8));

  // 5) 建 commit（沿用本地那条提交的信息）
  const msg = execFileSync("git", ["log", "-1", "--pretty=%B", "HEAD"], {
    cwd: ROOT, encoding: "utf8", windowsHide: true,
  }).trim();
  const who = execFileSync("git", ["log", "-1", "--pretty=%an%n%ae", "HEAD"], {
    cwd: ROOT, encoding: "utf8", windowsHide: true,
  }).split("\n");
  const commit = await request("POST", `/repos/${OWNER}/${REPO}/git/commits`, {
    message: msg,
    tree: newTree.sha,
    parents: [baseCommit],
    author: { name: who[0].trim(), email: who[1].trim(), date: new Date().toISOString() },
    committer: { name: who[0].trim(), email: who[1].trim(), date: new Date().toISOString() },
  });
  console.log("  ✓ commit " + commit.sha.slice(0, 8));

  // 6) 推 ref
  await request("PATCH", `/repos/${OWNER}/${REPO}/git/refs/heads/${BRANCH}`, {
    sha: commit.sha,
    force: false,
  });
  console.log("\n✓ 推送完成：" + commit.sha);
  console.log("  https://github.com/" + OWNER + "/" + REPO + "/commit/" + commit.sha);
})().catch((e) => {
  console.error("推送失败：" + (e && e.message ? e.message : e));
  process.exit(1);
});

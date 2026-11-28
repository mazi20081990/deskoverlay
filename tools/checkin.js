// WorkBuddy 签到脚本（零依赖，Node >= 20）
// 复刻 frontend/web/js/views/ai-checkin.js 的 runWorkbuddy 流程：
//   读 %LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\*.info 登录态
//   → $wbEncrypted AES-256-GCM 解 accessToken（内存中，不落盘不打印）
//   → /checkin-activity-status 查状态 → 未签则 /daily-checkin 领取
//   → /get-user-resource 查余额（区分周期包/一次性包，优先 *Precise 字段）
// 结果写 <resultDir>\last_result.json，格式与工作台「签到积分」卡的
// parseCreditFile(kind="workbuddy") 完全对齐：
//   { time: ISO, results: [{ name, status, remaining, credits, detail }] }
// status 口径：success=本轮新领；already_claimed=今日已签；inactive=活动未开启；failed=失败
//
// 用法：node tools/checkin.js [--status-only] [--result-dir <dir>]
//   --status-only  只查状态和余额，绝不调领取接口（等价面板的 statusOnly）

const fs = require("fs");
const path = require("path");

const AT_REST_SECRET = "Sik9U5aXhCdwTVEwsEySDOmDoB9r9ntFxHF1fst9LQI=";
const WB_BASE = "https://copilot.tencent.com/v2/billing/meter";
const AUTH_DIR = path.join(process.env.LOCALAPPDATA || "", "CodeBuddyExtension", "Data", "Public", "auth");

const FRAMING_TAG = { file: "WBEF1", field: "WBEV1", record: "WBER1", stream: "WBES1" };
const FRAMING_NUM = { file: 1, field: 2, record: 3, stream: 4 };

const subtle = crypto.subtle; // Node >= 20 全局 WebCrypto
const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------------- 字节小工具 ----------------
const strBytes = (s) => enc.encode(s);
const b64ToBytes = (s) => new Uint8Array(Buffer.from(s, "base64"));
function concatBytes(...arrs) {
  const total = arrs.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrs) { out.set(a, off); off += a.length; }
  return out;
}
function u32be(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, false);
  return b;
}
const bytesToHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (d) => new Uint8Array(await subtle.digest("SHA-256", d));

// ---------------- $wbEncrypted 解密（与 ai-checkin.js 同款） ----------------
function wbAad(framing, keyId, suite) {
  const tag = strBytes(FRAMING_TAG[framing]);
  const kid = strBytes(keyId);
  return concatBytes(
    strBytes("WB-AAD"),
    new Uint8Array([0, 1]),
    u32be(tag.length), tag,
    u32be(6), strBytes("sym-v1"),
    u32be(suite),
    u32be(kid.length), kid,
    new Uint8Array([FRAMING_NUM[framing], 0, 0]),
  );
}

async function wbDerive() {
  const wbKey = await sha256(strBytes(AT_REST_SECRET));
  const kidFull = await sha256(wbKey);
  return { wbKey, keyId: bytesToHex(kidFull).slice(0, 16) };
}

async function wbOpenField(value, derived) {
  if (!value || typeof value !== "object" || value.$wbEncrypted !== 1) return value;
  if (value.scheme != null && value.scheme !== "sym-v1") {
    throw new Error("不支持的加密方案 " + value.scheme + "，请重新登录 WorkBuddy");
  }
  const env = JSON.parse(dec.decode(b64ToBytes(value.envelope)));
  if (env.keyId !== derived.keyId) {
    throw new Error("密钥不匹配（WorkBuddy 版本可能已更新，请重新登录）");
  }
  const suite = env.suite || 1;
  const aad = wbAad("field", env.keyId, suite);
  const key = await subtle.importKey("raw", derived.wbKey, { name: "AES-GCM" }, false, ["decrypt"]);
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(env.nonce), additionalData: aad },
    key,
    concatBytes(b64ToBytes(env.ciphertext), b64ToBytes(env.authTag)),
  );
  return dec.decode(plain);
}

// ---------------- 登录态收集（等价 Rust collect_workbuddy） ----------------
function collectAuthFiles() {
  if (!fs.existsSync(AUTH_DIR)) {
    throw new Error("未找到 WorkBuddy 登录态目录（请先打开 WorkBuddy/CodeBuddy 并登录）：" + AUTH_DIR);
  }
  const out = [];
  for (const f of fs.readdirSync(AUTH_DIR)) {
    if (!f.toLowerCase().endsWith(".info")) continue;
    const p = path.join(AUTH_DIR, f);
    try {
      out.push({ name: path.basename(f, path.extname(f)), text: fs.readFileSync(p, "utf8") });
    } catch (e) {
      out.push({ name: path.basename(f, path.extname(f)), error: "读取登录态失败: " + e.message });
    }
  }
  return out;
}

async function loadAccounts(files) {
  const derived = await wbDerive();
  const out = [];
  const seen = new Set();
  for (const f of files) {
    if (f.error) { out.push({ name: f.name, error: f.error }); continue; }
    try {
      const session = JSON.parse(f.text);
      const auth = session.auth || {};
      let token = auth.accessToken;
      if (token && typeof token === "object" && token.$wbEncrypted === 1) {
        token = await wbOpenField(token, derived);
      }
      if (!token) { out.push({ name: f.name, error: "登录态中无 accessToken" }); continue; }
      if (seen.has(token)) continue;
      seen.add(token);
      session.auth.accessToken = token;
      out.push({ name: f.name, session });
    } catch (e) {
      out.push({ name: f.name, error: String((e && e.message) || e) });
    }
  }
  return out;
}

// ---------------- HTTP（带重试，与 wbApi 同款） ----------------
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function wbApi(url, session, body = "{}") {
  const auth = session.auth || {};
  const account = session.account || {};
  const headers = {
    Authorization: "Bearer " + auth.accessToken,
    "X-User-Id": account.uid || "",
    "X-Domain": auth.domain || "",
    "Content-Type": "application/json",
    Accept: "application/json",
    // 网关拒非浏览器 UA，用浏览器 UA 覆盖
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
  };
  let lastErr = null;
  for (let i = 0; i < 3; i++) {
    try {
      const resp = await fetch(url, { method: "POST", headers, body });
      return await resp.json();
    } catch (e) {
      lastErr = e;
      if (i < 2) await wait(5000); // 客户端常后台轮换 token，重试
    }
  }
  throw lastErr;
}

// ---------------- 余额（与 wbPackageRemain / wbBalance 同款口径） ----------------
function wbPackageRemain(a) {
  const num = (v) => (v == null || v === "" ? null : Number(v));
  const isCycle = Number(a.CapacityType) === 4 || Number(a.ResourceCycleId) > 0;
  if (isCycle) {
    return num(a.CycleCapacityRemainPrecise) ?? num(a.CycleCapacityRemain) ?? 0;
  }
  return num(a.CapacityRemainPrecise) ?? num(a.CapacityRemain) ?? 0;
}

async function wbBalance(session) {
  try {
    const resp = await wbApi(WB_BASE + "/get-user-resource", session);
    const accs = ((((resp.data || {}).Response || {}).Data || {}).Accounts) || [];
    const sum = accs.reduce((s, a) => s + wbPackageRemain(a), 0);
    return Math.round(sum * 100) / 100;
  } catch (e) {
    return null; // 余额查询失败不阻断签到结果
  }
}

// ---------------- 主流程 ----------------
function ymd(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

async function main() {
  const args = process.argv.slice(2);
  const statusOnly = args.includes("--status-only");
  const dirIdx = args.indexOf("--result-dir");
  const resultDir = dirIdx >= 0 && args[dirIdx + 1] ? args[dirIdx + 1]
    : path.join(__dirname, "..", "data-local", "checkin-logs");

  console.log("== WorkBuddy 签到 ==" + (statusOnly ? "（只查状态，不领取）" : ""));
  const files = collectAuthFiles();
  const accounts = await loadAccounts(files);
  console.log("登录态账号:", accounts.map((a) => (a.error ? a.name + "(读取失败)" : a.name)).join(", "));

  const results = [];
  const nowIso = new Date().toISOString();
  for (const a of accounts) {
    if (a.error) {
      results.push({ name: a.name, status: "failed", remaining: null, credits: null, detail: a.error });
      continue;
    }
    // 国际版 AI 账号（*-ai）无签到功能，查询必 401 —— 跳过
    if (a.name.endsWith("-ai")) continue;
    try {
      const status = await wbApi(WB_BASE + "/checkin-activity-status", a.session);
      const data = status.data || {};
      let st = "", detail = "", credits = null;
      if (data.today_checked_in) {
        st = "already_claimed"; detail = "今日已签到";
      } else if (data.active === false) {
        st = "inactive"; detail = "签到活动未开启";
      } else if (statusOnly) {
        st = "pending"; detail = "待签到（--status-only 未领取）";
      } else {
        const claim = await wbApi(WB_BASE + "/daily-checkin", a.session);
        if (claim.code === 0) {
          st = "success"; credits = (claim.data || {}).credit; detail = "签到成功 +" + credits;
        } else if (claim.code === 10001) {
          st = "already_claimed"; detail = "今日已签到";
        } else {
          st = "failed"; detail = "签到失败 code=" + claim.code + " " + (claim.msg || "");
        }
      }
      const bal = await wbBalance(a.session);
      results.push({ name: a.name, status: st, remaining: bal, credits, detail });
    } catch (e) {
      results.push({ name: a.name, status: "failed", remaining: null, credits: null, detail: "查询失败：" + String((e && e.message) || e) });
    }
  }

  // 落盘（格式与工作台积分卡 parseCreditFile("workbuddy") 对齐）
  fs.mkdirSync(resultDir, { recursive: true });
  const outFile = path.join(resultDir, "last_result.json");
  fs.writeFileSync(outFile, JSON.stringify({ time: nowIso, results }, null, 2), "utf8");

  // 控制台报告
  console.log("");
  for (const r of results) {
    const bal = r.remaining != null ? "，余额 " + r.remaining : "";
    console.log("  [" + r.name + "] " + r.detail + bal);
  }
  const signedToday = results.some((r) => r.status === "success" || r.status === "already_claimed")
    && ymd(new Date()) === ymd(new Date(nowIso));
  console.log("");
  console.log(signedToday ? "✅ 今日已签到" : "⚠️ 今日未签到成功");
  console.log("结果已写入:", outFile);
}

main().catch((e) => { console.error("签到失败:", e.message); process.exit(1); });

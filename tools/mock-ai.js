// 本地 mock OpenAI 兼容服务：验证 http_post_stream → SSE → 前端 的链路，不消耗真实 token。
const http = require("http");
const PORT = 15001;
http.createServer(async (req, res) => {
  if (req.method !== "POST") { res.writeHead(405); res.end(); return; }
  let body = "";
  for await (const c of req) body += c;
  const j = JSON.parse(body || "{}");
  const userMsg = (j.messages || []).find((m) => m.role === "user");
  const hasKb = /资料\d/.test((userMsg && userMsg.content) || "");
  const answer = hasKb
    ? "根据本地知识库的枢纽资料，结论可归纳为三点：\n① 自托管的核心是数据主权与长期可迁移；\n② NAS 适合作为 WebDAV 文件底座；\n③ 知识层用 Markdown 保持设备独立。[资料1]"
    : "本地知识库里没有足够信息，我不编答案。";
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
  let i = 0;
  const timer = setInterval(() => {
    if (i >= answer.length) {
      clearInterval(timer);
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    const piece = answer.slice(i, i + 3);
    i += 3;
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
  }, 12);
  req.on("close", () => clearInterval(timer));
}).listen(PORT, () => console.log(`mock AI at http://localhost:${PORT}/v1/chat/completions`));

const fs = require("fs");
const http = require("http");
const path = require("path");
const os = require("os");
const { execFile, spawnSync } = require("child_process");

const PORT = Number(process.env.PORT) || 8080;
const PUBLIC_DIR = path.join(__dirname, "public");
const INDEX_FILE = path.join(PUBLIC_DIR, "index.html");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function hasFfmpeg() {
  const check = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
  return check.status === 0;
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function handleSmooth(req, res) {
  if (!hasFfmpeg()) {
    sendJson(res, 501, {
      error: "FFmpeg غير مثبت على السيرفر حالياً. أضف ffmpeg إلى Dockerfile لتفعيل معالجة الفيديو.",
    });
    return;
  }

  const fps = [30, 60, 120].includes(Number(req.headers["x-fps"]))
    ? Number(req.headers["x-fps"])
    : 60;
  const motion = req.headers["x-motion"] === "mci" ? "mci" : "blend";
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const inputPath = path.join(os.tmpdir(), `${id}-in.mp4`);
  const outputPath = path.join(os.tmpdir(), `${id}-out.mp4`);

  const writeStream = fs.createWriteStream(inputPath);
  req.pipe(writeStream);

  writeStream.on("error", () => {
    sendJson(res, 500, { error: "فشل حفظ ملف الفيديو المؤقت." });
  });

  writeStream.on("finish", () => {
    const filter =
      motion === "mci"
        ? `minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1`
        : `fps=${fps}`;

    const args = [
      "-y",
      "-i",
      inputPath,
      "-vf",
      filter,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      outputPath,
    ];

    execFile("ffmpeg", args, { maxBuffer: 1024 * 1024 * 20 }, (err) => {
      fs.unlink(inputPath, () => {});
      if (err || !fs.existsSync(outputPath)) {
        fs.unlink(outputPath, () => {});
        sendJson(res, 500, { error: "فشلت معالجة الفيديو عبر FFmpeg." });
        return;
      }

      res.writeHead(200, { "Content-Type": "video/mp4" });
      const stream = fs.createReadStream(outputPath);
      stream.pipe(res);
      stream.on("close", () => {
        fs.unlink(outputPath, () => {});
      });
    });
  });
}

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(reqUrl.pathname);

  if (req.method === "GET" && pathname === "/health") {
    sendJson(res, 200, { ok: true, ffmpeg: hasFfmpeg() });
    return;
  }

  if (req.method === "POST" && pathname === "/api/smooth") {
    handleSmooth(req, res);
    return;
  }

  let targetPath = pathname === "/" ? "/index.html" : pathname;
  const safePath = path.normalize(targetPath).replace(/^(\.\.[/\\])+/, "");
  let filePath = path.join(PUBLIC_DIR, safePath);

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = INDEX_FILE;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("index.html not found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(content);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on http://localhost:${PORT}`);
});

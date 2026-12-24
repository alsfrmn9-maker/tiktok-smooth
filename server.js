const fs = require("fs");
const http = require("http");
const path = require("path");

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

function createFallbackServer() {
  return http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    let targetPath = decodeURIComponent(reqUrl.pathname);

    if (targetPath === "/") {
      targetPath = "/index.html";
    }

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
}

function startServer() {
  let express;
  try {
    express = require("express");
  } catch (_) {
    express = null;
  }

  if (express) {
    const app = express();

    app.use(express.static(PUBLIC_DIR));

    app.get("/", (req, res) => {
      res.sendFile(INDEX_FILE, (err) => {
        if (err) {
          res.status(404).send("index.html not found");
        }
      });
    });

    app.get("/health", (req, res) => {
      res.status(200).json({ ok: true });
    });

    app.use((req, res) => {
      if (fs.existsSync(INDEX_FILE)) {
        res.sendFile(INDEX_FILE);
      } else {
        res.status(404).send("Not Found");
      }
    });

    app.listen(PORT, "0.0.0.0", () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });
    return;
  }

  const server = createFallbackServer();
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();

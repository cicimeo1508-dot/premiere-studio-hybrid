// Lightweight CEP Loopback Server (127.0.0.1:47123) bridging Premiere Studio Desktop Agent <-> Premiere Pro ExtendScript
/* global window, document, require, process */
(function () {
  var fs = require("fs");
  var http = require("http");
  var os = require("os");
  var path = require("path");
  var crypto = require("crypto");

  var PORT = Number(process.env.PMB_PORT || 47123);
  var baseDir = process.platform === "win32"
    ? (process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"))
    : path.join(os.homedir(), "Library", "Application Support");
  var configDir = path.join(baseDir, "premiere-mcp-bridge");
  var tokenFile = path.join(configDir, "token");

  function ensureToken() {
    try { fs.mkdirSync(configDir, { recursive: true }); } catch (e) {}
    try {
      var t = fs.readFileSync(tokenFile, "utf8").trim();
      if (t) return t;
    } catch (e) {}
    var fresh = crypto.randomBytes(24).toString("hex");
    try { fs.writeFileSync(tokenFile, fresh + "\n", "utf8"); } catch (e) {}
    return fresh;
  }

  var TOKEN = ensureToken();
  var hostError = null;

  function evalJsx(script) {
    return new Promise(function (resolve) {
      if (!window.__adobe_cep__) {
        return resolve(JSON.stringify({ ok: false, error: "CEP runtime unavailable" }));
      }
      window.__adobe_cep__.evalScript(script, function (res) {
        resolve(res);
      });
    });
  }

  function setStatus(html) {
    var el = document.getElementById("status");
    if (el) el.innerHTML = html;
  }

  var server = http.createServer(function (req, res) {
    res.setHeader("content-type", "application/json; charset=utf-8");
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, adapter: "cep", port: PORT, hostError: hostError }));
      return;
    }
    if (req.method === "POST" && req.url === "/run") {
      var hdr = String(req.headers["x-mcp-token"] || "").trim();
      if (hdr !== TOKEN) {
        res.writeHead(401);
        res.end(JSON.stringify({ ok: false, error: "Unauthorized token" }));
        return;
      }
      var raw = "";
      req.on("data", function (c) { raw += c; });
      req.on("end", function () {
        var body = {};
        try { body = JSON.parse(raw || "{}"); } catch (e) {}
        evalJsx(String(body.script || "")).then(function (out) {
          res.writeHead(200);
          res.end(out || JSON.stringify({ ok: false, error: "Empty ExtendScript response" }));
        });
      });
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ ok: false, error: "Not found" }));
  });

  server.on("error", function (err) {
    if (err && err.code === "EADDRINUSE") {
      setStatus('<span class="ok">✓ Cổng 47123 đang chạy sẵn</span><br>Premiere Bridge đã sẵn sàng nhận lệnh từ Desktop Agent.');
    } else {
      hostError = String(err && err.message ? err.message : err);
      setStatus('<span class="err">Lỗi khởi động cổng ' + PORT + ':</span> ' + hostError);
    }
  });

  server.listen(PORT, "127.0.0.1", function () {
    setStatus('<span class="ok">✓ Đã sẵn sàng trên 127.0.0.1:' + PORT + '</span><br>Giữ panel này mở để Desktop Agent điều khiển Premiere Pro.');
  });
})();

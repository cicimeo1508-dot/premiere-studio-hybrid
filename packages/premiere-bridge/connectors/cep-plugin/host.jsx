// Minimal ExtendScript Host Runtime for Premiere Studio Hybrid Connector (Premiere Pro 2020-2026)
function __fail(msg) {
  throw new Error(String(msg || "ExtendScript error"));
}

function __seqFps(s) {
  try {
    var tpf = Number(s.timebase);
    if (tpf > 0) return Math.round((254016000000 / tpf) * 100) / 100;
  } catch (e) {}
  return 30;
}

function __tc(s, sec) {
  var fps = Math.max(1, Math.round(__seqFps(s)));
  var totalFrames = Math.max(0, Math.round(Number(sec || 0) * fps));
  var ff = totalFrames % fps;
  var totalSec = Math.floor(totalFrames / fps);
  var ss = totalSec % 60;
  var mm = Math.floor(totalSec / 60) % 60;
  var hh = Math.floor(totalSec / 3600);
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  return pad(hh) + ":" + pad(mm) + ":" + pad(ss) + ":" + pad(ff);
}

function __qeSeq() {
  app.enableQE();
  return qe.project.getActiveSequence();
}

function __undoIndex() {
  return null;
}

function __json(v) {
  if (v === null || v === undefined) return "null";
  var t = typeof v;
  if (t === "number") return isFinite(v) ? String(v) : "null";
  if (t === "boolean") return v ? "true" : "false";
  if (t === "string") {
    return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t") + '"';
  }
  if (v instanceof Array) {
    var arr = [];
    for (var i = 0; i < v.length; i++) arr.push(__json(v[i]));
    return "[" + arr.join(",") + "]";
  }
  var out = [];
  for (var k in v) {
    if (v.hasOwnProperty(k)) out.push(__json(String(k)) + ":" + __json(v[k]));
  }
  return "{" + out.join(",") + "}";
}

function __mcpRun(fn) {
  try {
    var data = fn();
    return __json({ ok: true, data: data === undefined ? null : data });
  } catch (e) {
    return __json({ ok: false, error: String(e && e.message ? e.message : e) });
  }
}

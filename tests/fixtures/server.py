import base64
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII="
)
PNG_RED_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mP8//8/AwAI+wXqWaCkkgAAAABJRU5ErkJggg=="
)

class H(BaseHTTPRequestHandler):



    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass
    def send_body(self, code, body, ctype="text/html"):
        data = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def do_POST(self):
        p = self.path.split("?")[0]
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(length)
        if p == "/geo":
            data = b'{"location":{"lat":51.5074,"lng":-0.1278},"accuracy":40}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        else:
            self.send_body(404, "not found", "text/plain")
    def do_GET(self):
        p = self.path.split("?")[0]
        if p == "/redirect.html":
            self.send_response(302)
            self.send_header("Location", "/target.html")
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif p == "/slow.html":
            time.sleep(5)
            self.send_body(200, "<html><head><title>Slow Page</title></head><body>slow</body></html>")
        elif p == "/normal.html":
            self.send_body(200, "<html><head><title>Normal Page</title></head><body>normal</body></html>")
        elif p == "/target.html":
            self.send_body(200, "<html><head><title>Target Page</title></head><body>target</body></html>")
        elif p == "/subfail.html":
            self.send_body(200, '<html><head><title>Subfail Page</title></head><body><h1>subfail</h1><img src="http://nonexistent.invalid/x.png" width="10" height="10"></body></html>')
        elif p == "/iframe.html":
            self.send_body(200, '<html><head><title>Iframe Page</title></head><body><h1>outer</h1><iframe src="/normal.html" width="300" height="150"></iframe></body></html>')
        elif p in ("/favicon.ico", "/favicon2.ico"):
            body = PNG_RED_1X1 if p == "/favicon2.ico" else PNG_1X1
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif p == "/favicon.html":
            self.send_body(200, '<html><head><title>Favicon A</title><link rel="icon" href="/favicon.ico"></head><body>A</body></html>')
        elif p == "/favicon2.html":
            self.send_body(200, '<html><head><title>Favicon B</title><link rel="icon" href="/favicon2.ico"></head><body>B</body></html>')
        elif p == "/storage.html":
            self.send_body(200, "<html><head><title>Storage Page</title></head><body>storage</body></html>")
        elif p == "/download.txt":
            body = b"hello downloads\n"
            self.send_response(200)
            self.send_header("Content-Disposition", 'attachment; filename="hello.txt"')
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif p == "/download-slow.txt":
            total = 10000
            self.send_response(200)
            self.send_header("Content-Disposition", 'attachment; filename="slow.bin"')
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(total))
            self.end_headers()
            chunk = b"x" * 1000
            for _ in range(total // len(chunk)):
                self.wfile.write(chunk)
                self.wfile.flush()
                time.sleep(0.8)
        elif p == "/download-broken.txt":




            import gzip
            raw = b"corrupt-gzip-deflate payload\n" * 16
            body = bytearray(gzip.compress(raw))


            body[10:-8] = b"\x00" * (len(body) - 18)
            body = bytes(body)
            self.send_response(200)
            self.send_header("Content-Disposition", 'attachment; filename="broken.txt"')
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            self.wfile.flush()
            time.sleep(0.2)
        elif p == "/permissions.html":
            self.send_body(200, """<html><head><title>Permissions Page</title></head><body>
<div id="geo" style="width:600px;height:110px;background:#36c;margin:8px;color:#fff;font-size:28px">GEO</div>
<div id="notify" style="width:600px;height:110px;background:#63c;margin:8px;color:#fff;font-size:28px">NOTIFY</div>
<div id="cam" style="width:600px;height:110px;background:#c63;margin:8px;color:#fff;font-size:28px">CAM</div>
<div id="mic" style="width:600px;height:110px;background:#6c3;margin:8px;color:#fff;font-size:28px">MIC</div>
<script>
window.__geoCalls = 0;
window.__geo = function () {
  window.__geoCalls++;
  return new Promise(function (resolve) {
    navigator.geolocation.getCurrentPosition(
      function (pos) { resolve({ ok: true, code: 0 }); },
      function (err) { resolve({ ok: false, code: err.code, message: String(err.message || "") }); },
      { timeout: 4000 }
    );
  });
};
window.__notify = function () {
  return Notification.requestPermission().then(function (state) { return state; });
};
window.__media = function (kind) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return Promise.resolve({ ok: false, name: "NoMediaDevices", message: "mediaDevices unavailable" });
  }
  var constraints = kind === "cam" ? { video: true } : { audio: true };
  return navigator.mediaDevices.getUserMedia(constraints).then(function (stream) {
    stream.getTracks().forEach(function (t) { t.stop(); });
    return { ok: true, name: "" };
  }).catch(function (e) {
    return { ok: false, name: String((e && e.name) || "Error"), message: String((e && e.message) || e) };
  });
};
document.getElementById('geo').onclick = function () { window.__geoResult = window.__geo(); };
document.getElementById('notify').onclick = function () { window.__notifyResult = window.__notify(); };
document.getElementById('cam').onclick = function () { window.__camResult = window.__media('cam'); };
document.getElementById('mic').onclick = function () { window.__micResult = window.__media('mic'); };
</script></body></html>""")
        elif p == "/beforeunload.html":
            self.send_body(200, """<html><head><title>BeforeUnload</title></head><body>
<script>window.addEventListener("beforeunload", function (e) { e.preventDefault(); e.returnValue = ""; });</script>
beforeunload</body></html>""")
        elif p == "/bare/page.html":
            self.send_body(200, "<html><head><title>Bare</title></head><body>bare</body></html>")
        elif p == "/control.html":
            self.send_body(200, """<html><head><title>Control Page</title></head><body>
<h1 id="heading">Lorem ipsum</h1>
<p id="text">Alpha BETA alpha dolor sit amet</p>
</body></html>""")
        elif p == "/spa.html":
            self.send_body(200, """<html><head><title>SPA Page</title></head><body>
<div id="push" style="width:600px;height:110px;background:#36c;margin:8px;color:#fff;font-size:28px">PUSHSTATE</div>
<div id="replace" style="width:600px;height:110px;background:#c63;margin:8px;color:#fff;font-size:28px">REPLACESTATE</div>
<a href="#anchor1" style="display:block;width:600px;height:110px;background:#3a3;margin:8px;color:#fff;font-size:28px">HASHLINK</a>
<script>
document.getElementById('push').onclick=function(){history.pushState({n:1},'','/spa.html?pushed=1');};
document.getElementById('replace').onclick=function(){history.replaceState({n:2},'','/spa.html?replaced=1');};
</script></body></html>""")
        else:
            self.send_body(404, "<html><head><title>Missing</title></head><body>not found</body></html>")

ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("NAV_PORT", "18766"))), H).serve_forever()

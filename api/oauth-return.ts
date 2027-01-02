/// <reference types="node" />

// Landing page for Google/GitHub identity sign-in started from a native
// shell. Supabase redirects here with the session in the URL fragment.
// This page never sends the fragment to a server: it hands it back to the
// app via the projectx:// deep link (Android Companion) and shows a
// copyable return link as the desktop fallback (paste it into project.X).
export default function handler(_request: any, response: any) {
  response.status(200).setHeader('Content-Type', 'text/html; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Return to project.X</title>
<style>body{margin:0;display:grid;place-items:center;min-height:100vh;background:#07080d;color:#f4f7fb;font:16px system-ui;padding:20px;box-sizing:border-box}
.box{max-width:560px;width:100%;padding:32px;border:1px solid #2ee2f0;background:#0d1119;box-sizing:border-box}
h1{font-size:28px;margin:0 0 12px}p{color:#aab4c2;line-height:1.55}
a.btn,button{display:inline-block;margin:10px 8px 0 0;padding:12px 18px;border:1px solid #ff2e88;background:#ff2e88;color:#fff;font-weight:700;text-decoration:none;cursor:pointer}
button{background:transparent;color:#2ee2f0;border-color:#2ee2f0}
code{display:block;margin-top:16px;padding:12px;background:#07080d;border:1px solid #26303f;word-break:break-all;font-size:11px;color:#8fa3b8;max-height:96px;overflow:auto}</style></head>
<body><div class="box">
<h1>Signed in. Return to project.X</h1>
<p id="status">Opening the project.X app…</p>
<p>On your phone the app should open automatically. On Windows, copy the return link below, go back to project.X, and paste it into the sign-in panel.</p>
<a class="btn" id="open" href="#">Open project.X</a>
<button type="button" id="copy">Copy return link</button>
<code id="link"></code>
</div>
<script>
var hash = window.location.hash || '';
var deepLink = 'projectx://auth' + hash;
document.getElementById('open').href = deepLink;
document.getElementById('link').textContent = deepLink;
document.getElementById('copy').addEventListener('click', function () {
  var done = function () { document.getElementById('status').textContent = 'Return link copied. Paste it into project.X to finish signing in.'; };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(deepLink).then(done, done);
  else done();
});
if (hash.indexOf('access_token=') !== -1 || hash.indexOf('error') !== -1) {
  window.location.href = deepLink;
} else {
  document.getElementById('status').textContent = 'No sign-in result was returned. Close this tab and try again from project.X.';
}
</script></body></html>`)
}

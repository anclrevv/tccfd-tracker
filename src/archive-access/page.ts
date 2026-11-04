const LOGIN_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/** All interpolated values come from the fixed two-path allowlist. */
export function safeArchiveNext(value: string | null): "/history" | "/analytics" {
  return value === "/analytics" ? "/analytics" : "/history";
}

export function archiveLoginPage(next: "/history" | "/analytics", invalid = false, locked = false): Response {
  const body = `<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light">
<title>TWFET｜歷史資料登入</title><style>
:root{font-family:system-ui,-apple-system,"Noto Sans TC",sans-serif;color:#17344a;background:#104659}
*{box-sizing:border-box}body{min-height:100dvh;margin:0;display:grid;place-items:center;padding:24px;background:linear-gradient(140deg,#12354c,#086b80)}
main{width:min(100%,440px);background:#fff;border-radius:22px;padding:clamp(24px,5vw,42px);box-shadow:0 18px 60px #072d3b4d}
.brand{font-weight:800;letter-spacing:.1em;color:#08728d;margin:0 0 20px}h1{font-size:clamp(26px,6vw,34px);margin:0 0 8px}p{line-height:1.6;color:#526776;margin:0 0 26px}
label{display:block;font-weight:650;margin:18px 0 7px}input{width:100%;min-height:48px;border:1px solid #a9c2cf;border-radius:10px;padding:10px 13px;font:inherit;color:#17344a}
input:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid #0395c5;outline-offset:3px}button{width:100%;min-height:50px;margin-top:25px;border:0;border-radius:10px;background:#066d89;color:#fff;font:inherit;font-weight:750;cursor:pointer}
.error{color:#aa2635;background:#fff2f3;padding:11px;border-radius:8px;margin:14px 0 0}.back{display:inline-block;margin-top:20px;color:#075f77;text-decoration:underline}
</style></head><body><main><p class="brand">TWFET</p><h1>歷史資料登入</h1><p>登入後可查看歷史案件與進階分析。即時總覽不需要登入。</p>
<form method="post" action="/archive/login" autocomplete="on"><input type="hidden" name="next" value="${next}">
<label for="username">帳號</label><input id="username" name="username" type="text" autocomplete="username" required maxlength="64">
<label for="password">密碼</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256">
${locked ? '<p class="error" role="alert">登入嘗試次數過多，請稍後再試。</p>' : invalid ? '<p class="error" role="alert">帳號或密碼不正確。</p>' : ""}
<button type="submit">登入</button></form><a class="back" href="/">返回即時總覽</a></main></body></html>`;
  return new Response(body, { status: locked ? 429 : invalid ? 401 : 200, headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": LOGIN_CSP,
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
    ...(locked ? { "Retry-After": "900" } : {}),
  } });
}

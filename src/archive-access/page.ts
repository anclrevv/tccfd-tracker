import { BRAND_NAME, BRAND_SHORT, BRAND_ZH } from "../dashboard/templates";

const LOGIN_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/** Only allow fixed archive paths and an optional canonical source slug. */
export function safeArchiveNext(value: string | null): string {
  if (value && /^\/history\?source_id=[a-z0-9-]{1,64}$/u.test(value)) return value;
  return value === "/analytics" ? "/analytics" : "/history";
}

export function archiveLoginPage(next: string, invalid = false, locked = false): Response {
  next = safeArchiveNext(next);
  const body = `<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="theme-color" content="#0b3b46">
<title>${BRAND_SHORT}｜歷史資料登入</title><style>
:root{--ink:#10272d;--muted:#63767b;--paper:#f3f6f3;--line:#d9e3df;--brand:#0b3b46;--brand-2:#126277;--accent:#ef6a3a;font-family:Inter,ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans TC",sans-serif;color:var(--ink);background:var(--paper);font-synthesis:none}
*{box-sizing:border-box}body{min-width:320px;min-height:100dvh;margin:0;display:flex;flex-direction:column;background:radial-gradient(circle at 80% -10%,#d9ebe7 0,transparent 30rem),var(--paper)}
.site-header{min-height:76px;display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.75rem clamp(1rem,4vw,4rem);color:#fff;background:var(--brand);border-bottom:3px solid var(--accent)}
.brand-wrap{display:flex;align-items:center;gap:.75rem;min-width:0;color:#fff;text-decoration:none}.brand-mark{display:grid;place-items:center;flex:none;width:42px;height:42px;border-radius:13px;background:var(--accent);font-size:1.6rem;font-weight:900;box-shadow:inset 0 0 0 1px rgba(255,255,255,.35)}
.brand-name strong{display:block;font-size:clamp(1.05rem,2vw,1.6rem);line-height:1.16;letter-spacing:-.03em}.brand-name small{display:block;margin-top:.08rem;color:#c6dcdf;font-size:.62rem;letter-spacing:.04em}.eyebrow{display:block;margin:0 0 .12rem;color:#a9c8ce;font-size:.64rem;font-weight:850;letter-spacing:.16em}
.header-link{flex:none;padding:.55rem .75rem;border:1px solid rgba(255,255,255,.18);border-radius:9px;color:#d9e8e9;font-size:.78rem;font-weight:750;text-decoration:none}.header-link:hover{background:rgba(255,255,255,.1);color:#fff}
main{display:grid;place-items:center;flex:1;width:100%;padding:clamp(1.5rem,5vw,4rem) 1rem}.login-card{width:min(100%,440px);padding:clamp(1.5rem,5vw,2.5rem);background:#fff;border:1px solid var(--line);border-radius:18px;box-shadow:0 18px 52px rgba(21,51,55,.09)}
.section-kicker{margin:0 0 .4rem;color:var(--brand-2);font-size:.68rem;font-weight:850;letter-spacing:.16em}h1{margin:0 0 .45rem;font-size:clamp(1.6rem,5vw,2.15rem);line-height:1.12;letter-spacing:-.04em}.intro{margin:0 0 1.4rem;color:var(--muted);font-size:.86rem;line-height:1.65}
label{display:block;margin:1rem 0 .4rem;font-size:.82rem;font-weight:750}input{width:100%;min-height:48px;padding:.7rem .8rem;border:1px solid #cbd7d3;border-radius:10px;background:#fff;color:var(--ink);font:inherit;font-size:1rem}input:hover{border-color:#97b3b1}
input:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid rgba(239,106,58,.45);outline-offset:2px}button{width:100%;min-height:48px;margin-top:1.4rem;padding:.65rem .9rem;border:0;border-radius:10px;background:var(--brand-2);color:#fff;font:inherit;font-weight:800;cursor:pointer}button:hover{background:var(--brand)}
.error{margin:1rem 0 0;padding:.75rem .85rem;border:1px solid #f3c2bb;border-radius:9px;background:#fff1ee;color:#9a361d;font-size:.82rem;line-height:1.5}.card-note{margin:1.1rem 0 0;color:var(--muted);font-size:.75rem;line-height:1.55}
footer{padding:1rem;text-align:center;color:var(--muted);font-size:.7rem;line-height:1.6}footer p{margin:0}@media(max-width:600px){.site-header{align-items:flex-start}.brand-name strong{font-size:1rem}.brand-name small{max-width:18rem}.header-link{font-size:.7rem}.login-card{padding:1.5rem}}@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important}}
</style></head><body><header class="site-header"><a class="brand-wrap" href="/" aria-label="${BRAND_SHORT} 首頁"><span class="brand-mark" aria-hidden="true">十</span><span class="brand-name"><span class="eyebrow">${BRAND_SHORT}</span><strong>${BRAND_NAME}</strong><small>${BRAND_ZH}</small></span></a><a class="header-link" href="/">即時總覽</a></header>
<main><section class="login-card" aria-labelledby="loginTitle"><p class="section-kicker">${BRAND_SHORT} · ARCHIVE ACCESS</p><h1 id="loginTitle">歷史資料登入</h1><p class="intro">登入後可查看歷史案件與進階分析。即時總覽不需要登入。</p>
<form method="post" action="/archive/login" autocomplete="on"><input type="hidden" name="next" value="${next}">
<label for="username">帳號</label><input id="username" name="username" type="text" autocomplete="username" required maxlength="64">
<label for="password">密碼</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256">
${locked ? '<p class="error" role="alert">登入嘗試次數過多，請稍後再試。</p>' : invalid ? '<p class="error" role="alert">帳號或密碼不正確。</p>' : ""}
<button type="submit">登入</button></form><p class="card-note">此入口僅供查詢歷史資料。即時案件可直接從首頁查看。</p></section></main>
<footer><p>資料來源：各縣市消防局／政府公開即時資訊</p><p>本系統非各縣市消防局官方服務。</p></footer></body></html>`;
  return new Response(body, { status: locked ? 429 : invalid ? 401 : 200, headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": LOGIN_CSP,
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY",
    ...(locked ? { "Retry-After": "900" } : {}),
  } });
}

/** Keep the browser session intact if D1 could not confirm revocation. */
export function archiveLogoutProblemPage(): Response {
  const body = `<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><meta name="theme-color" content="#0b3b46"><title>${BRAND_SHORT}｜登出暫時失敗</title><style>
:root{font-family:Inter,ui-sans-serif,-apple-system,"Noto Sans TC",sans-serif;color:#10272d;background:#f3f6f3}*{box-sizing:border-box}body{min-height:100dvh;margin:0;display:grid;place-items:center;padding:1rem;background:radial-gradient(circle at 80% -10%,#d9ebe7 0,transparent 30rem),#f3f6f3}
main{width:min(100%,440px);padding:2rem;background:#fff;border:1px solid #d9e3df;border-radius:18px;box-shadow:0 18px 52px rgba(21,51,55,.09)}.brand{margin:0 0 .5rem;color:#126277;font-size:.68rem;font-weight:850;letter-spacing:.16em}h1{margin:0 0 .7rem;font-size:clamp(1.5rem,5vw,2rem)}p{color:#63767b;line-height:1.6}button{min-height:48px;width:100%;margin-top:.8rem;border:0;border-radius:10px;background:#126277;color:#fff;font:inherit;font-weight:800;cursor:pointer}button:focus-visible,a:focus-visible{outline:3px solid rgba(239,106,58,.45);outline-offset:2px}a{display:inline-block;margin-top:1rem;color:#126277}
</style></head><body><main><p class="brand">${BRAND_SHORT} · ARCHIVE ACCESS</p><h1>登出暫時失敗</h1><p>目前無法確認工作階段已撤銷。請稍後重試登出。</p><form method="post" action="/archive/logout"><button type="submit">重試登出</button></form><a href="/history">返回歷史頁</a></main></body></html>`;
  return new Response(body, { status: 503, headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": LOGIN_CSP,
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY", "Retry-After": "3",
  } });
}

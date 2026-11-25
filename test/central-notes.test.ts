import { expect, it } from "vitest";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import { reconcileCases } from "../src/cases/reconcile";

it("protects new shared notes with the central archive session", async () => {
  const base="https://tracker.example";
  const secured={...env,ARCHIVE_LOGIN_ENABLED:"true",ARCHIVE_AUTH_MODE:"central",ARCHIVE_SITE_ID:"fd-site",
    ARCHIVE_SITE_SECRET:"a".repeat(64),AUTH:{authenticate:async()=>({ok:true,userId:"note-fixture",status:"active",allowed:true})}} as unknown as Env;
  await env.DB.prepare("INSERT INTO fd_archive_users(central_user_id,active) VALUES('note-fixture',1)").run();
  await reconcileCases(env.DB,[{acceptedAt:"2026-09-16T07:05:45.000Z",caseClass:"緊急救護",caseType:"synthetic-note",
    district:"測試區",locationRaw:"測試",locationNormalized:"測試",dispatchUnits:["測試"],rawStatus:"已出動",
    normalizedStatus:"DISPATCHED",sourceCaseId:null}],"2026-09-16T07:06:00.000Z",{missingThreshold:3,telegramEnabled:false});
  const row=await env.DB.prepare("SELECT id FROM cases WHERE case_type='synthetic-note'").first<{id:string}>();
  expect(row).not.toBeNull();
  const path=`/api/v1/archive/cases/${encodeURIComponent(row!.id)}/note`;
  const call=(method:string,cookie?:string,origin?:string,body?:object)=>worker.fetch(new Request(base+path,{method,
    headers:{...(cookie?{cookie}:{}),...(origin?{origin}:{}),...(body?{"content-type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})}),secured);
  expect((await call("GET")).status).toBe(401);
  expect((await call("PUT",undefined,base,{note:"x",revision:0})).status).toBe(401);
  const login=await worker.fetch(new Request(base+"/archive/login",{method:"POST",
    headers:{origin:base,"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({username:"fixture",password:"fixture-password",next:"/history"})}),secured);
  expect(login.status).toBe(303);
  const cookie=login.headers.get("set-cookie")!.split(";",1)[0]!;
  expect((await call("PUT",cookie,"https://evil.example",{note:"x",revision:0})).status).toBe(403);
  const saved=await call("PUT",cookie,base,{note:"測試",revision:0});expect(saved.status).toBe(200);
  expect(saved.headers.get("cache-control")).toBe("no-store");
  expect((await call("PUT",cookie,base,{note:"stale",revision:0})).status).toBe(409);
  const result=await call("GET",cookie);expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({data:{note:"測試",revision:1}});
  await env.DB.prepare("UPDATE fd_archive_users SET active=0 WHERE central_user_id='note-fixture'").run();
  expect((await call("GET",cookie)).status).toBe(401);
  expect((await call("PUT",cookie,base,{note:"x",revision:1})).status).toBe(401);
});

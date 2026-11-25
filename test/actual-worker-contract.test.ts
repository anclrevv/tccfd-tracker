// Copy to test/actual-worker-contract.test.ts in a disposable TCCFD copy.
// This exercises the complete original Worker with the local candidate files.
import { expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import { reconcileCases } from "../src/cases/reconcile";

it("protects archived details while active details remain public", async () => {
  const sample = {
    acceptedAt: "2026-09-16T07:05:45.000Z", caseClass: "緊急救護", caseType: "synthetic",
    district: "測試區", locationRaw: "測試地址", locationNormalized: "測試地址",
    dispatchUnits: ["測試"], rawStatus: "已出動", normalizedStatus: "DISPATCHED" as const, sourceCaseId: null,
  };
  await reconcileCases(env.DB, [sample], "2026-09-16T07:06:00.000Z", { missingThreshold: 3, telegramEnabled: false });
  const row = await env.DB.prepare("SELECT id FROM cases WHERE case_type = 'synthetic'").first<{id:string}>();
  expect(row).not.toBeNull();
  const secured = { ...env, ARCHIVE_LOGIN_ENABLED: "true", ARCHIVE_AUTH_MODE: "central", ARCHIVE_SITE_ID: "fd-site",
    ARCHIVE_SITE_SECRET: "a".repeat(64), AUTH: { authenticate: async () => ({ok:false, code:"invalid"}) } } as unknown as Env;
  const get = (path: string, cookie?: string) => worker.fetch(new Request("https://tracker.example" + path, cookie ? {headers:{cookie}} : {}), secured);
  expect((await get("/api/v1/cases?listing_state=ACTIVE&limit=1")).status).toBe(200);
  expect((await get(`/api/v1/cases/${row!.id}`)).status).toBe(200);
  expect((await get(`/api/v1/cases/${row!.id}/events`)).status).toBe(200);
  await env.DB.prepare("UPDATE cases SET listing_state = 'NOT_LISTED' WHERE id = ?").bind(row!.id).run();
  expect((await get("/api/v1/archive/cases")).status).toBe(401);
  expect((await get(`/api/v1/cases/${row!.id}`)).status).toBe(404);
  expect((await get(`/api/v1/cases/${row!.id}/events`)).status).toBe(404);
  const token = "b".repeat(64);
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))), b => b.toString(16).padStart(2,"0")).join("");
  await env.DB.prepare("INSERT INTO fd_archive_users(central_user_id,active) VALUES('fixture',1)").run();
  await env.DB.prepare("INSERT INTO fd_central_archive_sessions(token_hash,central_user_id,created_at,expires_at) VALUES(?, 'fixture', ?, ?)").bind(digest,Date.now(),Date.now()+60000).run();
  const cookie = `__Host-twfet_archive=${token}`;
  for (const suffix of ["", "/events"]) {
    const response = await get(`/api/v1/cases/${row!.id}${suffix}`,cookie);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
});

it("keeps Cloudflare Access and archive sessions as independent boundaries", async () => {
  const issuer="https://fixture.cloudflareaccess.com", audience="fixture-policy";
  const pair=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,
    publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]) as CryptoKeyPair;
  const jwk=await crypto.subtle.exportKey("jwk",pair.publicKey);
  const encode=(value:unknown)=>btoa(JSON.stringify(value)).replace(/=/gu,"").replace(/\+/gu,"-").replace(/\//gu,"_");
  const token=async(aud:string)=>{
    const body=`${encode({alg:"RS256",kid:"fixture-key",typ:"JWT"})}.${encode({iss:issuer,aud,exp:Math.floor(Date.now()/1000)+300,sub:"fixture"})}`;
    const signature=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",pair.privateKey,new TextEncoder().encode(body));
    const encoded=btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/=/gu,"").replace(/\+/gu,"-").replace(/\//gu,"_");
    return `${body}.${encoded}`;
  };
  const valid=await token(audience), wrongAudience=await token("other-policy");
  const secured={...env,OPS_ACCESS_ENABLED:"true",OPS_ACCESS_ISSUER:issuer,OPS_ACCESS_AUDIENCE:audience,
    ARCHIVE_LOGIN_ENABLED:"true",ARCHIVE_AUTH_MODE:"central",ARCHIVE_SITE_ID:"fd-site",ARCHIVE_SITE_SECRET:"a".repeat(64),
    AUTH:{authenticate:async()=>({ok:false,code:"invalid"})}} as unknown as Env;
  const raw="c".repeat(64);
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw))), b=>b.toString(16).padStart(2,"0")).join("");
  await env.DB.prepare("INSERT INTO fd_archive_users(central_user_id,active) VALUES('ops-fixture',1)").run();
  await env.DB.prepare("INSERT INTO fd_central_archive_sessions(token_hash,central_user_id,created_at,expires_at) VALUES(?,'ops-fixture',?,?)").bind(hash,Date.now(),Date.now()+60000).run();
  const cookie=`__Host-twfet_archive=${raw}`;
  vi.stubGlobal("fetch",async(input:RequestInfo | URL)=>{
    const url=input instanceof Request ? input.url : String(input);
    if(url!==`${issuer}/cdn-cgi/access/certs`) throw new Error("unexpected external request");
    return Response.json({keys:[{...jwk,kid:"fixture-key",alg:"RS256",use:"sig"}]});
  });
  try {
    const call=(path:string,headers:Record<string,string>={})=>worker.fetch(new Request(`https://tracker.example${path}`,{headers}),secured);
    expect((await call("/ops/monitoring",{cookie})).status).toBe(401);
    expect((await call("/ops/monitoring",{"CF-Access-Jwt-Assertion":wrongAudience})).status).toBe(403);
    const ops=await call("/ops/monitoring",{"CF-Access-Jwt-Assertion":valid});
    expect(ops.status).toBe(200);expect(ops.headers.get("cache-control")).toBe("no-store");
    expect(await ops.text()).toContain("Operations Monitoring");
    expect((await call("/history",{"CF-Access-Jwt-Assertion":valid})).status).toBe(303);
    expect((await call("/history",{cookie})).status).toBe(200);
    expect((await call("/ops/monitoring/api/summary",{cookie})).status).toBe(401);
    expect((await call("/ops/monitoring/api/summary",{"CF-Access-Jwt-Assertion":valid})).status).toBe(200);
  } finally {vi.unstubAllGlobals();}
});

it("closes all operations routes when Access configuration is missing or invalid", async () => {
  const configurations = [
    { OPS_ACCESS_ENABLED: "false", OPS_ACCESS_ISSUER: "https://fixture.cloudflareaccess.com", OPS_ACCESS_AUDIENCE: "fixture-policy" },
    { OPS_ACCESS_ENABLED: "true", OPS_ACCESS_ISSUER: "", OPS_ACCESS_AUDIENCE: "fixture-policy" },
    { OPS_ACCESS_ENABLED: "true", OPS_ACCESS_ISSUER: "https://fixture.cloudflareaccess.com", OPS_ACCESS_AUDIENCE: "" },
    { OPS_ACCESS_ENABLED: "true", OPS_ACCESS_ISSUER: "not-an-issuer", OPS_ACCESS_AUDIENCE: "fixture-policy" },
  ];
  for (const config of configurations) {
    for (const path of ["/ops/monitoring", "/ops/monitoring/api/summary", "/ops/monitoring/heartbeat"]) {
      const response = await worker.fetch(new Request(`https://tracker.example${path}`, {
        headers: { "CF-Access-Jwt-Assertion": "synthetic-token", cookie: "__Host-twfet_archive=synthetic" },
      }), { ...env, ...config } as Env);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  }
});

it("logs in through the real fd Worker and reads the protected archive", async () => {
  const base = "https://tracker.example";
  const secured = { ...env, ARCHIVE_LOGIN_ENABLED: "true", ARCHIVE_AUTH_MODE: "central", ARCHIVE_SITE_ID: "fd-site",
    ARCHIVE_SITE_SECRET: "a".repeat(64), AUTH: { authenticate: async (input: {username:string;password:string}) =>
      input.username === "fixture" && input.password === "synthetic-password"
        ? {ok:true, userId:"central-fixture", status:"active", allowed:true}
        : {ok:false, code:"invalid"} } } as unknown as Env;
  await env.DB.prepare("INSERT INTO fd_archive_users(central_user_id,active) VALUES('central-fixture',1)").run();
  await reconcileCases(env.DB, [{ acceptedAt:"2026-09-16T07:05:45.000Z", caseClass:"緊急救護", caseType:"fixture-archived",
    district:"測試區", locationRaw:"測試地址", locationNormalized:"測試地址", dispatchUnits:["測試"], rawStatus:"已出動",
    normalizedStatus:"DISPATCHED", sourceCaseId:null }], "2026-09-16T07:06:00.000Z", {missingThreshold:3,telegramEnabled:false});
  await env.DB.prepare("UPDATE cases SET listing_state='NOT_LISTED' WHERE case_type='fixture-archived'").run();
  const get = (path:string, cookie?:string) => worker.fetch(new Request(base+path, cookie ? {headers:{cookie}} : {}), secured);
  const post = (path:string, body:URLSearchParams, cookie?:string) => worker.fetch(new Request(base+path, {method:"POST",
    headers:{origin:base,"content-type":"application/x-www-form-urlencoded",...(cookie ? {cookie} : {})},body}), secured);
  expect((await get("/history")).status).toBe(303);
  expect((await get("/api/v1/archive/cases?date=2026-09-16")).status).toBe(401);
  expect((await post("/archive/login", new URLSearchParams({username:"fixture",password:"wrong",next:"/history"}))).status).toBe(401);
  const login = await post("/archive/login", new URLSearchParams({username:"fixture",password:"synthetic-password",next:"/history"}));
  expect(login.status).toBe(303);
  expect(login.headers.get("location")).toBe("/history");
  const cookie = login.headers.get("set-cookie")!.split(";",1)[0]!;
  expect(cookie).toMatch(/^__Host-twfet_archive=[a-f0-9]{64}$/u);
  for (const page of ["/history", "/analytics"]) expect((await get(page,cookie)).status).toBe(200);
  const cases = await get("/api/v1/archive/cases?date=2026-09-16&limit=10",cookie);
  expect(cases.status).toBe(200);
  expect(cases.headers.get("cache-control")).toBe("no-store");
  expect((await cases.json() as {data:Array<{case_type:string}>}).data.some(item => item.case_type === "fixture-archived")).toBe(true);
  for (const path of ["/api/v1/archive/stats/daily?date=2026-09-16", "/api/v1/archive/stats/analytics?days=30"]) {
    const result = await get(path,cookie);
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
  }
  expect((await post("/archive/logout",new URLSearchParams(),cookie)).status).toBe(303);
  expect((await get("/api/v1/archive/cases?date=2026-09-16",cookie)).status).toBe(401);
});

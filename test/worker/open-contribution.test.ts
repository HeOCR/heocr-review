import { env } from "cloudflare:workers";
import { expect, it, vi } from "vitest";
import { CONTRIBUTOR_API } from "../../src/shared/contributor";
import { OPEN_CONSENT_VERSION, openConsentHash } from "../../src/shared/open-contribution";
import { publicRatingKey } from "../../src/shared/public-round";
import { contributorRoot, hash } from "../../src/worker/contributor/config";
import { base64url } from "../../src/worker/crypto";
import { openTrainWriterId } from "../../src/worker/contributor/open-intake";
import type { Env } from "../../src/worker/env";
import { handle } from "../../src/worker/index";
import { Client } from "./helpers";

const exec = {waitUntil(){}} as unknown as ExecutionContext;
const origin = "http://localhost";
const opted = {version:OPEN_CONSENT_VERSION,language:"en",copySha256:openConsentHash("en"),accept:true};
const flags = {OPEN_CONTRIBUTION_ENABLED:"1",RATERS_HW_ONLY:"1",HW_RATING_ENABLED:"1",CONTRIBUTOR_APP_ENABLED:"1"};
const request = (client: Client,path: string,body?: object,extra: Partial<Env> = {},method=body ? "POST" : "GET") =>
  handle(new Request(origin+path,{method,body:body ? JSON.stringify(body) : undefined,
    headers:{origin,cookie:client.cookie,"content-type":"application/json"}}),{...env,...flags,...extra},exec);

it("lets consented users rate the admitted bytes only and retains excluded answers",async () => {
  const volunteer = new Client(), admin = new Client();
  const id = await volunteer.signIn("open-rater"), owner = await admin.signIn("open-admin");
  const settings = {ADMIN_REVIEWER_IDS:owner};
  const bytes = "invented image fixture", sha = await hash(bytes);
  const key = publicRatingKey("open-round",sha,"image/png")!;
  for (const [round,path] of [["open-round",key],["targeted-round","hw-rating/targeted-round/secret.png"]]) {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO hw_rating_sessions (id,title,manifest_sha256,status,trials,imported_at)
        VALUES (?1,?1,?2,'open',1,'2026-12-14')`).bind(round,sha),
      env.DB.prepare(`INSERT INTO hw_rating_items (session_id,item_id,unit,r2_key,content_type,sha256)
        VALUES (?1,'x','glyph',?2,'image/png',?3)`).bind(round,path,sha),
      env.DB.prepare(`INSERT INTO hw_rating_trials (session_id,position,trial_id,kind,unit,item_a)
        VALUES (?1,1,'x','score','glyph','x')`).bind(round),
    ]);
  }
  await env.DB.prepare("UPDATE hw_rating_sessions SET public=1,public_admission_sha256=?1 WHERE id='open-round'").bind(sha).run();
  await expect(env.DB.prepare("UPDATE hw_rating_sessions SET public=1,public_admission_sha256=?1 WHERE id='targeted-round'")
    .bind(sha).run()).rejects.toThrow();
  await expect(env.DB.prepare("DELETE FROM hw_rating_items WHERE session_id='open-round'").run()).rejects.toThrow();
  await env.TRAIN_CAPTURE_MEDIA!.put(key,bytes);
  await env.RESTRICTED_REFERENCE_MEDIA!.put(key,"wrong protected bytes");
  expect((await request(volunteer,"/api/hw-rating/batch",{},settings)).status).toBe(404);
  expect((await request(volunteer,"/api/me/open-consent",{...opted,copySha256:sha},settings)).status).toBe(409);
  expect((await request(volunteer,"/api/me/open-consent",opted,settings)).status).toBe(200);
  expect((await request(volunteer,"/api/me/open-consent",opted,settings)).status).toBe(200);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM open_contribution_consents WHERE reviewer_id=?").bind(id).first("n")).toBe(1);
  await env.DB.prepare("UPDATE open_contribution_consents SET accepted_at=1 WHERE reviewer_id=?1").bind(id).run();
  expect(await (await request(volunteer,"/api/hw-rating/batch",{},settings)).json()).toMatchObject({session:"open-round"});
  expect((await request(volunteer,"/api/hw-rating/s/targeted-round/t/1/image/0",undefined,settings)).status).toBe(404);
  expect((await request(volunteer,"/api/hw-rating/raters",undefined,settings)).status).toBe(404);
  const asset = "/api/hw-rating/s/open-round/t/1/image/0";
  expect(new TextDecoder().decode(await (await request(volunteer,asset,undefined,settings)).arrayBuffer())).toBe(bytes);
  await env.TRAIN_CAPTURE_MEDIA!.put(key,"wrong TRAIN bytes");
  expect((await request(volunteer,asset,undefined,settings)).status).toBe(404);
  await env.TRAIN_CAPTURE_MEDIA!.put(key,bytes);
  const path = "/api/hw-rating/s/open-round/t/1/answer";
  expect((await request(volunteer,path,{revision:0,latency_ms:1,value:4},settings)).status).toBe(200);
  expect(await env.DB.prepare("SELECT consent_version,licence FROM public_rating_export WHERE rater_id=?")
    .bind(id).first()).toEqual({consent_version:OPEN_CONSENT_VERSION,licence:"CC0-1.0"});
  expect((await request(admin,`/api/hw-rating/raters/${id}`,{},settings,"DELETE")).status).toBe(200);
  expect((await request(volunteer,asset,undefined,settings)).status).toBe(404);
  expect(await env.DB.prepare("SELECT value FROM hw_rating_answers WHERE rater_id=?").bind(id).first("value")).toBe(4);
  expect(await env.DB.prepare("SELECT 1 FROM hw_rater_drops WHERE rater_id=?").bind(id).first()).not.toBeNull();
});

it.each(["train","dev"])("starts a writing assignment with the same consent, admits no unapproved worksheet and stores a %s writer's photo as %s",async split => {
  const volunteer = new Client();
  const writerId = await openTrainWriterId(await volunteer.signIn("open-writer-"+split));
  // A writer of the adult page's packs is dev by every route.
  if (split === "dev") await env.DB.prepare("INSERT INTO adult_pack_writers(writer_id,place,assigned_at) VALUES (?,1,1)").bind(writerId).run();
  const sheet = "%PDF-1.4\n% invented fixture\n", sheetSha256 = await hash(sheet);
  const sentences = ["שורת דוגמה"], promptSha256 = await hash(sentences.join("\n"));
  const formPage = "FI-01-L01-P01";
  const reference = JSON.stringify({schema:"heocr.contributor.form_reference.v1",page:formPage,worksheetSha256:sheetSha256,
    fields:[{id:"id",label:"מספר זהות",value:"000000001"}]});
  const referenceSha256 = await hash(reference);
  const tasks = [
    {kind:"handwriting",id:"COPY-01",page:"COPY-01",sheetSha256,sentences,promptSha256,rights:"CC0-1.0: fixture"},
    {kind:"form",id:formPage,page:formPage,pack:"FORMS-INV",variant:"worksheet",sheetSha256,referenceSha256},
  ];
  const plan = JSON.stringify({schema:"heocr.open_intake.v1",public:true,split:"TRAIN",tasks});
  const planPin = await hash(plan);
  const bucket = env.TRAIN_CAPTURE_MEDIA!;
  await bucket.put(contributorRoot+`open-intake/${planPin}.json`,plan);
  await bucket.put(`public-contribution/intake/sheets/${sheetSha256}.pdf`,sheet);
  await bucket.put(contributorRoot+`form-references/${referenceSha256}.json`,reference);
  const admission = async (origin: string) => {
    const bytes = JSON.stringify({schema:"heocr.public_intake_admission.v1",manifest_sha256:planPin,
      assets:{[sheetSha256]:origin,[referenceSha256]:origin}});
    const pin = await hash(bytes);
    await bucket.put(contributorRoot+`open-intake-admissions/${pin}.json`,bytes);
    return {OPEN_INTAKE_CONFIG_SHA256:planPin,OPEN_INTAKE_ADMISSION_SHA256:pin};
  };
  const settings = await admission("synthetic"), path = CONTRIBUTOR_API+"/open-intake";
  expect((await request(volunteer,path,{},settings)).status).toBe(404);
  await request(volunteer,"/api/me/open-consent",opted,settings);
  expect((await request(volunteer,path,{},await admission("test"))).status).toBe(404);
  const result = await request(volunteer,path,{},settings);
  expect(result.status).toBe(200);
  const profile = await result.json<{state:string;queues:{kind:string;next:{sheet:string;fields?:unknown}}[]}>();
  expect(profile.state).toBe("ready");
  expect(profile.queues.map(q => q.kind)).toEqual(["form"]);
  const url = profile.queues[0]!.next.sheet;
  expect((await request(volunteer,url.replace(formPage,"COPY-01"),undefined,settings)).status).toBe(404);
  expect(new TextDecoder().decode(await (await request(volunteer,url,undefined,settings)).arrayBuffer())).toBe(sheet);
  expect((await request(volunteer,url,undefined,{})).status).toBe(404);
  const form = profile.queues[0]!;
  expect(form).toMatchObject({kind:"form",next:{fields:[{id:"id",value:"000000001"}]}});
  const upload = (privacy: string) => handle(new Request(origin+form.next.sheet.replace(/\/sheet$/,"/submit"),{method:"POST",
    headers:{origin,cookie:volunteer.cookie,"x-contributor-reference":referenceSha256,"x-contributor-privacy":privacy},
    body:Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/R8kAAAAASUVORK5CYII="),c=>c.charCodeAt(0)),
  }),{...env,...flags,...settings},exec);
  expect((await upload("missing")).status).toBe(400);
  expect((await upload("confirmed")).status).toBe(200);
  const receipt = await env.DB.prepare("SELECT policy_licence,reference_sha256,storage_key FROM contributor_submissions").first<{
    policy_licence:string;reference_sha256:string;storage_key:string;
  }>();
  expect(receipt).toMatchObject({policy_licence:"cc0_open",reference_sha256:referenceSha256});
  expect(await env.DB.prepare("SELECT split FROM contributor_enrolments WHERE writer_id=?").bind(writerId).first("split")).toBe(split);
  const [own,other] = split === "dev" ? [env.CONTRIBUTOR_DEV_MEDIA!,bucket] : [bucket,env.CONTRIBUTOR_DEV_MEDIA!];
  expect(await own.head(receipt!.storage_key)).not.toBeNull();
  expect(await other.head(receipt!.storage_key)).toBeNull();
  expect(await (await request(volunteer,"/api/me",undefined,settings)).json()).toMatchObject({openConsentCurrent:true});
});

it("uses a GitHub state cookie and does not persist profile details",async () => {
  const host = "https://review.heocr.org";
  const settings = {...env,GITHUB_CLIENT_ID:"fixture_client",GITHUB_CLIENT_SECRET:"fixture_secret"};
  const start = await handle(new Request(host+"/api/auth/github/start"),settings,exec);
  const authorize = new URL(start.headers.get("location")!);
  const state = authorize.searchParams.get("state");
  const setCookie = start.headers.get("set-cookie")!;
  const cookie = setCookie.split(";")[0]!;
  expect(setCookie).toContain("Path=/; HttpOnly; Secure; SameSite=Lax");
  expect(setCookie).not.toMatch(/Domain=/i);
  expect(authorize.searchParams.get("scope")).toBe("");
  expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
  const mock = vi.fn(async (input: string, _init: RequestInit) => input.endsWith("access_token") ?
    Response.json({access_token:"fake",scope:""}) : Response.json({id:123456,login:"sample-user",email:"test@example.invalid"}));
  vi.stubGlobal("fetch",mock);
  try {
    const code = "fixture.+=code";
    const complete = (nonce: string | null) => handle(new Request(`${host}/api/auth/github/callback?` +
      new URLSearchParams({code,state:nonce ?? "",iss:"https://github.com/login/oauth"}),
      {headers:{cookie}}),settings,exec);
    expect((await complete("wrong")).status).toBe(401);
    expect(mock).not.toHaveBeenCalled();
    const success = await complete(state);
    expect(success.status).toBe(303);
    expect(success.headers.get("location")).toBe("/app/");
    const [tokenUrl,tokenRequest] = mock.mock.calls[0]!;
    const [profileUrl,profileRequest] = mock.mock.calls[1]!;
    expect(tokenUrl).toBe("https://github.com/login/oauth/access_token");
    expect(new Request(tokenUrl,tokenRequest).redirect).toBe("manual");
    expect(tokenRequest.method).toBe("POST");
    expect(new Headers(tokenRequest.headers).get("accept")).toBe("application/json");
    const form = new URLSearchParams(String(tokenRequest.body));
    expect(form.get("code")).toBe(code);
    expect(form.get("redirect_uri")).toBe(authorize.searchParams.get("redirect_uri"));
    const verifier = form.get("code_verifier")!;
    expect(base64url(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier))))
      .toBe(authorize.searchParams.get("code_challenge"));
    expect(profileUrl).toBe("https://api.github.com/user");
    expect(new Request(profileUrl,profileRequest).redirect).toBe("manual");
    expect(new Headers(profileRequest.headers).get("authorization")).toBe("Bearer fake");
    expect(new Headers(profileRequest.headers).get("user-agent")).toBe("HeOCR Review");
    const session = success.headers.getSetCookie().find(c => c.startsWith("__Host-hr_session="))!.split(";")[0]!;
    const me = await handle(new Request(host+"/api/me",{headers:{cookie:session}}),settings,exec);
    const who = await me.json<{reviewerId:string}>();
    expect(who.reviewerId).toMatch(/^rv_[0-9a-f]{8}$/);
    const row = await env.DB.prepare("SELECT * FROM reviewers WHERE id=?").bind(who.reviewerId).first();
    expect(JSON.stringify(row)).not.toMatch(/123456|sample-user|example\.invalid/);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("checks the deployed secret digest and reports only allowlisted exchange errors to the tail",async () => {
  const host = "https://review.heocr.org", clientSecret = "fixture_secret";
  const settings = {...env,GITHUB_CLIENT_ID:"fixture_client",GITHUB_CLIENT_SECRET:clientSecret};
  const start = await handle(new Request(host+"/api/auth/github/start"),settings,exec);
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
  const warn = vi.spyOn(console,"warn").mockImplementation(() => {});
  const mock = vi.fn(async () => Response.json({error:"bad_verification_code",error_description:"private fixture text"}));
  vi.stubGlobal("fetch",mock);
  const callback = (digest: string) => handle(new Request(
    `${host}/api/auth/github/callback?code=fake-code&state=${state}`,{headers:{cookie}}),
    {...settings,GITHUB_CLIENT_SECRET_SHA256:digest},exec);
  try {
    expect((await callback("0".repeat(64))).status).toBe(401);
    expect(mock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenLastCalledWith("github_oauth_failure",expect.objectContaining({
      stage:"configuration",reason:"secret_digest_mismatch",secretMatches:false,
    }));
    const digest = await hash(clientSecret);
    const rejected = await callback(digest);
    expect(rejected.status).toBe(401);
    expect(await rejected.json()).toEqual({error:"invalid_credential"});
    expect(warn).toHaveBeenLastCalledWith("github_oauth_failure",{
      stage:"token",reason:"bad_verification_code",status:200,secretMatches:true,
    });
    mock.mockResolvedValueOnce(Response.json({error:"private fixture text"}));
    expect((await callback(digest)).status).toBe(401);
    expect(warn).toHaveBeenLastCalledWith("github_oauth_failure",expect.objectContaining({reason:"provider_error"}));
    mock.mockClear();
    mock.mockResolvedValueOnce(Response.json({access_token:"private fixture text"}, {
      status:302,headers:{location:"https://example.invalid/redirect"},
    }));
    expect((await callback(digest)).status).toBe(401);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenLastCalledWith("github_oauth_failure",expect.objectContaining({
      reason:"redirect_rejected",status:302,
    }));
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private fixture text|fixture_secret|fake-code/);
  } finally {
    warn.mockRestore();
    vi.unstubAllGlobals();
  }
});

import type { Ctx } from "../api";
import { base64url, base64urlDecode, hex, hmacSha256, hmacVerify, requireSecret } from "../crypto";
import type { Env } from "../env";
import { HttpError } from "../http";
import { clientKey, enforce, LIMITS } from "../ratelimit";

const origin = "https://review.heocr.org";
const callback = `${origin}/api/auth/github/callback`;
const oauthCookie = "__Host-hr_github";
const cookieOptions = "Path=/; HttpOnly; Secure; SameSite=Lax";
const ttl = 600;
const nonce = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const githubHeaders = {"user-agent":"HeOCR Review"};
const tokenErrors = new Set([
  "bad_verification_code", "incorrect_client_credentials", "redirect_uri_mismatch",
  "unverified_user_email", "incorrect_code_verifier", "invalid_grant",
]);

export function githubEnabled(env: Env, url: URL) {
  return url.origin === origin && Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
}

function redirect(location: string, cookie: string) {
  return new Response(null, {status:303,headers:{location,"set-cookie":cookie,"cache-control":"no-store","referrer-policy":"no-referrer"}});
}

async function gate(ctx: Ctx) {
  if (!githubEnabled(ctx.env, ctx.url)) throw new HttpError(404,"not_found");
  enforce(LIMITS.signInMinute, await clientKey(ctx.env, ctx.request), ctx.now);
  return requireSecret(ctx.env.SESSION_SECRET, "SESSION_SECRET");
}

function reject(stage: string, reason: string, status?: number, secretMatches?: boolean) {
  // Tail can distinguish stages without logging callback URLs, provider bodies or credential material.
  console.warn("github_oauth_failure", {stage, reason, status, secretMatches});
  return new HttpError(401,"invalid_credential");
}

async function providerJson(stage: "token" | "user", url: string, init: RequestInit, secretMatches?: boolean) {
  let response: Response;
  try {
    // The pinned Workers runtime does not implement redirect:"error".
    response = await fetch(url, {...init,redirect:"manual"});
  } catch {
    throw reject(stage,"request_failed",undefined,secretMatches);
  }
  if (response.status >= 300 && response.status < 400) {
    throw reject(stage,"redirect_rejected",response.status,secretMatches);
  }
  let body: Record<string,unknown> | null;
  try {
    body = await response.json<Record<string,unknown> | null>();
  } catch {
    throw reject(stage,"invalid_json",response.status,secretMatches);
  }
  if (stage === "token" && typeof body?.error === "string") {
    throw reject(stage,tokenErrors.has(body.error) ? body.error : "provider_error",response.status,secretMatches);
  }
  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)) {
    throw reject(stage,"invalid_response",response.status,secretMatches);
  }
  return body;
}

export async function startGithub(ctx: Ctx) {
  const secret = await gate(ctx);
  const state = nonce(), verifier = nonce();
  const expires = Math.floor(ctx.now / 1000) + ttl;
  const body = `${state}.${verifier}.${expires}`;
  const sig = base64url(await hmacSha256(secret, body));
  const destination = new URL("https://github.com/login/oauth/authorize");
  destination.search = new URLSearchParams({client_id:ctx.env.GITHUB_CLIENT_ID!,redirect_uri:callback,state,scope:"",
    code_challenge:base64url(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier)))),
    code_challenge_method:"S256"}).toString();
  return redirect(destination.href,`${oauthCookie}=${body}.${sig}; ${cookieOptions}; Max-Age=${ttl}`);
}

export async function githubSubject(ctx: Ctx): Promise<string> {
  const secret = await gate(ctx);
  const cookie = ctx.request.headers.get("cookie")?.split(";").map(part => part.trim())
    .find(part => part.startsWith(`${oauthCookie}=`))?.slice(oauthCookie.length + 1) ?? "";
  const match = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(cookie);
  const code = ctx.url.searchParams.get("code");
  if (!match) throw reject("callback",cookie ? "invalid_cookie" : "missing_cookie");
  // The authorization code is opaque. Keep a size bound and form-encode it below.
  if (!code || !/^[\x21-\x7e]{1,2048}$/.test(code)) throw reject("callback","invalid_code");
  const state = match[1]!, verifier = match[2]!, expires = match[3]!, sig = match[4]!;
  if (state !== ctx.url.searchParams.get("state")) throw reject("callback","state_mismatch");
  if (Number(expires) * 1000 <= ctx.now) throw reject("callback","state_expired");
  if (!await hmacVerify(secret,`${state}.${verifier}.${expires}`,base64urlDecode(sig))) throw reject("callback","invalid_signature");

  const clientSecret = ctx.env.GITHUB_CLIENT_SECRET!;
  const expectedDigest = ctx.env.GITHUB_CLIENT_SECRET_SHA256;
  let secretMatches: boolean | undefined;
  if (expectedDigest) {
    secretMatches = hex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(clientSecret))) === expectedDigest;
    if (!secretMatches) throw reject("configuration","secret_digest_mismatch",undefined,false);
  }
  const {access_token,scope} = await providerJson("token","https://github.com/login/oauth/access_token",{
    method:"POST",headers:{...githubHeaders,accept:"application/json","content-type":"application/x-www-form-urlencoded"},
    body:new URLSearchParams({client_id:ctx.env.GITHUB_CLIENT_ID!,client_secret:clientSecret,
      code,redirect_uri:callback,code_verifier:verifier}).toString(),
  },secretMatches);
  if (typeof access_token !== "string" || !access_token) throw reject("token","missing_token");
  if (scope !== undefined && (typeof scope !== "string" || scope.trim())) throw reject("token","unexpected_scope");
  const {id} = await providerJson("user","https://api.github.com/user",{
    headers:{...githubHeaders,authorization:`Bearer ${access_token}`,accept:"application/vnd.github+json"},
  });
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) throw reject("user","invalid_id");
  return String(id);
}

export function finishGithub(session: string) {
  const response = redirect("/app/",session);
  response.headers.append("set-cookie",`${oauthCookie}=; ${cookieOptions}; Max-Age=0`);
  return response;
}

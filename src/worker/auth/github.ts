import type { Ctx } from "../api";
import { base64url, base64urlDecode, hmacSha256, hmacVerify, requireSecret } from "../crypto";
import type { Env } from "../env";
import { HttpError } from "../http";
import { clientKey, enforce, LIMITS } from "../ratelimit";

const origin = "https://review.heocr.org";
const callback = `${origin}/api/auth/github/callback`;
const oauthCookie = "__Host-hr_github";
const cookieOptions = "Path=/; HttpOnly; Secure; SameSite=Lax";
const ttl = 600;
const nonce = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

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
  const bad = () => new HttpError(401,"invalid_credential");
  const cookie = ctx.request.headers.get("cookie")?.split(";").map(part => part.trim())
    .find(part => part.startsWith(`${oauthCookie}=`))?.slice(oauthCookie.length + 1) ?? "";
  const match = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(cookie);
  const code = ctx.url.searchParams.get("code");
  if (!match || !code || !/^[A-Za-z0-9_-]{1,255}$/.test(code)) throw bad();
  const state = match[1]!, verifier = match[2]!, expires = match[3]!, sig = match[4]!;
  if (state !== ctx.url.searchParams.get("state") || Number(expires) * 1000 <= ctx.now ||
      !await hmacVerify(secret,`${state}.${verifier}.${expires}`,base64urlDecode(sig))) throw bad();

  try {
    const token = await fetch("https://github.com/login/oauth/access_token", {method:"POST",redirect:"error",
      headers:{accept:"application/json","content-type":"application/x-www-form-urlencoded","user-agent":"HeOCR Review"},
      body:new URLSearchParams({client_id:ctx.env.GITHUB_CLIENT_ID!,client_secret:ctx.env.GITHUB_CLIENT_SECRET!,
        code,redirect_uri:callback,code_verifier:verifier})});
    if (!token.ok) throw bad();
    const {access_token,scope} = await token.json<{access_token?:unknown;scope?:unknown}>();
    if (typeof access_token !== "string" || !access_token || (scope !== undefined && scope !== "")) throw bad();
    const user = await fetch("https://api.github.com/user", {redirect:"error",headers:{authorization:`Bearer ${access_token}`,
      accept:"application/vnd.github+json","user-agent":"HeOCR Review"}});
    if (!user.ok) throw bad();
    const {id} = await user.json<{id?:unknown}>();
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) throw bad();
    return String(id);
  } catch {
    throw bad();
  }
}

export function finishGithub(session: string) {
  const response = redirect("/app/",session);
  response.headers.append("set-cookie",`${oauthCookie}=; ${cookieOptions}; Max-Age=0`);
  return response;
}

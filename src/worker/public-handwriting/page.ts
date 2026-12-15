import { copy } from "../../shared/public-handwriting";

const escape = (s: string) => s.replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const { address } = copy;
const common = `<section aria-labelledby="consent"><h2 id="consent">${escape(copy.consentTitle)}</h2>
  <p>${escape(copy.assent)}</p><p><strong>${escape(copy.irreversible)}</strong></p>
  <p>${escape(copy.withdrawal)} <a dir="ltr" href="mailto:${escape(address)}">${escape(address)}</a></p></section>`;
const privacy = `<details><summary>${escape(copy.privacyTitle)}</summary>
  <p>${escape(copy.privacy)}</p><p>${escape(copy.addressLimit)}</p></details>`;
/** Draw the policy's Hebrew notice from the same owner-approved file as /write. */
export function addPublicHwPrivacy(response: Response) {
  if (!response.ok || !response.headers.get("content-type")?.startsWith("text/html")) return response;
  return new HTMLRewriter().on("#public-handwriting-privacy-he", {
    element(element) {
      element.removeAttribute("hidden");
      element.setInnerContent(`<strong>חבילות כתיבה קודמות ללא כניסה לחשבון</strong> ${escape(copy.privacy)} ${escape(copy.uploadPolicy)}
        ${escape(copy.addressLimit)} ${escape(copy.withdrawal)} <a dir="ltr" href="mailto:${escape(address)}">${escape(address)}</a>.
        <strong>${escape(copy.irreversible)}</strong>`, { html: true });
    },
  }).transform(response);
}

const css = `body{font:1.05rem/1.65 system-ui,sans-serif;background:#f7fafc;color:#142638;margin:0}
main{max-width:38rem;margin:auto;padding:2rem 1.25rem 4rem} h1{line-height:1.2} h2{font-size:1.15rem}
section,form{padding:1rem 1.25rem;margin:1.5rem 0;background:white;border:1px solid #cbd5e1;border-radius:.65rem}
strong{color:#113859} a{color:#13558b} button{background:#16466d;color:white;border:0;border-radius:.35rem;cursor:pointer}
button,input,select{font:inherit;padding:.5rem;max-width:100%;box-sizing:border-box} button:disabled{opacity:.65;cursor:wait}
label{display:block;margin-block:1rem} input{display:block;width:100%} img{display:block;max-width:100%;max-height:70vh}
#status:empty{display:none} #status{padding:.75rem;border-inline-start:3px solid #16466d;background:white;overflow-wrap:anywhere}
[hidden]{display:none!important}`;

function document(title: string, body: string, name: string, lang = "he") {
  return `<!doctype html><html lang="${lang}" dir="${lang === "he" ? "rtl" : "ltr"}"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="icon" href="/favicon.svg" type="image/svg+xml">
    <title>${escape(title)} · HeOCR</title><style>${css}</style>
    <script src="/write/${name}.js" defer></script></head><body><main><h1>${escape(title)}</h1>
    ${body}<p id="status" role="status" aria-live="polite"></p></main></body></html>`;
}

export function volunteerPage(upload: boolean, notebook = false) {
  const adults = `<p>${escape(copy.adult)}</p><p>${escape(copy.noAccount)}</p>`;
  if (upload) return document(copy.uploadTitle, `<p>${escape(copy.uploadIntro)}</p>${adults}${common}
    <p>${escape(copy.uploadPolicy)} ${escape(copy.noLine)}</p>
    <form id="upload"><label>${escape(copy.codeLabel)}<input id="code" dir="ltr" required maxlength="32"
      autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    <label>${escape(copy.coverPhoto)}<input required id="cover" type="file" accept="image/jpeg,image/png,image/heic,.heic"></label>
    <label>${escape(copy.sheetPhoto)}<input required id="sheet" type="file" accept="image/jpeg,image/png,image/heic,.heic"></label>
    <div id="more-sheets"></div>
    <p>${escape(copy.fileRules)}</p>
    <button>${escape(copy.send)}</button></form>${privacy}`, "public-hw");
  const notebookLink = notebook ? '<p><a href="/write/notebook">כתיבה במחברת</a> · <a href="/write/notebook?lang=en" lang="en" dir="ltr">Notebook mode</a></p>' : "";
  return document(copy.title, `${notebookLink}<p>${escape(copy.intro)}</p>${adults}${common}<p>${escape(copy.steps)}</p>
    <button id="issue" type="button">${escape(copy.issue)}</button>
    <section id="pack" hidden><p>${escape(copy.writerCode)} <bdi id="issued-code" dir="ltr"></bdi></p>
    <p>${escape(copy.keepCode)}</p><button id="pdf" type="button">${escape(copy.download)}</button></section>
    ${privacy}<p><a id="upload-link" href="/write/upload">${escape(copy.uploadLink)}</a></p>`, "public-hw");
}

export { volunteerScript } from "./volunteer-script";

export const operatorPage = document("Public handwriting cover queue", `
  <form id="login"><label>Queue token<input type="password" id="secret" required autocomplete="off"></label>
  <button>Load queue</button></form>
  <section id="review" hidden>
    <p id="item"></p><img id="cover" alt="Uploaded cover">
    <button id="open-cover" type="button" hidden>Open cover file</button>
    <p>Confirm the pinned cover text and the exact handwritten template with this code. Reject unclear covers.</p>
    <form id="decision">
      <label>Reject reason<select id="reason"><option value="">Accept</option>
      <option value="missing_line">Missing line</option><option value="unreadable">Unreadable</option>
      <option value="wrong_code">Wrong code</option><option value="wrong_wording">Wrong wording</option>
      <option value="not_handwritten">Typed, printed or pasted</option>
      <option value="wrong_cover">Wrong cover text</option><option value="recurring_hand">Recurring hand</option>
      <option value="unclear">Unclear</option></select></label><button>Record decision</button>
    </form>
  </section>`, "public-hw-operator", "en");

export const operatorScript = `"use strict";
const get = (id) => document.getElementById(id);
let secret, code, url;
async function request(path, options) {
  const res = await fetch("/api/write/operator/" + path, { ...options, credentials: "omit", cache: "no-store",
    headers: { ...options?.headers, authorization: "Bearer " + secret } });
  if (!res.ok) throw new Error("Request failed (" + res.status + ").");
  return res;
}
async function next() {
  if (url) URL.revokeObjectURL(url);
  get("cover").removeAttribute("src");
  get("review").hidden = true;
  const { covers } = await (await request("queue")).json();
  code = covers[0];
  if (!code) { get("status").textContent = "No covers are waiting."; return; }
  const blob = await (await request(code + "/cover")).blob();
  url = URL.createObjectURL(blob);
  get("item").textContent = code;
  get("reason").value = "";
  get("cover").hidden = blob.type === "image/heic";
  get("open-cover").hidden = !get("cover").hidden;
  if (!get("cover").hidden) get("cover").src = url;
  get("review").hidden = false;
  get("status").textContent = "";
}
get("open-cover").onclick = () => window.open(url, "_blank", "noopener,noreferrer");
async function run(event, fn) {
  event.preventDefault();
  event.submitter.disabled = true;
  try { await fn(); } catch (e) { get("status").textContent = e.message; }
  finally { event.submitter.disabled = false; }
}
get("login").onsubmit = (e) => run(e, async () => {
  secret = get("secret").value;
  get("secret").value = "";
  await next();
});
get("decision").onsubmit = (e) => run(e, async () => {
  const reason = get("reason").value;
  await request(code + "/decision", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(reason ? { decision: "reject", reason } : { decision: "accept" }) });
  await next();
});
`;

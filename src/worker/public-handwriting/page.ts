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
      element.setInnerContent(`<strong>${escape(copy.title)}</strong> ${escape(copy.privacy)} ${escape(copy.uploadPolicy)}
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

export function volunteerPage(upload: boolean) {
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
  return document(copy.title, `<p>${escape(copy.intro)}</p>${adults}${common}<p>${escape(copy.steps)}</p>
    <button id="issue" type="button">${escape(copy.issue)}</button>
    <section id="pack" hidden><p>${escape(copy.writerCode)} <bdi id="issued-code" dir="ltr"></bdi></p>
    <p>${escape(copy.keepCode)}</p><button id="pdf" type="button">${escape(copy.download)}</button></section>
    ${privacy}<p><a id="upload-link" href="/write/upload">${escape(copy.uploadLink)}</a></p>`, "public-hw");
}

export const volunteerScript = `"use strict";
const copy = ${JSON.stringify(copy)};
const get = (id) => document.getElementById(id);
const show = (s) => { get("status").textContent = s; };
const statusCopy = { invalid_code: copy.badCode, daily_limit: copy.limit, bad_photo: copy.badPhoto,
  issue_closed: copy.closed, batch_full: copy.full, body_too_large: copy.tooLarge };
const messages = new Set([...Object.values(statusCopy), copy.retry]);
const tokenPattern = /^HW\\d{4,6}\\.[A-Za-z0-9_-]{22}$/;
function load() { try { return JSON.parse(localStorage.getItem("heocr:public-hw")); } catch { return null; } }
function save(s) { try { localStorage.setItem("heocr:public-hw", JSON.stringify(s)); } catch { /* optional */ } }
async function request(path, options) {
  const res = await fetch("/api/write/" + path, { ...options, credentials: "omit", cache: "no-store" });
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({}));
    throw new Error(statusCopy[error] ?? copy.retry);
  }
  return res;
}
async function run(button, operation) {
  button.disabled = true;
  show(copy.working);
  try { await operation(); } catch (error) { show(messages.has(error.message) ? error.message : copy.retry); }
  finally { button.disabled = false; }
}
let state = load();
function render() {
  if (!state?.token || !tokenPattern.test(state.token) || state.expires <= Date.now()) return;
  get("issued-code").textContent = state.token.split(".")[0];
  get("upload-link").href = "/write/upload#" + state.token;
  get("pack").hidden = false;
  get("issue").hidden = true;
}
if (get("issue")) {
  render();
  // Say plainly when the current batch has been handed out, instead of an error after the click.
  if (get("pack").hidden) fetch("/api/write/availability", { credentials: "omit", cache: "no-store" })
    .then((res) => res.ok ? res.json() : null).then((s) => {
      if (!s || (s.issuing && !s.full) || !get("pack").hidden) return;
      get("issue").hidden = true;
      show(s.full ? copy.full : copy.closed);
    }).catch(() => {});
  get("issue").addEventListener("click", (event) => run(event.currentTarget, async () => {
    const day = new Date().toISOString().slice(0, 10);
    if (state?.day !== day || !/^[0-9a-f]{32}$/.test(state?.attempt ?? "")) {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      state = { day, attempt: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") };
      save(state);
    }
    const res = await request("issue", { method: "POST", headers: { "x-hw-attempt": state.attempt } });
    const { token, expires } = await res.json();
    state = { ...state, token, expires };
    save(state);
    render();
    show("");
    get("pdf").focus();
  }));
  get("pdf").addEventListener("click", (event) => run(event.currentTarget, async () => {
    const res = await request("pdf", { headers: { "x-hw-code": state.token } });
    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = state.token.split(".")[0] + ".pdf";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    show("");
  }));
}
if (get("upload")) {
  const code = get("code");
  const fragment = location.hash.slice(1);
  if (tokenPattern.test(fragment)) {
    code.value = fragment;
    history.replaceState(null, "", location.pathname);
  } else if (tokenPattern.test(state?.token) && state.expires > Date.now()) code.value = state.token;
  // A multi-sheet code asks for a photo of each sheet; only the count comes from the server.
  let sheets = 1, asked = "";
  const sheetLabel = get("sheet").closest("label").firstChild;
  // The approved label and the sheet's number, "k/N": no new wording.
  const numbered = (k) => copy.sheetPhoto + " " + k + "/" + sheets;
  let loading = Promise.resolve();
  // One request per code; a submit waits for the same request, so it never sends with the sheet count unknown.
  function askSheets() {
    const token = code.value.trim();
    if (!tokenPattern.test(token)) return Promise.resolve();
    if (token !== asked) {
      asked = token;
      loading = loadSheets(token);
    }
    return loading;
  }
  async function loadSheets(token) {
    try {
      sheets = (await (await request("sheets", { headers: { "x-hw-code": token } })).json()).sheets;
    } catch (error) {
      asked = "";
      throw error;
    }
    sheetLabel.textContent = sheets > 1 ? numbered(1) : copy.sheetPhoto;
    const more = get("more-sheets");
    more.replaceChildren();
    for (let k = 2; k <= sheets; k++) {
      const input = document.createElement("input");
      Object.assign(input, { required: true, id: "sheet" + k, type: "file", accept: "image/jpeg,image/png,image/heic,.heic" });
      const label = document.createElement("label");
      label.append(numbered(k), input);
      more.append(label);
    }
  }
  code.addEventListener("change", () => { askSheets().catch(() => {}); });
  askSheets().catch(() => {});
  let chosen = [];
  const sent = new Set();
  get("upload").addEventListener("submit", (event) => {
    event.preventDefault();
    run(event.submitter, async () => {
      const token = code.value.trim();
      if (!tokenPattern.test(token)) throw new Error(copy.badCode);
      await askSheets();
      const files = [get("cover").files[0], get("sheet").files[0]];
      const slots = ["cover", "sheet"];
      for (let k = 2; k <= sheets; k++) {
        files.push(get("sheet" + k)?.files[0]);
        slots.push("sheet/" + k);
      }
      if (files.length !== chosen.length || files.some((file, i) => file !== chosen[i])) sent.clear();
      chosen = files;
      if (files.some((file) => !file)) throw new Error(copy.badPhoto);
      if (Math.max(...files.map((file) => file.size)) > 15 * 1024 * 1024) throw new Error(copy.tooLarge);
      if (new Set(files).size !== files.length) throw new Error(copy.badPhoto);
      let held = false;
      for (const [i, slot] of slots.entries()) {
        const mark = token + ":" + slot;
        if (sent.has(mark)) continue;
        const result = await request("upload/" + slot, { method: "POST", body: files[i], headers: {
          "content-type": "application/octet-stream", "x-hw-code": token,
        } });
        held ||= (await result.json()).held;
        sent.add(mark);
      }
      get("upload").hidden = true;
      show(held ? copy.held : copy.received);
    });
  });
}
`;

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

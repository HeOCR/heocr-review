import { copy } from "../../shared/public-handwriting";

/** The /write and /write/upload pages' script (no Worker types, so the node tests can run it). */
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
// A link with the upload code after "#" (an emailed package) opens that code's pack; the code never reaches the server
// in the URL, and the address bar drops it at once.
if (get("issue") && tokenPattern.test(location.hash.slice(1))) {
  state = { ...(state ?? {}), token: location.hash.slice(1), expires: Date.now() + 24 * 3600 * 1000 };
  save(state);
  history.replaceState(null, "", location.pathname);
}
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

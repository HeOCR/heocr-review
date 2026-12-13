import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { volunteerScript } from "../../src/worker/public-handwriting/volunteer-script";

// The /write script on a fake page: elements by id, localStorage, the address, and history.
function load(hash: string) {
  const store = new Map<string, string>();
  const elements = new Map<string, Record<string, unknown>>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, { id, hidden: id === "pack", textContent: "", href: "", disabled: false,
      addEventListener: () => {}, focus: () => {}, closest: () => ({ firstChild: {} }) });
    return elements.get(id)!;
  };
  const replaced: string[] = [];
  const context = {
    document: { getElementById: (id: string) => (id === "upload" ? null : element(id)), createElement: () => ({}) },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    location: { hash, pathname: "/write" },
    history: { replaceState: (_s: unknown, _t: string, url: string) => replaced.push(url) },
    fetch: () => new Promise(() => {}), crypto: globalThis.crypto, URL, setTimeout, Date, JSON, Set, Object, Array,
  };
  runInNewContext(volunteerScript, context);
  return { store, element, replaced };
}

describe("/write link with an upload code", () => {
  const token = "HW0042.abcdefghijklmnopqrstuv";
  it("opens that code's pack and drops the code from the address", () => {
    const page = load("#" + token);
    expect(page.element("pack").hidden).toBe(false);
    expect(page.element("issue").hidden).toBe(true);
    expect(page.element("issued-code").textContent).toBe("HW0042");
    expect(page.element("upload-link").href).toBe("/write/upload#" + token);
    expect(JSON.parse(page.store.get("heocr:public-hw")!).token).toBe(token);
    expect(page.replaced).toEqual(["/write"]);
  });
  it("ignores anything that is not an upload code", () => {
    const page = load("#HW0042.short");
    expect(page.element("pack").hidden).toBe(true);
    expect(page.store.size).toBe(0);
    expect(page.replaced).toEqual([]);
  });
});

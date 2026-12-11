import { PAINT_MAX_BRUSH, PAINT_MAX_POINTS, PAINT_MAX_STROKES, PAINT_MAX_WORK, paintMask, paintPointWork, paintStroke,
  type PaintPoint, type PaintStroke, type PaintTool } from "../../shared/hw-paint";
import { h } from "../dom";
import { t, type StringKey } from "../i18n";

type Point = { x: number; y: number };
type Tool = PaintTool | "pan";
type Gesture = "draw" | "pan" | "pinch";
const MIN_ZOOM = 1, MAX_ZOOM = 8;
const TOOLS: { id: Tool; label: StringKey }[] = [
  { id: "extra", label: "paint_extra" }, { id: "missing", label: "paint_missing" },
  { id: "erase", label: "paint_erase" }, { id: "pan", label: "paint_pan" },
];
const COLORS = [[0, 0, 0, 0], [228, 34, 56, 184], [25, 161, 80, 195]] as const;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function paintEditor(image: HTMLImageElement, width: number, height: number, changed: () => void) {
  const strokes: PaintStroke[] = [], undone: PaintStroke[] = [];
  let pending: PaintStroke | null = null;
  let mask: Uint8Array = new Uint8Array(width * height);
  let pointCount = 0, work = 0, pendingWork = 0;
  let busy = false, zoom = 1, scale = 1, offset = { x: 0, y: 0 }, tool: Tool = "extra";
  let viewWidth = 0, viewHeight = 0, visibleFrame = 0;
  const pointers = new Map<number, Point>();
  let gesture: Gesture | null = null;
  let nativeZoom: number | null = null;
  const controller = new AbortController();
  const signal = controller.signal;
  const viewport = h("div", { class: "hw-paint-viewport", dir: "ltr", role: "group", tabindex: 0, "aria-label": t("paint_canvas") });
  const layer = h("div", { class: "hw-paint-layer" });
  const canvas = h("canvas", { width, height, "aria-hidden": "true" });
  const drawing = canvas.getContext("2d");
  if (!drawing) throw new Error("Paint canvas unavailable");
  const context = drawing;
  const display = context.createImageData(width, height);
  image.draggable = false;
  layer.style.width = `${width}px`;
  layer.style.height = `${height}px`;
  layer.append(image, canvas);
  viewport.append(layer);

  const size = h("input", { type: "range", min: 1, max: PAINT_MAX_BRUSH, value: 1, "aria-label": t("paint_size") });
  const sizeValue = h("output", { class: "hw-paint-value" }, size.value);
  size.oninput = () => { sizeValue.value = size.value; };
  const zoomSlider = h("input", { type: "range", min: MIN_ZOOM, max: MAX_ZOOM, step: 0.25, value: 1, "aria-label": t("paint_zoom") });
  const zoomValue = h("output", { class: "hw-paint-value" }, "1×");
  const minus = control("−", () => setZoom(zoom / 1.5), t("paint_zoom_out"));
  const plus = control("+", () => setZoom(zoom * 1.5), t("paint_zoom_in"));
  zoomSlider.oninput = () => setZoom(Number(zoomSlider.value));
  const toolButtons = TOOLS.map(({ id, label }) => {
    const swatch = id === "extra" || id === "missing" ? h("span", { class: `hw-paint-swatch ${id}`, "aria-hidden": "true" }) : null;
    return h("button", { type: "button", class: "act hw-paint-tool", "aria-pressed": String(tool === id), onclick: () => select(id) }, swatch, t(label));
  });
  const undoButton = control(t("paint_undo"), undo);
  const redoButton = control(t("paint_redo"), redo);
  const warning = h("p", { role: "status", class: "realism-status", hidden: true }, t("paint_limit"));
  const node = h("div", { class: "hw-paint-editor" },
    h("p", { class: "muted hw-paint-hint" }, t("paint_hint")),
    viewport,
    h("div", { class: "hw-paint-tools", role: "group", "aria-label": t("paint_brushes") }, toolButtons),
    h("div", { class: "hw-paint-settings" },
      h("label", { class: "hw-paint-range" }, h("span", {}, t("paint_size")), size, sizeValue),
      h("div", { class: "hw-paint-range hw-paint-zoom", role: "group", "aria-label": t("paint_zoom"), dir: "ltr" }, minus, zoomSlider, plus, zoomValue)),
    h("div", { class: "hw-paint-history" }, undoButton, redoButton), warning);

  function control(label: string, onclick: () => void, ariaLabel?: string) {
    return h("button", { type: "button", class: "act", "aria-label": ariaLabel ?? null, onclick }, label);
  }

  function sync() {
    toolButtons.forEach((button, i) => {
      button.disabled = busy;
      button.setAttribute("aria-pressed", String(TOOLS[i]!.id === tool));
    });
    viewport.classList.toggle("is-pan", tool === "pan");
    size.disabled = busy || tool === "pan";
    zoomSlider.disabled = busy;
    minus.disabled = busy || zoom <= MIN_ZOOM;
    plus.disabled = busy || zoom >= MAX_ZOOM;
    undoButton.disabled = busy || !!pending || !strokes.length;
    redoButton.disabled = busy || !!pending || !undone.length;
    zoomSlider.value = String(zoom);
    zoomValue.value = `${Number(zoom.toFixed(1))}×`;
    changed();
  }

  function select(next: Tool) {
    tool = next;
    sync();
  }

  function renderMask() {
    if (visibleFrame) return;
    visibleFrame = requestAnimationFrame(() => {
      visibleFrame = 0;
      for (let i = 0; i < mask.length; i++) display.data.set(COLORS[mask[i]!]!, i * 4);
      context.putImageData(display, 0, 0);
    });
  }

  function redraw() {
    mask = paintMask(width, height, strokes);
    renderMask();
  }

  function strokeWork(stroke: PaintStroke) {
    return stroke.points.reduce((sum, point, i) => sum + paintPointWork(stroke.size, point, stroke.points[i - 1]), 0);
  }

  function undo() {
    if (busy || pending) return;
    const stroke = strokes.pop();
    if (!stroke) return;
    pointCount -= stroke.points.length;
    work -= strokeWork(stroke);
    undone.push(stroke);
    warning.hidden = true;
    redraw();
    sync();
  }

  function redo() {
    if (busy || pending) return;
    const stroke = undone.pop();
    if (!stroke) return;
    strokes.push(stroke);
    pointCount += stroke.points.length;
    work += strokeWork(stroke);
    paintStroke(mask, width, height, stroke);
    renderMask();
    sync();
  }

  function offsetAxis(value: number, view: number, imageSize: number) {
    return view > imageSize ? (view - imageSize) / 2 : clamp(value, view - imageSize, 0);
  }

  function place(next: Point) {
    offset = { x: offsetAxis(next.x, viewWidth, width * scale), y: offsetAxis(next.y, viewHeight, height * scale) };
    layer.style.transform = `translate(${offset.x}px, ${offset.y}px) scale(${scale})`;
    layer.classList.toggle("inspect-pixels", scale > 1);
  }

  function fitScale() { return Math.min(viewWidth / width, viewHeight / height); }

  function setZoom(value: number, anchor: Point = { x: viewWidth / 2, y: viewHeight / 2 }, destination: Point = anchor) {
    if (busy || !Number.isFinite(value) || !viewWidth || !viewHeight) return;
    const previousScale = scale;
    zoom = clamp(value, MIN_ZOOM, MAX_ZOOM);
    scale = fitScale() * zoom;
    const ratio = scale / previousScale;
    place({ x: destination.x - (anchor.x - offset.x) * ratio, y: destination.y - (anchor.y - offset.y) * ratio });
    sync();
  }

  const resize = new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = viewport;
    if (!w || !h || (viewWidth === w && viewHeight === h)) return;
    const x = viewWidth ? (viewWidth / 2 - offset.x) / scale : width / 2;
    const y = viewHeight ? (viewHeight / 2 - offset.y) / scale : height / 2;
    viewWidth = w;
    viewHeight = h;
    scale = fitScale() * zoom;
    place({ x: w / 2 - x * scale, y: h / 2 - y * scale });
  });
  resize.observe(viewport);

  function viewportPoint(event: { clientX: number; clientY: number }) {
    const rect = viewport.getBoundingClientRect();
    return { x: event.clientX - rect.left - viewport.clientLeft, y: event.clientY - rect.top - viewport.clientTop };
  }

  function cropPoint(point: Point): PaintPoint | null {
    const x = Math.floor((point.x - offset.x) / scale), y = Math.floor((point.y - offset.y) / scale);
    return x >= 0 && x < width && y >= 0 && y < height ? [x, y] : null;
  }

  function append(point: PaintPoint) {
    if (!pending) return;
    const last = pending.points.at(-1);
    if (last && last[0] === point[0] && last[1] === point[1]) return;
    const cost = paintPointWork(pending.size, point, last);
    if (pointCount + pending.points.length >= PAINT_MAX_POINTS || work + pendingWork + cost > PAINT_MAX_WORK) {
      warning.hidden = false;
      return;
    }
    pending.points.push(point);
    pendingWork += cost;
    paintStroke(mask, width, height, { ...pending, points: last ? [last, point] : [point] });
    renderMask();
  }

  function finishStroke(save: boolean) {
    if (!pending) return;
    if (save && pending.points.length) {
      pointCount += pending.points.length;
      work += pendingWork;
      strokes.push(pending);
      undone.length = 0;
    } else redraw();
    pending = null;
    pendingWork = 0;
    sync();
  }

  viewport.addEventListener("pointerdown", (event) => {
    if (busy || !viewWidth || (event.pointerType === "mouse" && event.button > 1) || pointers.size >= 2) return;
    event.preventDefault();
    const point = viewportPoint(event);
    pointers.set(event.pointerId, point);
    viewport.setPointerCapture(event.pointerId);
    if (pointers.size === 2) {
      finishStroke(false);
      gesture = "pinch";
    } else if (tool === "pan" || event.button === 1) gesture = "pan";
    else {
      gesture = "draw";
      const pixel = cropPoint(point);
      if (!pixel) return;
      if (strokes.length >= PAINT_MAX_STROKES) { warning.hidden = false; return; }
      pending = { tool, size: Number(size.value), points: [] };
      append(pixel);
      sync();
    }
  }, { signal });

  viewport.addEventListener("pointermove", (event) => {
    const previous = pointers.get(event.pointerId);
    if (!previous || busy) return;
    const point = viewportPoint(event);
    pointers.set(event.pointerId, point);
    if (gesture === "pinch") {
      const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
      if (other) setZoom(zoom * distance(point, other) / Math.max(1, distance(previous, other)), midpoint(previous, other), midpoint(point, other));
    } else if (gesture === "pan") {
      place({ x: offset.x + point.x - previous.x, y: offset.y + point.y - previous.y });
    } else if (gesture === "draw") {
      const events = event.getCoalescedEvents?.() ?? [];
      for (const move of events.length ? events : [event]) {
        const pixel = cropPoint(viewportPoint(move));
        if (pixel) append(pixel);
        else finishStroke(true);
      }
    }
  }, { signal });

  function endPointer(event: PointerEvent) {
    if (!pointers.delete(event.pointerId)) return;
    if (gesture === "draw") {
      if (event.type === "pointerup") {
        const pixel = cropPoint(viewportPoint(event));
        if (pixel) append(pixel);
      }
      finishStroke(event.type === "pointerup");
    }
    gesture = pointers.size ? "pan" : null;
  }
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    viewport.addEventListener(name, endPointer, { signal });
  }

  viewport.addEventListener("wheel", (event) => {
    if (busy || pending) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewHeight : 1;
    if (nativeZoom !== null || event.ctrlKey || event.metaKey) {
      event.preventDefault();
      if (nativeZoom === null) setZoom(zoom * Math.exp(-event.deltaY * unit * 0.008), viewportPoint(event));
    } else if (zoom > MIN_ZOOM) {
      event.preventDefault();
      place({ x: offset.x - event.deltaX * unit, y: offset.y - event.deltaY * unit });
    }
  }, { passive: false, signal });

  // Safari reports trackpad pinch through GestureEvent. Chromium reports a Ctrl+wheel gesture.
  viewport.addEventListener("gesturestart", (event) => {
    if (busy || pending) return;
    event.preventDefault();
    nativeZoom = zoom;
  }, { passive: false, signal });
  viewport.addEventListener("gesturechange", (event) => {
    if (nativeZoom === null) return;
    event.preventDefault();
    const change = event as Event & { scale: number; clientX?: number; clientY?: number };
    const anchor = typeof change.clientX === "number" && typeof change.clientY === "number"
      ? viewportPoint({ clientX: change.clientX, clientY: change.clientY }) : undefined;
    setZoom(nativeZoom * change.scale, anchor);
  }, { passive: false, signal });
  viewport.addEventListener("gestureend", () => { nativeZoom = null; }, { signal });
  viewport.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return;
    event.preventDefault();
    if (event.shiftKey) redo(); else undo();
  }, { signal });

  return {
    node, strokes,
    marked: () => mask.some(Boolean),
    painting: () => pending !== null,
    setBusy: (next: boolean) => { busy = next; sync(); },
    dispose: () => { resize.disconnect(); controller.abort(); cancelAnimationFrame(visibleFrame); },
  };
}

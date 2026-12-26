"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Clapperboard, Copy, Download, ImagePlus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { AnyProduct, Enrichment, Product } from "@/lib/types";
import { cjCopy } from "@/lib/pipeline/copy";
import { localEnrichment } from "@/lib/enrich";
import { useStore } from "@/lib/store";
import { CATALOG } from "@/lib/seed";

type Template = "photo" | "features" | "compare" | "size";
type Ratio = "1:1" | "4:5" | "9:16" | "16:9";
type Bg = "white" | "ice" | "dark" | "blur";

const BG_LABEL: Record<Bg, string> = { white: "White", ice: "Paper", dark: "Dark", blur: "Blur" };
const RATIOS: Record<Ratio, [number, number]> = { "1:1": [1080, 1080], "4:5": [1080, 1350], "9:16": [1080, 1920], "16:9": [1920, 1080] };

interface Opts {
  template: Template; ratio: Ratio; bg: Bg; brightness: number; contrast: number; sharpen: boolean;
  watermark: string; wmOpacity: number; wmPos: "br" | "center" | "tile";
}
const DEFAULTS: Opts = { template: "photo", ratio: "1:1", bg: "white", brightness: 0, contrast: 0, sharpen: false, watermark: "", wmOpacity: 0.35, wmPos: "br" };

// ------------------------------------------------------------- pixel helpers (Safari has no ctx.filter)
function adjust(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, o: Opts) {
  if (!o.brightness && !o.contrast && !o.sharpen) return;
  const img = ctx.getImageData(x, y, w, h);
  const d = img.data;
  const c = 1 + o.contrast / 100;
  const b = (o.brightness / 100) * 255;
  for (let i = 0; i < d.length; i += 4) {
    for (let k = 0; k < 3; k++) d[i + k] = Math.max(0, Math.min(255, (d[i + k] - 128) * c + 128 + b));
  }
  if (o.sharpen) {
    const src = new Uint8ClampedArray(d);
    const k = [0, -1, 0, -1, 5, -1, 0, -1, 0];
    for (let yy = 1; yy < h - 1; yy++) for (let xx = 1; xx < w - 1; xx++) for (let ch = 0; ch < 3; ch++) {
      let s = 0;
      for (let ky = -1; ky <= 1; ky++) for (let kx = -1; kx <= 1; kx++) s += src[((yy + ky) * w + (xx + kx)) * 4 + ch] * k[(ky + 1) * 3 + kx + 1];
      d[(yy * w + xx) * 4 + ch] = Math.max(0, Math.min(255, s));
    }
  }
  ctx.putImageData(img, x, y);
}

/** The interface family (Figtree, loaded by next/font) so canvas text matches the app. */
function uiFont() {
  if (typeof document === "undefined") return "ui-sans-serif, system-ui, sans-serif";
  return getComputedStyle(document.body).fontFamily || "ui-sans-serif, system-ui, sans-serif";
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrap(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxW: number, lh: number, maxLines = 3) {
  const words = text.split(" ");
  let line = "";
  let n = 0;
  for (const w of words) {
    const t = line ? `${line} ${w}` : w;
    if (ctx.measureText(t).width > maxW && line) {
      ctx.fillText(line, x, y + n * lh);
      line = w;
      if (++n >= maxLines) return;
    } else line = t;
  }
  ctx.fillText(line, x, y + n * lh);
}

function drawHero(ctx: CanvasRenderingContext2D, p: AnyProduct, img: HTMLImageElement | null, x: number, y: number, size: number, o: Opts) {
  if (img) {
    const s = Math.min(size / img.width, size / img.height);
    const w = img.width * s, h = img.height * s;
    const ix = x + (size - w) / 2, iy = y + (size - h) / 2;
    ctx.drawImage(img, ix, iy, w, h);
    adjust(ctx, Math.round(ix), Math.round(iy), Math.max(2, Math.round(w)), Math.max(2, Math.round(h)), o);
    return;
  }
  // Procedural placeholder so every template renders before you upload a supplier image: a kraft crate, stamped with initials.
  const w = size * 0.62, h = size * 0.5, d = w * 0.5, dx = d * 0.5, dy = d * 0.32;
  const fx = x + (size - w - dx) / 2, fy = y + (size - h + dy) / 2 + size * 0.04;
  const poly = (pts: number[][], fill: string) => { ctx.beginPath(); pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.closePath(); ctx.fillStyle = fill; ctx.fill(); };
  ctx.fillStyle = "rgba(28,25,21,0.10)";
  ctx.beginPath(); ctx.ellipse(fx + (w + dx) / 2, fy + h + size * 0.02, (w + dx) * 0.6, size * 0.035, 0, 0, Math.PI * 2); ctx.fill();
  poly([[fx, fy], [fx + w, fy], [fx + w + dx, fy - dy], [fx + dx, fy - dy]], "#ddbf98");
  poly([[fx + w, fy], [fx + w + dx, fy - dy], [fx + w + dx, fy + h - dy], [fx + w, fy + h]], "#ad845b");
  ctx.fillStyle = "#c9a27a"; ctx.fillRect(fx, fy, w, h);
  const tw = w * 0.16, mid = fx + w / 2;
  poly([[mid - tw / 2, fy], [mid + tw / 2, fy], [mid + tw / 2 + dx, fy - dy], [mid - tw / 2 + dx, fy - dy]], "#ebdcc0");
  ctx.fillStyle = "#ebdcc0"; ctx.fillRect(mid - tw / 2, fy, tw, h * 0.22);
  ctx.fillStyle = "#7a5634";
  ctx.font = `600 ${size * 0.13}px ${uiFont()}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(p.title.split(" ").slice(0, 2).map((t) => t[0]).join("").toUpperCase(), fx + w / 2, fy + h * 0.62);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}

function render(canvas: HTMLCanvasElement, p: AnyProduct, img: HTMLImageElement | null, o: Opts) {
  const [W, H] = RATIOS[o.ratio];
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  const dark = o.bg === "dark";
  // --- background
  if (o.bg === "blur" && img) {
    const t = document.createElement("canvas");
    t.width = 24; t.height = Math.max(1, Math.round((24 * H) / W));
    t.getContext("2d")!.drawImage(img, 0, 0, t.width, t.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(t, 0, 0, W, H);
  } else {
    ctx.fillStyle = o.bg === "white" ? "#ffffff" : o.bg === "ice" ? "#f3efe8" : "#1c1a18";
    ctx.fillRect(0, 0, W, H);
  }
  const ink = dark || o.bg === "blur" ? "#efe9de" : "#1c1915";
  const sub = dark || o.bg === "blur" ? "rgba(239,233,222,.7)" : "rgba(28,25,21,.62)";
  const accent = dark ? "#ff7a2e" : "#cf4510";
  const font = uiFont();
  const m = Math.min(W, H) * 0.08;
  const inner = Math.min(W, H) - m * 2;
  ctx.fillStyle = ink;

  // Feature and comparison images state selling points ("tracked shipping", "30-day returns") that nobody has verified
  // for a CJ product, so only the plain photo and the size chart exist for those.
  if (o.template === "photo" || (p.provenance === "cj-live" && (o.template !== "size" || !p.dimensionsCm))) {
    const size = Math.min(W - m * 2, H - m * 2);
    drawHero(ctx, p, img, (W - size) / 2, (H - size) / 2, size, o);
  } else if (o.template === "features" && p.provenance === "demo") {
    const portrait = H >= W;
    const heroSize = portrait ? inner * 0.62 : H - m * 2;
    const hx = portrait ? (W - heroSize) / 2 : m;
    const hy = portrait ? m * 1.9 : (H - heroSize) / 2;
    ctx.font = `600 ${Math.min(W, H) * 0.05}px ${font}`;
    ctx.fillStyle = ink;
    if (portrait) wrap(ctx, p.title, m, m + Math.min(W, H) * 0.04, W - m * 2, Math.min(W, H) * 0.06, 2);
    drawHero(ctx, p, img, hx, hy, heroSize, o);
    const feats = p.features.slice(0, 3);
    const fs = Math.min(W, H) * 0.036;
    ctx.font = `600 ${fs}px ${font}`;
    feats.forEach((f, i) => {
      const bx = portrait ? m : m + heroSize + m;
      const bw = portrait ? W - m * 2 : W - bx - m;
      const by = portrait ? hy + heroSize + m * 0.5 + i * (fs * 2.6) : hy + (heroSize / 3) * i + 10;
      ctx.fillStyle = dark ? "rgba(255,255,255,.08)" : "rgba(28,25,21,.06)";
      roundRect(ctx, bx, by, bw, fs * 2.1, fs * 0.6);
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.beginPath(); ctx.arc(bx + fs * 1.1, by + fs * 1.05, fs * 0.45, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#fff"; ctx.font = `600 ${fs * 0.6}px ${font}`; ctx.textAlign = "center"; ctx.fillText(String(i + 1), bx + fs * 1.1, by + fs * 1.25); ctx.textAlign = "left";
      ctx.fillStyle = ink; ctx.font = `600 ${fs}px ${font}`;
      wrap(ctx, f, bx + fs * 2, by + fs * 1.4, bw - fs * 2.4, fs * 1.1, 1);
    });
  } else if (o.template === "compare" && p.provenance === "demo") {
    ctx.font = `600 ${Math.min(W, H) * 0.052}px ${font}`;
    ctx.fillStyle = ink;
    ctx.fillText("Why it’s different", m, m + Math.min(W, H) * 0.05);
    const rows = [
      ["Reusable — no refills", p.features[0] ?? "Built to last"],
      ["Tracked shipping", `${p.shippingDaysMin}–${p.shippingDaysMax} days`],
      ["30-day returns", "Included"],
      ["Quality-checked", "Every unit"],
    ];
    const rh = (H - m * 2 - Math.min(W, H) * 0.14) / 5;
    const top = m + Math.min(W, H) * 0.1;
    const colW = (W - m * 2) / 3;
    ctx.font = `600 ${rh * 0.3}px ${font}`;
    ctx.fillStyle = accent; ctx.fillText("Us", m + colW, top + rh * 0.55);
    ctx.fillStyle = sub; ctx.fillText("Generic", m + colW * 2, top + rh * 0.55);
    rows.forEach(([a, b], i) => {
      const y = top + rh * (i + 1);
      ctx.fillStyle = dark ? "rgba(255,255,255,.06)" : "rgba(28,25,21,.05)";
      roundRect(ctx, m, y, W - m * 2, rh * 0.84, rh * 0.2); ctx.fill();
      ctx.fillStyle = ink; ctx.font = `600 ${rh * 0.26}px ${font}`;
      wrap(ctx, a, m + 24, y + rh * 0.5, colW - 30, rh * 0.3, 2);
      ctx.fillStyle = "#23804f"; ctx.font = `600 ${rh * 0.34}px ${font}`; ctx.fillText("✓", m + colW + 6, y + rh * 0.55);
      ctx.fillStyle = "#c83a30"; ctx.fillText(i === 1 ? "14–30d" : "✕", m + colW * 2 + 6, y + rh * 0.55);
      ctx.fillStyle = sub; ctx.font = `500 ${rh * 0.2}px ${font}`; ctx.fillText(b, m + colW + rh * 0.45, y + rh * 0.55);
    });
  } else if (p.dimensionsCm) {
    const size = Math.min(W, H) * 0.5;
    const portrait = H >= W;
    const hx = portrait ? (W - size) / 2 : W * 0.12;
    const hy = portrait ? m * 1.6 : (H - size) / 2;
    drawHero(ctx, p, img, hx, hy, size, o);
    const [l, w, h] = p.dimensionsCm;
    ctx.strokeStyle = accent; ctx.fillStyle = accent; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(hx, hy + size + 28); ctx.lineTo(hx + size, hy + size + 28); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(hx + size + 28, hy); ctx.lineTo(hx + size + 28, hy + size); ctx.stroke();
    ctx.font = `600 ${Math.min(W, H) * 0.04}px ${font}`; ctx.textAlign = "center";
    ctx.fillText(`${l} cm`, hx + size / 2, hy + size + 28 + Math.min(W, H) * 0.06);
    ctx.save(); ctx.translate(hx + size + 28 + Math.min(W, H) * 0.06, hy + size / 2); ctx.rotate(Math.PI / 2); ctx.fillText(`${w} cm`, 0, 0); ctx.restore();
    ctx.textAlign = "left";
    const ty = portrait ? hy + size + m * 1.9 : hy;
    const tx = portrait ? m : hx + size + m * 2.2;
    ctx.fillStyle = ink; ctx.font = `600 ${Math.min(W, H) * 0.045}px ${font}`;
    ctx.fillText("Size & specs", tx, ty);
    ctx.font = `500 ${Math.min(W, H) * 0.034}px ${font}`;
    [`Length ${l} cm`, `Width ${w} cm`, `Height ${h} cm`, ...(p.weightKg !== null ? [`Weight ${Math.round(p.weightKg * 1000)} g`] : [])].forEach((t, i) => { ctx.fillStyle = i ? sub : ink; ctx.fillText(t, tx, ty + Math.min(W, H) * 0.07 * (i + 1)); });
  }

  // --- watermark
  if (o.watermark.trim()) {
    ctx.save();
    ctx.globalAlpha = o.wmOpacity;
    ctx.fillStyle = dark || o.bg === "blur" ? "#fff" : "#1c1915";
    const fs = Math.min(W, H) * 0.035;
    ctx.font = `600 ${fs}px ${font}`;
    if (o.wmPos === "br") { ctx.textAlign = "right"; ctx.fillText(o.watermark, W - m * 0.6, H - m * 0.5); }
    else if (o.wmPos === "center") { ctx.textAlign = "center"; ctx.translate(W / 2, H / 2); ctx.rotate(-0.4); ctx.font = `600 ${fs * 2.2}px ${font}`; ctx.fillText(o.watermark, 0, 0); }
    else { ctx.rotate(-0.4); for (let yy = -H; yy < H * 1.5; yy += fs * 5) for (let xx = -W; xx < W * 1.5; xx += fs * o.watermark.length * 0.9 + fs * 3) ctx.fillText(o.watermark, xx, yy); }
    ctx.restore();
  }
}

// ------------------------------------------------------------------- video scripts
function script(p: Product, e: Enrichment, platform: "TikTok" | "Reels" | "Shorts") {
  const pain = e.persona.painPoints[0] ?? "this problem";
  const feat = p.features;
  const len = platform === "Shorts" ? "20s" : "15s";
  const audio = platform === "TikTok" ? "trending sound (check Creative Center, commercial-use library only)" : platform === "Reels" ? "licensed Meta library track, low volume" : "original voiceover + subtle loop-friendly beat";
  return [
    `${platform} · 9:16 · ${len} · ${audio}`,
    ``,
    `0–3s  HOOK — ${e.hook?.firstThreeSeconds ?? "Show the result first."}`,
    `        On-screen text: “${pain}? Watch this.”`,
    `3–7s  PROBLEM — Show the mess/pain: ${pain.toLowerCase()}. Hand-held, natural light, no music drop yet.`,
    `7–12s DEMO — Macro on “${feat[0] ?? "the key feature"}”, then “${feat[1] ?? "second benefit"}”. Overlay a counter or timer to prove speed.`,
    `12–${len === "20s" ? "17" : "15"}s PROOF — Before/after split screen. ${feat[2] ? `Text: “${feat[2]}”.` : ""}`,
    `${len === "20s" ? "17–20s" : "15s  "} CTA — “Ships in ${p.shippingDaysMin}–${p.shippingDaysMax} days · 30-day returns · link in ${platform === "Shorts" ? "description" : "bio"}”.`,
    ``,
    `Caption: ${e.persona.adAngles[0] ?? ""} #${p.category.split(" ")[0].toLowerCase()} #fyp`,
    `Compliance: no medical claims, no fake reviews, disclose paid partnerships.`,
  ].join("\n");
}

// -------------------------------------------------------------------------- component
/** The video script quotes features, delivery times and returns, so it is offered for demo products only. */
function VideoScript({ product, enrichment }: { product: Product; enrichment?: Enrichment }) {
  const settings = useStore((s) => s.settings);
  const e = useMemo(() => enrichment ?? localEnrichment(product, settings, CATALOG), [enrichment, product, settings]);
  const [platform, setPlatform] = useState<"TikTok" | "Reels" | "Shorts">("TikTok");
  const text = script(product, e, platform);
  return (
    <div className="surface p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-[15px] font-medium"><Clapperboard className="size-4 text-muted-foreground" strokeWidth={1.75} /> Short-form video script</h3>
        <div className="flex items-center gap-2">
          <Tabs value={platform} onValueChange={(v) => setPlatform(v as typeof platform)}><TabsList><TabsTrigger value="TikTok">TikTok</TabsTrigger><TabsTrigger value="Reels">Reels</TabsTrigger><TabsTrigger value="Shorts">Shorts</TabsTrigger></TabsList></Tabs>
          <Button variant="outline" size="icon" aria-label="Copy script" onClick={() => { navigator.clipboard.writeText(text).then(() => toast.success("Script copied")); }}><Copy /></Button>
        </div>
      </div>
      <pre className="scrollbar-thin overflow-x-auto whitespace-pre-wrap rounded-[10px] bg-raised p-4 font-mono text-[12px] leading-5">{text}</pre>
    </div>
  );
}

export function MediaStudio({ product, enrichment }: { product: AnyProduct; enrichment?: Enrichment }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [o, setO] = useState<Opts>(DEFAULTS);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const settings = useStore((s) => s.settings);
  const demo = product.provenance === "demo";
  const slug = useMemo(() => (product.provenance === "cj-live" ? cjCopy(product, settings).slug : (enrichment ?? localEnrichment(product, settings, CATALOG)).seo.slug), [enrichment, product, settings]);

  useEffect(() => { if (canvasRef.current) render(canvasRef.current, product, img, o); }, [product, img, o]);
  // Revoke object URLs we create for uploads.
  const urlRef = useRef<string | null>(null);
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);

  const onFile = useCallback((f: File | undefined) => {
    if (!f) return;
    if (!/^image\/(png|jpe?g|webp)$/.test(f.type)) { toast.error("Use a PNG, JPG or WebP image"); return; }
    if (f.size > 12 * 1024 * 1024) { toast.error("Image is over 12 MB"); return; }
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(f);
    urlRef.current = url;
    const i = new Image();
    i.onload = () => setImg(i);
    i.onerror = () => toast.error("Could not read that image");
    i.src = url;
  }, []);

  const download = () => {
    canvasRef.current?.toBlob((b) => {
      if (!b) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(b);
      a.download = `${slug}-${o.template}-${o.ratio.replace(":", "x")}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }, "image/png");
  };

  const set = <K extends keyof Opts>(k: K, v: Opts[K]) => setO((x) => ({ ...x, [k]: v }));
  const [pw, ph] = RATIOS[o.ratio];

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="space-y-6">
        <div className="surface p-5 sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <Tabs value={o.template} onValueChange={(v) => set("template", v as Template)}>
              <TabsList className="h-auto! flex-wrap">
                <TabsTrigger value="photo">Clean photo</TabsTrigger>
                {demo && <TabsTrigger value="features">Feature highlight</TabsTrigger>}
                {demo && <TabsTrigger value="compare">Comparison</TabsTrigger>}
                {(demo || product.dimensionsCm) && <TabsTrigger value="size">Size chart</TabsTrigger>}
              </TabsList>
            </Tabs>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => fileRef.current?.click()}><ImagePlus /> {img ? "Replace image" : "Upload supplier image"}</Button>
              <Button onClick={download}><Download /> Download PNG</Button>
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(ev) => onFile(ev.target.files?.[0])} aria-label="Upload product image" />
            </div>
          </div>
          <div className="grid place-items-center rounded-[12px] bg-raised p-4 sm:p-8">
            <canvas ref={canvasRef} className="max-h-[560px] w-auto max-w-full rounded-[8px] shadow-[var(--shadow-float)]" style={{ aspectRatio: `${pw} / ${ph}` }} role="img" aria-label={`Preview of the ${o.template} image for ${product.title}`} />
          </div>
          <p className="mt-4 text-[13px] leading-5 text-muted-foreground">Rendered in your browser: images never leave your device. Lifestyle scenes, upscaling and background removal would run as server jobs later; these templates are the always-on, free layer.{!demo && " For supplier products there are no feature, comparison or video-script templates: they would state things nobody has checked."}</p>
        </div>

        {product.provenance === "demo" && <VideoScript product={product} enrichment={enrichment} />}
      </div>

      <div className="surface h-fit space-y-6 p-5">
        <div className="flex items-center justify-between"><h3 className="text-[15px] font-medium">Adjust</h3><button className="inline-flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-[13px] text-muted-foreground transition-colors hover:bg-raised hover:text-foreground" onClick={() => setO(DEFAULTS)}><RotateCcw className="size-3.5" /> Reset</button></div>
        <div className="space-y-2">
          <Label className="text-[13px] font-normal text-muted-foreground">Aspect ratio</Label>
          <div className="grid grid-cols-4 gap-1.5">{(Object.keys(RATIOS) as Ratio[]).map((r) => <button key={r} onClick={() => set("ratio", r)} className={cn("h-8 rounded-[8px] border px-2 text-[13px] transition-colors", o.ratio === r ? "border-foreground bg-card text-foreground" : "text-muted-foreground hover:bg-raised hover:text-foreground")}>{r}</button>)}</div>
        </div>
        <div className="space-y-2">
          <Label className="text-[13px] font-normal text-muted-foreground">Background</Label>
          <div className="grid grid-cols-4 gap-1.5">{(["white", "ice", "dark", "blur"] as Bg[]).map((b) => <button key={b} onClick={() => set("bg", b)} disabled={b === "blur" && !img} className={cn("h-8 rounded-[8px] border px-2 text-[13px] transition-colors disabled:opacity-40", o.bg === b ? "border-foreground bg-card text-foreground" : "text-muted-foreground hover:bg-raised hover:text-foreground")}>{BG_LABEL[b]}</button>)}</div>
        </div>
        <div className="space-y-2"><div className="flex justify-between"><Label className="text-[13px] font-normal text-muted-foreground">Brightness</Label><span className="tabular font-mono text-[12px] text-muted-foreground">{o.brightness}</span></div><Slider value={[o.brightness]} min={-40} max={40} onValueChange={(v) => set("brightness", Array.isArray(v) ? v[0] : v)} disabled={!img} aria-label="Brightness" /></div>
        <div className="space-y-2"><div className="flex justify-between"><Label className="text-[13px] font-normal text-muted-foreground">Contrast</Label><span className="tabular font-mono text-[12px] text-muted-foreground">{o.contrast}</span></div><Slider value={[o.contrast]} min={-40} max={60} onValueChange={(v) => set("contrast", Array.isArray(v) ? v[0] : v)} disabled={!img} aria-label="Contrast" /></div>
        <label className="flex items-center justify-between text-[14px]"><span>Sharpen</span><input type="checkbox" className="size-4 accent-[var(--primary)]" checked={o.sharpen} disabled={!img} onChange={(ev) => set("sharpen", ev.target.checked)} /></label>
        {!img && <p className="text-[13px] leading-5 text-muted-foreground">Upload an image to enable brightness, contrast, sharpen and blur-fill.</p>}
        <div className="space-y-3 border-t pt-5">
          <Label className="text-[13px] font-normal text-muted-foreground" htmlFor="wm">Watermark (optional)</Label>
          <Input id="wm" value={o.watermark} onChange={(ev) => set("watermark", ev.target.value.slice(0, 40))} placeholder="yourstore.com" className="h-9" />
          <div className="grid grid-cols-3 gap-1.5">{([["br", "Corner"], ["center", "Center"], ["tile", "Tiled"]] as const).map(([k, l]) => <button key={k} onClick={() => set("wmPos", k)} className={cn("h-8 rounded-[8px] border px-2 text-[13px] transition-colors", o.wmPos === k ? "border-foreground bg-card text-foreground" : "text-muted-foreground hover:bg-raised hover:text-foreground")}>{l}</button>)}</div>
          <Slider value={[Math.round(o.wmOpacity * 100)]} min={10} max={80} onValueChange={(v) => set("wmOpacity", (Array.isArray(v) ? v[0] : v) / 100)} aria-label="Watermark opacity" />
        </div>
      </div>
    </div>
  );
}

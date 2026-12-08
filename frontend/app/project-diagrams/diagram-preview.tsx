"use client";

import { useEffect, useId, useState } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";

type ImageDiagram = { src: string; width: number; height: number };

let rendererPromise: ReturnType<typeof loadRenderer> | undefined;

async function loadRenderer() {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    htmlLabels: false,
    maxTextSize: 24_000,
    maxEdges: 120,
    suppressErrorRendering: true,
    theme: "base",
    fontFamily: "Inter, Microsoft YaHei, PingFang SC, sans-serif",
    themeVariables: {
      primaryColor: "#eef2ff",
      primaryTextColor: "#1e293b",
      primaryBorderColor: "#9ca9de",
      secondaryColor: "#e6f3f5",
      tertiaryColor: "#f8fafc",
      lineColor: "#566783",
      actorBkg: "#eef2ff",
      actorBorder: "#9ca9de",
      noteBkgColor: "#fff7df",
      noteBorderColor: "#e3c78a",
    },
  });
  return mermaid;
}

function safeDiagramText(source: string) {
  return source
    .replace(/^\s*---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "")
    .replace(/%%\{[\s\S]*?\}%%/g, "")
    .replace(/^\s*(?:click|link|links|style|classDef)\b[^\n]*$/gim, "")
    .trim();
}

async function renderImage(source: string, id: string): Promise<ImageDiagram> {
  const text = safeDiagramText(source);
  if (/(?:\bimg\s*:|@import\b|\burl\s*\()/i.test(text)) {
    throw new Error("图中有外部资源引用");
  }
  rendererPromise ??= loadRenderer().catch((error: unknown) => {
    rendererPromise = undefined;
    throw error;
  });
  const renderer = await rendererPromise;
  const { svg } = await renderer.render(id, text);
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  const [, , rawWidth, rawHeight] = (root.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  const width = Math.ceil(rawWidth);
  const height = Math.ceil(rawHeight);
  if (!(width > 0 && height > 0)) throw new Error("图解没有可用的画布尺寸");
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  root.removeAttribute("style");
  const serialized = new XMLSerializer().serializeToString(root);
  return { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`, width, height };
}

export function DiagramPreview({ source, title, footer }: { source: string; title: string; footer?: string }) {
  const reactId = useId();
  const [image, setImage] = useState<ImageDiagram | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [zoom, setZoom] = useState<number | null>(null);

  useEffect(() => {
    let current = true;
    const id = `project-diagram-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    renderImage(source, id).then((result) => {
      if (!current) return;
      setImage(result);
      setStatus("ready");
    }).catch(() => {
      if (current) setStatus("error");
    });
    return () => { current = false; };
  }, [reactId, source]);

  const controlClass = "inline-flex h-8 items-center justify-center gap-1.5 rounded px-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40";
  const visibleWidth = image ? image.width * (zoom ?? 1) : 0;

  return (
    <>
      <div className="overflow-hidden rounded-lg border border-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2">
          <span className="text-xs font-medium text-slate-600">图解预览</span>
          <div className="flex items-center gap-1" aria-label="缩放图解">
            <button type="button" title="适应画布" className={controlClass} aria-pressed={zoom === null} disabled={!image} onClick={() => setZoom(null)}><Maximize2 className="h-3.5 w-3.5" />适应</button>
            <button type="button" aria-label="缩小图解" className={controlClass} disabled={!image || (zoom ?? 1) <= 0.5} onClick={() => setZoom((value) => Math.max(0.5, (value ?? 1) - 0.25))}><Minus className="h-4 w-4" /></button>
            <button type="button" aria-label="放大图解" className={controlClass} disabled={!image || (zoom ?? 0) >= 2.5} onClick={() => setZoom((value) => value === null ? 1 : Math.min(2.5, value + 0.25))}><Plus className="h-4 w-4" /></button>
          </div>
        </div>
        <div
          role="region"
          aria-label="图解画布"
          tabIndex={0}
          className="min-h-52 max-h-[65vh] overflow-auto p-4 focus-visible:outline-offset-[-3px] sm:p-6"
          style={{ background: "radial-gradient(#d6dfec 0.8px, #f8fafc 0.8px) 0 0 / 16px 16px" }}
        >
          {image && status === "ready" ? (
            // Mermaid output is displayed as an image with its own intrinsic dimensions.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={image.src} alt={title} width={image.width} height={image.height} className="mx-auto block h-auto" style={{ width: visibleWidth, maxWidth: zoom === null ? "100%" : "none" }} />
          ) : (
            <div className="grid min-h-40 place-items-center text-center text-sm text-slate-600" role="status">
              {status === "loading" ? "正在绘制图解…" : "这张图无法渲染，可在下方查看 Mermaid 原文。"}
            </div>
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-2 text-xs text-slate-500">
        <details className="min-w-0 max-w-full">
          <summary className="cursor-pointer font-medium text-slate-600">查看 Mermaid 原文</summary>
          <pre className="mt-2 max-h-52 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3 font-mono leading-5">{source}</pre>
        </details>
        {footer ? <span>{footer}</span> : null}
      </div>
    </>
  );
}

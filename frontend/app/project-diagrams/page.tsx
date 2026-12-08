"use client";

import { useState } from "react";
import Link from "next/link";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clsx } from "clsx";
import { ArrowUpRight, BookOpen, FolderOpen, GitFork, Layers3, LoaderCircle, Network, RefreshCw, Sparkles, Workflow } from "lucide-react";

import { PrimaryButton } from "@/components/ui/card";
import { apiGet, apiPost } from "@/lib/api";
import { DiagramPreview } from "./diagram-preview";

type Repository = { id: string; full_name: string; clone_url?: string | null; default_branch?: string | null };
type DiagramKind = "architecture" | "workflow" | "sequence" | "data" | "other";
type Source = { id: string; title: string; source_type: "project_doc" | "knowledge_file"; path?: string | null; line?: number | null; excerpt: string };
type ProjectDiagram = {
  id: string;
  title: string;
  description: string;
  kind: DiagramKind;
  mermaid: string;
  origin: "document" | "ai";
  sources: Source[];
};
type DiagramLibrary = {
  document_count: number;
  document_diagrams: ProjectDiagram[];
  generated_diagrams: ProjectDiagram[];
  ai_status: "empty" | "current" | "stale";
  can_generate: boolean;
  generated_at?: string | null;
  model?: string | null;
  index_status: string;
  last_scan_at?: string | null;
  index_error?: string | null;
};
type IndexState = { status: string };

const categories = {
  architecture: { label: "架构图", Icon: Layers3 },
  workflow: { label: "流程图", Icon: Workflow },
  sequence: { label: "时序图", Icon: GitFork },
  data: { label: "数据关系", Icon: Network },
  other: { label: "图解", Icon: Network },
};
const outlineButton = "inline-flex h-9 items-center justify-center gap-2 rounded-md border border-line bg-white px-3 text-sm font-medium text-slate-700 hover:border-indigo-200 hover:text-indigo-700 disabled:opacity-45";
const libraryPath = (repoId: string) => `/api/repos/${repoId}/project-diagrams`;
const libraryKey = (repoId: string) => ["project-diagrams", "library", repoId] as const;
const indexKey = (repoId: string) => ["project-diagrams", "index", repoId] as const;
const dateTime = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" });

export default function ProjectDiagramsPage() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return <QueryClientProvider client={client}><ProjectDiagrams /></QueryClientProvider>;
}

function ProjectDiagrams() {
  const queryClient = useQueryClient();
  const [activeRepo, setActiveRepo] = useState("");
  const [selectedId, setSelectedId] = useState("");

  const repositories = useQuery({
    queryKey: ["project-diagrams", "repositories"],
    queryFn: ({ signal }) => apiGet<Repository[]>("/api/repos", { signal }),
    staleTime: 30_000,
  });
  const repo = repositories.data?.find((item) => item.id === activeRepo) ?? repositories.data?.[0];
  const repoId = repo?.id ?? "";
  const library = useQuery({
    queryKey: libraryKey(repoId),
    queryFn: ({ signal }) => apiGet<DiagramLibrary>(libraryPath(repoId), { signal }),
    refetchInterval: (query) => query.state.data?.index_status === "building" ? 2_000 : 25_000,
    enabled: Boolean(repoId),
  });
  const index = useQuery({
    queryKey: indexKey(repoId),
    queryFn: ({ signal }) => apiGet<IndexState>(`/api/repos/${repoId}/memory-index/state`, { signal }),
    refetchInterval: 25_000,
    enabled: Boolean(repoId && library.data?.index_status === "ready"),
  });
  const scan = useMutation({
    mutationFn: (id: string) => apiPost(`/api/repos/${id}/memory-index/scan`, {}),
    onSuccess: (_, id) => Promise.all([
      queryClient.invalidateQueries({ queryKey: libraryKey(id) }),
      queryClient.invalidateQueries({ queryKey: indexKey(id) }),
    ]),
  });
  const generation = useMutation({
    mutationFn: (id: string) => apiPost<DiagramLibrary>(`${libraryPath(id)}/generate`, {}),
    onMutate: (id) => queryClient.cancelQueries({ queryKey: libraryKey(id) }),
    onSuccess: (next, id) => queryClient.setQueryData(libraryKey(id), next),
    onSettled: (_, __, id) => queryClient.invalidateQueries({ queryKey: libraryKey(id) }),
  });

  const data = library.data;
  const original = data?.document_diagrams ?? [];
  const generated = data?.generated_diagrams ?? [];
  const selected = [...generated, ...original].find((item) => item.id === selectedId)
    ?? (data?.ai_status === "current" ? generated[0] : original[0])
    ?? original[0] ?? generated[0];
  const scanning = (scan.isPending && scan.variables === repoId) || data?.index_status === "building";
  const generating = generation.isPending && generation.variables === repoId;
  const documentsChanged = !scanning && index.data?.status === "stale";
  const canGenerate = Boolean(data?.document_count && data.can_generate && data.ai_status !== "current" && !documentsChanged);
  const error = repositories.error || library.error || (scan.variables === repoId ? scan.error : null) || (generation.variables === repoId ? generation.error : null);

  return (
    <div className="mx-auto w-full max-w-[1380px] px-1 pb-8 pt-4 sm:px-3 sm:pt-6">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold leading-tight tracking-tight text-ink">项目图解</h1>
          <p className="mt-1.5 text-sm leading-6 text-slate-600">从项目文档看懂模块分工、调用顺序和数据流。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => scan.mutate(repoId)} disabled={!repo || scanning || generating} className={outlineButton}>
            {scanning ? <LoaderCircle className="h-4 w-4 motion-safe:animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {scanning ? "正在扫描资料…" : "重新扫描文档"}
          </button>
          <PrimaryButton type="button" disabled={!canGenerate || scanning || generating} onClick={() => generation.mutate(repoId)}>
            {generating ? <LoaderCircle className="h-4 w-4 motion-safe:animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {generating ? "正在生成…" : data?.ai_status === "stale" ? "更新 AI 图解" : data?.ai_status === "current" ? "AI 图解已是最新" : "生成 AI 图解"}
          </PrimaryButton>
        </div>
      </header>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-line bg-white px-4 py-3">
        <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium text-slate-700">
          项目仓库
          <select className="h-8 max-w-full rounded-md border border-line bg-slate-50 px-2 text-sm text-ink" aria-label="项目仓库" value={repoId} disabled={!repo} onChange={(event) => { setActiveRepo(event.target.value); setSelectedId(""); }}>
            {repo ? repositories.data?.map((item) => <option key={item.id} value={item.id}>{item.full_name}</option>) : <option value="">{repositories.isPending ? "正在加载…" : "暂无仓库"}</option>}
          </select>
        </label>
        {data ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
            <span>{data.document_count} 份已索引文档</span>
            {data.last_scan_at ? <span>最近扫描 {dateTime.format(new Date(data.last_scan_at))}</span> : null}
            {data.generated_at ? <span>图解生成于 {dateTime.format(new Date(data.generated_at))}</span> : null}
          </div>
        ) : null}
      </div>

      {error || data?.index_error ? <div role="alert" className="mb-4 rounded-md border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800">{error?.message || data?.index_error}</div> : null}
      {documentsChanged ? <p role="status" className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">检测到项目文档有变动。重新扫描文档后，原图和图解状态会更新。</p> : data?.ai_status === "stale" ? <p role="status" className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">{data.document_count ? "资料或模型配置已变化。点击「更新 AI 图解」，用当前资料重绘。" : "引用资料已移除。索引新文档后可重新生成。"}</p> : null}
      {data && !data.can_generate && data.ai_status !== "current" ? <p className="mb-4 text-xs text-slate-600">配置模型后可从已索引文档生成图解。</p> : null}

      <div className="grid min-h-[30rem] overflow-hidden rounded-xl border border-line bg-white lg:grid-cols-[minmax(15rem,19rem)_minmax(0,1fr)]">
        <aside aria-label="图解目录" className="min-w-0 max-h-56 overflow-y-auto border-b border-line bg-slate-50/60 lg:max-h-none lg:border-b-0 lg:border-r">
          {generated.length ? <DiagramList title="AI 图解" diagrams={generated} active={selected?.id} onSelect={setSelectedId} /> : null}
          {original.length ? <DiagramList title="文档原图" diagrams={original} active={selected?.id} onSelect={setSelectedId} /> : null}
          {!selected ? <p className="p-4 text-sm leading-6 text-slate-500">{library.isPending && repo ? "正在读取文档中的图…" : "已有图解会显示在这里。"}</p> : null}
        </aside>

        {repo && selected ? (
          <DiagramDetail key={`${repoId}:${selected.id}`} repo={repo} diagram={selected} stale={selected.origin === "ai" && data?.ai_status === "stale"} model={data?.model} />
        ) : (
          <div className="grid min-h-[20rem] place-items-center px-6 py-10 text-center">
            <div className="max-w-sm">
              <FolderOpen className="mx-auto h-8 w-8 text-indigo-500" />
              <h2 className="mt-4 text-lg font-semibold text-ink">{repositories.isPending || (repo && library.isPending) ? "正在读取项目图解" : repo ? "暂无项目图解" : "先连接一个项目仓库"}</h2>
              <p className="mt-2 text-sm leading-6 text-slate-600">{data?.document_count ? "可以用已索引的文档生成项目图解。" : "索引项目文档后，这里会显示文档原图，也可生成 AI 图解。"}</p>
              <Link href={repo ? "/knowledge" : "/repos"} className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-indigo-700 hover:underline">{repo ? "查看项目知识" : "查看仓库"}<ArrowUpRight className="h-3.5 w-3.5" /></Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function DiagramList({ title, diagrams, active, onSelect }: { title: string; diagrams: ProjectDiagram[]; active?: string; onSelect: (id: string) => void }) {
  return (
    <section className="border-b border-line px-2 py-3 last:border-b-0">
      <h2 className="px-2 pb-2 text-xs font-semibold text-slate-600">{title}</h2>
      <ul className="grid gap-0.5 sm:grid-cols-2 lg:grid-cols-1">
        {diagrams.map((diagram) => {
          const { Icon, label } = categories[diagram.kind];
          const isActive = diagram.id === active;
          return (
            <li key={diagram.id} className="min-w-0">
              <button type="button" aria-pressed={isActive} onClick={() => onSelect(diagram.id)} className={clsx("flex w-full items-start gap-2.5 rounded-md px-2.5 py-2.5 text-left text-sm", isActive ? "bg-indigo-100/80 text-indigo-950" : "text-slate-700 hover:bg-slate-100")}>
                <Icon className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                <span className="min-w-0 break-words"><span className="block font-medium leading-5">{diagram.title}</span><span className="mt-0.5 block text-xs text-slate-600">{label}</span></span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function DiagramDetail({ repo, diagram, stale, model }: { repo: Repository; diagram: ProjectDiagram; stale: boolean; model?: string | null }) {
  const renderKey = `${diagram.id}:${diagram.mermaid}`;
  return (
    <article className="min-w-0 p-4 sm:p-5 lg:p-6">
      <div className="mb-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <h2 className="break-words text-xl font-semibold tracking-tight text-ink">{diagram.title}</h2>
          <span className="rounded bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">{diagram.origin === "ai" ? "AI 生成" : "来自文档"}</span>
          {stale ? <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">待更新</span> : null}
        </div>
        {diagram.description ? <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">{diagram.description}</p> : null}
      </div>

      <DiagramPreview key={renderKey} source={diagram.mermaid} title={diagram.title} footer={diagram.origin === "ai" && model ? `生成模型 ${model}` : undefined} />

      <div className="mt-5 border-t border-line pt-4">
        <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink"><BookOpen className="h-4 w-4 text-indigo-600" />引用文档</h3>
        <ul className="grid gap-2">
          {diagram.sources.map((source) => {
            const href = documentLink(repo, source);
            return (
              <li key={source.id} className="min-w-0 rounded-md border border-slate-200 p-3 text-sm">
                {href ? <a href={href} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-start gap-1.5 font-medium text-indigo-700 hover:underline"><span className="break-words">{source.title}</span><ArrowUpRight className="mt-1 h-3.5 w-3.5 shrink-0" /></a> : <p className="break-words font-medium text-slate-800">{source.title}</p>}
                {source.path ? <p className="mt-1 break-all font-mono text-xs text-slate-500">{source.path}{source.line ? `:${source.line}` : ""}</p> : null}
                {source.excerpt ? <details className="mt-1.5 text-xs leading-5 text-slate-600"><summary className="cursor-pointer">查看资料摘录</summary><p className="mt-1 break-words">{source.excerpt}</p></details> : null}
              </li>
            );
          })}
        </ul>
      </div>
    </article>
  );
}

function documentLink(repo: Repository, source: Source) {
  if (source.source_type !== "project_doc" || !repo.clone_url || !repo.default_branch || !source.path) return undefined;
  try {
    const url = new URL(repo.clone_url);
    if (url.protocol !== "https:" || url.username || url.password) return undefined;
    const path = source.path.split("/").map(encodeURIComponent).join("/");
    url.pathname = `${url.pathname.replace(/\.git\/?$|\/$/, "")}/blob/${encodeURIComponent(repo.default_branch)}/${path}`;
    url.search = "";
    url.hash = source.line ? `L${source.line}` : "";
    return url.href;
  } catch {
    return undefined;
  }
}

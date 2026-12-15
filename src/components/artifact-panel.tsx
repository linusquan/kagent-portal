"use client";

/**
 * Side workbench adapted from assistant-ui's with-artifacts example
 * (`examples/with-artifacts/app/artifact-surface.tsx`): a source/preview
 * toggle and a sandboxed iframe.
 *
 * That example fills the panel from an AI-SDK `render_html` tool. kagent
 * does not emit that tool. This panel reads ```html fences, A2A file
 * parts (proto `raw` base64 or `url`), and files the agent saved under
 * the session's contextId. HTML from disk is fetched as text and passed
 * as srcdoc, with the same sandbox.
 */

import type { FileArtifact } from "@/src/lib/a2a";
import { Code2Icon, DownloadIcon, EyeIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";


export type PanelItem =
  | { kind: "html"; id: string; title: string; html: string; partial: boolean }
  | { kind: "file"; id: string; title: string; file: FileArtifact };

export function ArtifactPanel({
  items,
  selectedId,
  onSelect,
  onClose,
}: {
  items: PanelItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const selected = items.find((item) => item.id === selectedId) ?? items.at(-1) ?? null;
  const [view, setView] = useState<"preview" | "code">("preview");

  useEffect(() => {
    setView("preview");
  }, [selected?.id]);

  const download = () => {
    if (!selected) return;
    if (selected.kind === "html") {
      const blob = new Blob([selected.html], { type: "text/html" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${selected.title.replace(/\s+/g, "-").toLowerCase() || "artifact"}.html`;
      link.click();
      URL.revokeObjectURL(url);
      return;
    }
    const link = document.createElement("a");
    link.href = selected.file.href;
    link.download = selected.file.filename;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.click();
  };

  return (
    <aside className="panel" data-testid="artifact-panel">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-[var(--border)] px-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{selected?.title ?? "Artifact"}</p>
          <p className="text-muted-foreground font-mono text-[10px] tracking-[0.14em] uppercase">
            {selected?.kind === "html"
              ? selected.partial
                ? "HTML · still writing"
                : "HTML artifact"
              : selected?.kind === "file"
                ? selected.file.mediaType
                : "Nothing yet"}
          </p>
        </div>
        {selected?.kind === "html" && (
          <div className="bg-muted flex rounded-lg p-0.5">
            <button
              type="button"
              aria-pressed={view === "preview"}
              onClick={() => setView("preview")}
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs ${view === "preview" ? "bg-card shadow-sm" : "text-muted-foreground"}`}
            >
              <EyeIcon className="size-3.5" />
              Preview
            </button>
            <button
              type="button"
              aria-pressed={view === "code"}
              onClick={() => setView("code")}
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs ${view === "code" ? "bg-card shadow-sm" : "text-muted-foreground"}`}
            >
              <Code2Icon className="size-3.5" />
              Code
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={download}
          disabled={!selected}
          aria-label="Download artifact"
          className="hover:bg-muted grid size-8 place-items-center rounded-md disabled:opacity-40"
        >
          <DownloadIcon className="size-4" />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close artifact panel"
          className="hover:bg-muted grid size-8 place-items-center rounded-md"
        >
          <XIcon className="size-4" />
        </button>
      </header>

      {items.length > 1 && (
        <div className="flex gap-1 overflow-x-auto border-b border-[var(--border)] px-3 py-2">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className={`shrink-0 rounded-full px-2.5 py-1 text-xs ${item.id === selected?.id ? "bg-foreground text-background" : "bg-muted text-muted-foreground"}`}
            >
              {item.title}
            </button>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 p-3">
        {!selected && (
          <p className="text-muted-foreground px-2 pt-8 text-sm">
            HTML the agent writes, files it attaches, and files it saves for this session show up here.
          </p>
        )}
        {selected?.kind === "html" && view === "preview" && (
          <iframe
            data-testid="artifact-preview"
            title={`Preview of ${selected.title}`}
            sandbox="allow-scripts"
            srcDoc={selected.html}
            className="h-full w-full rounded-xl border border-[var(--border)] bg-white"
          />
        )}
        {selected?.kind === "html" && view === "code" && (
          <pre className="bg-foreground text-background h-full overflow-auto rounded-xl p-4 font-mono text-[12.5px] leading-6">
            {selected.html || " "}
          </pre>
        )}
        {selected?.kind === "file" && selected.file.mediaType.startsWith("image/") && (
          <div className="grid h-full place-items-center">
            {/* Remote and data URLs are the agent's file part, rendered as an image, not executed. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={selected.file.href}
              alt={selected.file.filename}
              className="max-h-full max-w-full rounded-lg"
            />
          </div>
        )}
        {selected?.kind === "file" && !selected.file.mediaType.startsWith("image/") && (
          <div className="px-2 pt-6">
            <p className="text-sm">{selected.file.filename}</p>
            <a className="text-primary mt-2 inline-block text-sm underline" href={selected.file.href} download={selected.file.filename}>
              Download
            </a>
          </div>
        )}
      </div>
    </aside>
  );
}

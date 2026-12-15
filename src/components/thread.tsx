"use client";

/**
 * Chat surface adapted from assistant-ui's Thread
 * (registry item `thread`, https://r.assistant-ui.com/thread.json)
 * and the empty-state suggestion row in that same component.
 *
 * Voice, attachments, branching, and tool-call groups are left out.
 * kagent owns the agent loop; this thread only renders the transcript
 * the portal's external store feeds it.
 */

import {
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  type TextMessagePartComponent,
  type ReasoningMessagePartComponent,
} from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import { ArrowDownIcon } from "lucide-react";
import type { ReactNode } from "react";
import remarkGfm from "remark-gfm";
import type { Skill } from "@/src/lib/skills";
import { SkillComposer } from "./skill-menu";

function previewText(text: string): string {
  const closed = text.replace(
    /```(?:html|HTML)\s*\r?\n?[\s\S]*?```/g,
    "\n\n*HTML artifact — preview it in the side panel.*\n\n",
  );
  return closed.replace(
    /```(?:html|HTML)\s*\r?\n?[\s\S]*$/g,
    "\n\n*Writing an HTML artifact…*\n\n",
  );
}

const MarkdownText: TextMessagePartComponent = ({ text, status }) => {
  if (!text) {
    if (status.type === "running") {
      return (
        <p className="text-muted-foreground m-0 flex items-center gap-2 text-sm">
          <span className="inline-block size-1.5 animate-pulse rounded-full bg-current" />
          Working
        </p>
      );
    }
    return null;
  }
  return (
    <MarkdownTextPrimitive
      className="aui-md"
      remarkPlugins={[remarkGfm]}
      preprocess={previewText}
    />
  );
};

const Reasoning: ReasoningMessagePartComponent = ({ text }) => {
  if (!text) return null;
  return (
    <details className="text-muted-foreground mb-2 text-sm">
      <summary className="cursor-pointer">Reasoning</summary>
      <p className="mt-1 whitespace-pre-wrap">{text}</p>
    </details>
  );
};

const UserMessage = () => (
  <MessagePrimitive.Root className="flex justify-end" data-role="user">
    <div className="bg-foreground text-background max-w-[40rem] rounded-2xl rounded-br-md px-3.5 py-2 text-[0.95rem] leading-relaxed">
      <MessagePrimitive.Parts components={{ Text: MarkdownText }} />
    </div>
  </MessagePrimitive.Root>
);

const AssistantMessage = () => (
  <MessagePrimitive.Root className="max-w-[44rem]" data-role="assistant">
    <MessagePrimitive.Parts components={{ Text: MarkdownText, Reasoning }} />
  </MessagePrimitive.Root>
);

const ThreadMessage = () => {
  const role = useAuiState((state) => state.message.role);
  if (role === "user") return <UserMessage />;
  return <AssistantMessage />;
};

export function Thread({
  notice,
  suggestions,
  onSuggest,
  skills,
}: {
  notice?: ReactNode;
  suggestions: { title: string; label: string; prompt: string }[];
  onSuggest: (prompt: string) => void;
  skills: Skill[];
}) {
  const isEmpty = useAuiState((state) => state.thread.messages.length === 0);

  return (
    <ThreadPrimitive.Root className="bg-background flex h-full min-h-0 flex-col">
      <ThreadPrimitive.Viewport className="flex flex-1 flex-col overflow-y-auto">
        <div className={`mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 pt-6 ${isEmpty ? "justify-center" : ""}`}>
          {isEmpty && (
            <div className="mb-6 px-1">
              <p className="font-serif text-3xl tracking-tight">What should the agent do?</p>
              <p className="text-muted-foreground mt-2 max-w-lg text-sm">
                The portal only forwards this turn. kagent runs the agent, the tools, and the approvals.
              </p>
              <div className="mt-4 flex flex-col gap-1">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion.prompt}
                    type="button"
                    onClick={() => onSuggest(suggestion.prompt)}
                    className="hover:bg-foreground/[0.04] flex items-baseline gap-2 rounded-md px-1 py-1.5 text-left text-sm"
                  >
                    <span className="text-muted-foreground font-mono text-xs">&gt;</span>
                    <span>
                      {suggestion.title}{" "}
                      <span className="text-muted-foreground">{suggestion.label}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mb-8 flex flex-col gap-5">
            <ThreadPrimitive.Messages>{() => <ThreadMessage />}</ThreadPrimitive.Messages>
          </div>

          <ThreadPrimitive.ViewportFooter className="bg-background sticky bottom-0 mt-auto pb-4">
            <ThreadPrimitive.ScrollToBottom className="border-border bg-card absolute -top-12 left-1/2 grid size-8 -translate-x-1/2 place-items-center rounded-full border disabled:invisible">
              <ArrowDownIcon className="size-4" />
            </ThreadPrimitive.ScrollToBottom>
            {notice}
            <SkillComposer skills={skills} />
          </ThreadPrimitive.ViewportFooter>
        </div>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
}

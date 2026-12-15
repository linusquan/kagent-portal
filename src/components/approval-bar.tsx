"use client";

/**
 * Answer a kagent HITL pause.
 * tool_approval_request -> tool_approval_response (id is the tool id).
 * ask_user_request -> ask_user_response, answers in question order.
 * A pause with no structured payload cannot be resumed; the docs say so.
 */

import type { AskUserRequest, HitlRequest, HitlResponse, ToolApprovalRequest } from "@/src/lib/a2a";
import { useState } from "react";

export function ApprovalBar({
  request,
  statusText,
  state,
  busy,
  onSubmit,
}: {
  request: HitlRequest | undefined;
  statusText?: string;
  state: string;
  busy: boolean;
  onSubmit: (response: HitlResponse, text: string) => void;
}) {
  if (state === "auth-required") {
    return (
      <div className="border-border mb-2 rounded-xl border bg-amber-50 px-3 py-2 text-sm text-amber-950">
        <p className="font-medium">Authentication required</p>
        <p className="mt-1">
          The task is in <code>AUTH_REQUIRED</code>. Collecting credentials here is not built yet.
        </p>
      </div>
    );
  }

  if (!request) {
    return (
      <div className="border-border mb-2 rounded-xl border bg-amber-50 px-3 py-2 text-sm text-amber-950">
        <p className="font-medium">Input required</p>
        <p className="mt-1">{statusText || "The agent is waiting."}</p>
        <p className="mt-1 text-amber-900/80">
          This pause has no HITL payload, so it cannot be answered. TODO: only a structured
          <code> tool_approval_request </code>
          or
          <code> ask_user_request </code>
          can be resumed.
        </p>
      </div>
    );
  }

  if (request.type === "tool_approval_request") {
    return <ToolApproval request={request} statusText={statusText} busy={busy} onSubmit={onSubmit} />;
  }
  return <AskUser request={request} statusText={statusText} busy={busy} onSubmit={onSubmit} />;
}

function ToolApproval({
  request,
  statusText,
  busy,
  onSubmit,
}: {
  request: ToolApprovalRequest;
  statusText?: string;
  busy: boolean;
  onSubmit: (response: HitlResponse, text: string) => void;
}) {
  const [decisions, setDecisions] = useState<Record<string, boolean | undefined>>({});
  const [reason, setReason] = useState("");
  const tools = request.nested?.tools?.length ? request.nested.tools : request.tools;
  const ready = tools.every((tool) => decisions[tool.id] !== undefined);
  const who = request.nested?.subagent_name;

  return (
    <div className="border-border mb-2 rounded-xl border bg-[var(--sheet)] px-3 py-3 text-sm shadow-sm" data-testid="approval-bar">
      <p className="font-medium">Approval needed{who ? ` · ${who}` : ""}</p>
      <p className="text-muted-foreground mt-1">{request.hint || statusText}</p>
      <ul className="mt-2 flex flex-col gap-2">
        {tools.map((tool) => (
          <li key={tool.id} className="border-border rounded-lg border px-2.5 py-2">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-mono text-[13px]">{tool.name}</p>
                <pre className="text-muted-foreground mt-1 max-h-24 overflow-auto font-mono text-[11px]">
                  {JSON.stringify(tool.args ?? {}, null, 2)}
                </pre>
              </div>
              <div className="flex shrink-0 gap-1">
                <button
                  type="button"
                  aria-pressed={decisions[tool.id] === true}
                  onClick={() => setDecisions((prev) => ({ ...prev, [tool.id]: true }))}
                  className={`rounded-full px-2.5 py-1 text-xs ${decisions[tool.id] === true ? "bg-emerald-700 text-white" : "bg-muted"}`}
                >
                  Approve
                </button>
                <button
                  type="button"
                  aria-pressed={decisions[tool.id] === false}
                  onClick={() => setDecisions((prev) => ({ ...prev, [tool.id]: false }))}
                  className={`rounded-full px-2.5 py-1 text-xs ${decisions[tool.id] === false ? "bg-primary text-primary-foreground" : "bg-muted"}`}
                >
                  Reject
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
      {tools.some((tool) => decisions[tool.id] === false) && (
        <label className="mt-2 block text-xs">
          Rejection reason, optional
          <input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            className="border-border mt-1 w-full rounded-md border bg-transparent px-2 py-1 text-sm"
          />
        </label>
      )}
      <button
        type="button"
        disabled={!ready || busy}
        onClick={() => {
          const approvals = tools.map((tool) => ({
            id: tool.id,
            approved: decisions[tool.id] === true,
            ...(decisions[tool.id] === false && reason.trim()
              ? { rejection_reason: reason.trim() }
              : {}),
          }));
          const approved = approvals.every((item) => item.approved);
          onSubmit(
            { type: "tool_approval_response", approvals },
            approved ? "Approved" : "Rejected",
          );
        }}
        className="bg-primary text-primary-foreground mt-3 rounded-full px-3 py-1.5 text-xs disabled:opacity-40"
      >
        Send decision
      </button>
    </div>
  );
}

function AskUser({
  request,
  statusText,
  busy,
  onSubmit,
}: {
  request: AskUserRequest;
  statusText?: string;
  busy: boolean;
  onSubmit: (response: HitlResponse, text: string) => void;
}) {
  const [answers, setAnswers] = useState<string[][]>(() => request.questions.map(() => []));
  const ready = request.questions.every((question, index) => {
    const chosen = answers[index] ?? [];
    return question.choices?.length ? chosen.length > 0 : chosen[0]?.trim();
  });

  const toggle = (index: number, choice: string, multiple: boolean) => {
    setAnswers((prev) => {
      const next = prev.map((item) => [...item]);
      const current = next[index] ?? [];
      if (multiple) {
        next[index] = current.includes(choice)
          ? current.filter((item) => item !== choice)
          : [...current, choice];
      } else {
        next[index] = [choice];
      }
      return next;
    });
  };

  return (
    <div className="border-border mb-2 rounded-xl border bg-[var(--sheet)] px-3 py-3 text-sm" data-testid="approval-bar">
      <p className="font-medium">The agent needs an answer</p>
      {statusText && statusText !== request.questions[0]?.question && (
        <p className="text-muted-foreground mt-1">{statusText}</p>
      )}
      <div className="mt-2 flex flex-col gap-3">
        {request.questions.map((question, index) => (
          <fieldset key={question.question} className="min-w-0">
            <legend className="mb-1">{question.question}</legend>
            {question.choices?.length ? (
              <div className="flex flex-wrap gap-1">
                {question.choices.map((choice) => {
                  const on = (answers[index] ?? []).includes(choice);
                  return (
                    <button
                      key={choice}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggle(index, choice, question.multiple === true)}
                      className={`rounded-full px-2.5 py-1 text-xs ${on ? "bg-foreground text-background" : "bg-muted"}`}
                    >
                      {choice}
                    </button>
                  );
                })}
              </div>
            ) : (
              <input
                value={answers[index]?.[0] ?? ""}
                onChange={(event) =>
                  setAnswers((prev) => {
                    const next = prev.map((item) => [...item]);
                    next[index] = [event.target.value];
                    return next;
                  })
                }
                className="border-border w-full rounded-md border bg-transparent px-2 py-1"
              />
            )}
          </fieldset>
        ))}
      </div>
      <button
        type="button"
        disabled={!ready || busy}
        onClick={() => {
          const cleaned = answers.map((answer) => answer.map((item) => item.trim()).filter(Boolean));
          onSubmit(
            { type: "ask_user_response", id: request.id, answers: cleaned.map((answer) => ({ answer })) },
            cleaned.flat().join(", "),
          );
        }}
        className="bg-primary text-primary-foreground mt-3 rounded-full px-3 py-1.5 text-xs disabled:opacity-40"
      >
        Send answer
      </button>
    </div>
  );
}

"use client";

import { ComposerPrimitive, unstable_useComposerInput, useAuiState } from "@assistant-ui/react";
import { ArrowUpIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { slashPrefix, type Skill } from "@/src/lib/skills";

export function SkillComposer({ skills }: { skills: Skill[] }) {
  const { value, setText } = unstable_useComposerInput();
  const running = useAuiState((state) => state.thread.isRunning);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const prefix = slashPrefix(value);
  const filtered =
    prefix === null
      ? []
      : skills.filter((skill) => skill.name.toLowerCase().startsWith(prefix.toLowerCase()));
  const open = prefix !== null && dismissedFor !== value && filtered.length > 0;
  const choice = filtered[Math.min(active, Math.max(filtered.length - 1, 0))];

  useEffect(() => {
    setActive(0);
  }, [prefix]);

  const pick = (name: string) => {
    const next = `/${name} `;
    setText(next);
    setDismissedFor(next);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(next.length, next.length);
    });
  };

  return (
    <div className="relative">
      {open && (
        <ul
          role="listbox"
          aria-label="Skills"
          id="skill-menu"
          data-testid="skill-menu"
          className="border-border bg-card absolute right-0 bottom-full left-0 z-10 mb-2 max-h-56 overflow-auto rounded-xl border p-1 shadow-sm"
        >
          {filtered.map((skill) => {
            const selected = skill.name === choice?.name;
            return (
              <li key={skill.name} role="presentation">
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-testid={`skill-${skill.name}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(skill.name)}
                  className={`flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left ${selected ? "bg-muted" : "hover:bg-muted/70"}`}
                >
                  <span className="font-mono text-sm">/{skill.name}</span>
                  {skill.description && (
                    <span className="text-muted-foreground text-xs">{skill.description}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <ComposerPrimitive.Root className="border-foreground/12 focus-within:border-foreground/30 rounded-2xl border bg-[color-mix(in_oklab,var(--color-muted)_45%,transparent)] p-2">
        <ComposerPrimitive.Input
          ref={inputRef}
          placeholder="Message the agent"
          rows={1}
          autoFocus
          aria-label="Message"
          aria-expanded={open}
          aria-controls={open ? "skill-menu" : undefined}
          className="placeholder:text-muted-foreground/70 max-h-40 min-h-10 w-full resize-none bg-transparent px-2 py-1 text-base outline-none"
          onKeyDown={(event) => {
            if (event.key === "Escape" && prefix !== null) {
              event.preventDefault();
              setDismissedFor(value);
              return;
            }
            if (!open || !choice) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((index) => (index + 1) % filtered.length);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((index) => (index - 1 + filtered.length) % filtered.length);
            } else if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              pick(choice.name);
            }
          }}
        />
        <div className="flex items-center justify-end">
          {running ? (
            <ComposerPrimitive.Cancel
              aria-label="Stop generating"
              className="bg-foreground text-background grid size-8 place-items-center rounded-full disabled:opacity-40"
            >
              <SquareIcon className="size-3.5 fill-current" />
            </ComposerPrimitive.Cancel>
          ) : (
            <ComposerPrimitive.Send
              aria-label="Send message"
              className="bg-primary text-primary-foreground grid size-8 place-items-center rounded-full disabled:opacity-40"
            >
              <ArrowUpIcon className="size-4" />
            </ComposerPrimitive.Send>
          )}
        </div>
      </ComposerPrimitive.Root>
    </div>
  );
}

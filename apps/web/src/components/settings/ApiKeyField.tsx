"use client";

import { useId, useState, type ReactNode } from "react";
import { Eye, EyeOff, Plus, RotateCcw, X } from "lucide-react";
import { Badge, Button, Field, IconButton, inputClass, cn, type Tone } from "@/components/ui";

/** A saved key's state, from GET /api/settings/keys (matched to the key by its mask, in order). */
export interface KeyStatus {
  id: string;
  status: "connected" | "empty" | "refused" | "unreachable" | "saved";
  detail: string;
}

const STATUS: Record<KeyStatus["status"], { label: string; tone: Tone }> = {
  connected: { label: "Connected", tone: "success" },
  empty: { label: "Used up", tone: "warning" },
  refused: { label: "Refused", tone: "danger" },
  unreachable: { label: "Not checked", tone: "neutral" },
  saved: { label: "Saved", tone: "neutral" },
};

const MASK = "••••";
const split = (v: string) => v.split(/[\s,;]+/).filter(Boolean);
const isMasked = (v: string) => v.includes(MASK);
/** A new key shown before it is saved: its start and end only. */
const preview = (k: string) => (k.length > 12 ? `${k.slice(0, 4)}…${k.slice(-4)}` : `${MASK}`);

/**
 * The keys saved for one service, each on its own row with whether it works and what it has left.
 * Several keys (for example several free accounts) are used together: see each service's note.
 *
 * `value` is the draft: one entry per line, masked entries ("••••abcd", as GET /api/settings returns
 * them) are saved keys that stay, anything else is a new key; a saved key missing from it is removed
 * when the page is saved. `saved` is the same list as stored.
 */
export function ApiKeyField({
  id,
  service,
  label,
  hint,
  placeholder,
  value,
  saved,
  statuses,
  onChange,
  validate,
}: {
  id: string;
  /** Plain name for button labels, e.g. "SerpApi key". */
  service: string;
  label: ReactNode;
  hint?: ReactNode;
  placeholder: string;
  value: string;
  /** The keys stored now, masked, one per line. */
  saved: string;
  /** Each saved key's state, when checked. */
  statuses?: KeyStatus[];
  onChange: (value: string) => void;
  /** A message for a new key that cannot work, or null. */
  validate?: (key: string) => string | null;
}) {
  const [adding, setAdding] = useState("");
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();
  const entries = split(value);
  const savedList = split(saved);
  // Saved keys no longer in the draft are removed on save; matched by mask and position, like the server
  const kept = [...entries.filter(isMasked)];
  const removed = savedList.filter((m) => {
    const i = kept.indexOf(m);
    if (i < 0) return true;
    kept.splice(i, 1);
    return false;
  });
  const statusFor = (mask: string, nth: number) => statuses?.filter((s) => s.id === mask)[nth];

  const add = () => {
    const keys = split(adding);
    if (!keys.length) return;
    for (const k of keys) {
      if (isMasked(k)) return setError("Paste the whole key; a masked one cannot be added.");
      const problem = validate?.(k);
      if (problem) return setError(problem);
    }
    const fresh = keys.filter((k) => !entries.includes(k));
    if (!fresh.length) return setError("That key is already in the list.");
    onChange([...entries, ...fresh].join("\n"));
    setAdding("");
    setError(null);
    setVisible(false);
  };
  const remove = (i: number) => onChange(entries.filter((_, n) => n !== i).join("\n"));
  const undo = (mask: string) => onChange([...entries, mask].join("\n"));

  const count = entries.length;
  return (
    <Field
      htmlFor={id}
      hintId={hintId}
      label={
        <span className="flex flex-wrap items-center gap-2">
          {label}
          {count > 1 && <Badge tone="info">{count} keys</Badge>}
        </span>
      }
      hint={hint}
    >
      {count > 0 && (
        <ul className="mb-2 divide-y divide-zinc-100 rounded-lg border border-zinc-200 bg-white" aria-label={`Saved ${service}s`}>
          {entries.map((entry, i) => {
            const isSaved = isMasked(entry);
            const nth = entries.slice(0, i).filter((e) => e === entry).length;
            const st = isSaved ? statusFor(entry, nth) : undefined;
            const meta = st ? STATUS[st.status] : null;
            return (
              <li key={`${entry}-${i}`} className="flex items-start gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm text-zinc-800">{isSaved ? entry : preview(entry)}</span>
                    {!isSaved && <Badge tone="warning">Not saved yet</Badge>}
                    {isSaved && meta && <Badge tone={meta.tone}>{meta.label}</Badge>}
                    {isSaved && !st && statuses === undefined && <Badge tone="neutral">Checking…</Badge>}
                    {count > 1 && <span className="text-xs text-zinc-500">#{i + 1}</span>}
                  </div>
                  {st?.detail && <p className="mt-0.5 text-xs text-zinc-600">{st.detail}</p>}
                  {!isSaved && <p className="mt-0.5 text-xs text-zinc-500">Checked after you save.</p>}
                </div>
                <IconButton aria-label={`Remove ${service} ${isSaved ? entry : preview(entry)}`} tone="danger" onClick={() => remove(i)}>
                  <X className="h-4 w-4" />
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}
      {removed.length > 0 && (
        <div className="mb-2 space-y-1">
          {removed.map((m, i) => (
            <p key={`${m}-${i}`} className="flex items-center gap-2 text-xs text-red-700">
              <span className="font-mono">{m}</span> will be removed when you save
              <button type="button" className="inline-flex items-center gap-1 text-accent-700 hover:underline" onClick={() => undo(m)}>
                <RotateCcw className="h-3 w-3" aria-hidden /> Keep it
              </button>
            </p>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <input
            id={id}
            type={visible ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            placeholder={count ? `Add another ${service}` : placeholder}
            aria-describedby={error ? `${id}-error` : hintId}
            aria-invalid={Boolean(error)}
            value={adding}
            onChange={(e) => {
              setAdding(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
            className={cn(inputClass, "pr-10 font-mono")}
          />
          {adding && (
            <div className="absolute inset-y-0 right-1 flex items-center">
              <IconButton aria-label={visible ? `Hide ${service}` : `Show ${service}`} onClick={() => setVisible(!visible)}>
                {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </IconButton>
            </div>
          )}
        </div>
        <Button type="button" onClick={add} disabled={!adding.trim()} aria-label={`Add ${service}`}>
          <Plus className="h-4 w-4" aria-hidden /> Add
        </Button>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-red-700">
          {error}
        </p>
      )}
    </Field>
  );
}

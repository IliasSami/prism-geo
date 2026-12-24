"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Eye, Plus, Trash2 } from "lucide-react";
import { PERMISSION_IDS, PERMISSIONS, ROLE_IDS, ROLES, roleCan, type Role } from "@prismgeo/core";
import { Badge, Button, Card, CardHeader, EmptyState, Field, IconButton, Notice, Table, cn, inputClass, td, th } from "@/components/ui";
import { LocalTime } from "@/components/LocalTime";
import { request } from "@/components/request";
import { setPreview } from "@/components/team/Access";

interface Member {
  id: string;
  email: string;
  name: string;
  role: Role;
  brandIds: string[] | null;
  active: boolean;
  /** The address does not end in a company domain, so it cannot sign in. */
  outsideCompany: boolean;
  lastSeenAt: string | null;
}
interface Activity {
  id: number;
  at: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  brandId: string | null;
  detail: string | null;
  status: number;
}
interface Data {
  members: Member[];
  domains: string[];
  activity: Activity[];
  clients: Array<{ id: string; name: string }>;
}

const roleLabel = (r: string) => (r in ROLES ? ROLES[r as Role].label : r);
const EMPTY = { name: "", email: "", role: "viewer" as Role, brandIds: null as string[] | null };

/** All clients, or a chosen list. Admins always see all; a client guest always needs a list. */
function ClientPicker({ clients, role, value, onChange, disabled, label }: { clients: Data["clients"]; role: Role; value: string[] | null; onChange: (v: string[] | null) => void; disabled?: boolean; label: string }) {
  if (role === "admin") return <span className="text-sm text-zinc-500">All clients</span>;
  const chosen = value ?? [];
  return (
    <details className="group">
      <summary className="cursor-pointer text-sm text-zinc-700 hover:text-zinc-900" aria-label={label}>
        {value === null ? (role === "client_guest" ? "Choose clients" : "All clients") : clients.filter((c) => chosen.includes(c.id)).map((c) => c.name).join(", ") || "Choose clients"}
      </summary>
      <div className="mt-2 max-h-48 space-y-1 overflow-y-auto">
        {role !== "client_guest" && (
          <label className="flex min-h-8 items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-accent-600" checked={value === null} disabled={disabled} onChange={(e) => onChange(e.target.checked ? null : clients.map((c) => c.id))} />
            All clients, also new ones
          </label>
        )}
        {(value !== null || role === "client_guest") &&
          clients.map((c) => (
            <label key={c.id} className="flex min-h-8 items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="h-4 w-4 accent-accent-600"
                checked={chosen.includes(c.id)}
                disabled={disabled}
                onChange={(e) => onChange(e.target.checked ? [...chosen, c.id] : chosen.filter((id) => id !== c.id))}
              />
              {c.name}
            </label>
          ))}
      </div>
    </details>
  );
}

export function TeamClient() {
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState(EMPTY);
  /** Edits not saved yet, per person. */
  const [drafts, setDrafts] = useState<Record<string, Pick<Member, "role" | "brandIds">>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [preview, setPreviewRole] = useState<Role>("viewer");

  const load = useCallback(async () => {
    try {
      const res = await request("/api/team/members", { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(body?.members)) throw new Error(body?.error || "The team list could not be loaded.");
      setData(body);
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    }
  }, []);
  useEffect(() => void load(), [load]);

  async function send(method: "POST" | "PATCH" | "DELETE", body: object, done: string): Promise<boolean> {
    setBusy(true);
    setMessage(null);
    try {
      const res = await request("/api/team/members", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const answer = await res.json().catch(() => null);
      if (!res.ok) throw new Error(answer?.error || "That did not work. Try again.");
      setMessage({ ok: true, text: done });
      await load();
      return true;
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const clearDraft = (id: string) => setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== id)));

  if (!data) return message ? <Notice tone="danger" action={<Button size="sm" onClick={() => (setMessage(null), void load())}>Retry</Button>}>{message.text}</Notice> : <div className="skeleton h-56 w-full" aria-busy="true" aria-label="Loading people" />;
  const clientName = (id: string | null) => (id ? (data.clients.find((c) => c.id === id)?.name ?? "Deleted client") : "");

  return (
    <div className="space-y-6">
      {message && <Notice tone={message.ok ? "success" : "danger"}>{message.text}</Notice>}

      <Card>
        <CardHeader title="Add a person" description={data.domains.length ? `They sign in with their company address, ending in ${data.domains.map((d) => `@${d}`).join(" or ")}. No password is stored here.` : "They sign in with this e-mail address. No password is stored here."} />
        <form
          className="grid gap-4 p-5 md:grid-cols-2 lg:grid-cols-[1fr_1.3fr_1fr_1fr_auto] lg:items-start"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await send("POST", form, `${form.name} was added as ${ROLES[form.role].label}.`)) setForm(EMPTY);
          }}
        >
          <Field label="Name" htmlFor="person-name">
            <input id="person-name" required minLength={2} maxLength={100} className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Work e-mail" htmlFor="person-email">
            <input id="person-email" type="email" required maxLength={254} className={inputClass} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <Field label="Role" htmlFor="person-role" hint={ROLES[form.role].description}>
            <select id="person-role" className={inputClass} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role, brandIds: null })}>
              {ROLE_IDS.map((r) => (
                <option key={r} value={r}>
                  {ROLES[r].label}
                </option>
              ))}
            </select>
          </Field>
          <div className="space-y-1.5">
            <div className="text-sm font-medium text-zinc-700">Clients</div>
            <div className="py-1.5">
              <ClientPicker clients={data.clients} role={form.role} value={form.brandIds} onChange={(brandIds) => setForm({ ...form, brandIds })} label="Clients this person can see" />
            </div>
          </div>
          <Button type="submit" variant="primary" disabled={busy} className="lg:mt-[26px]">
            <Plus className="h-4 w-4" aria-hidden /> Add
          </Button>
        </form>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="Team" description="Changes apply to the person's next click." />
        {data.members.length === 0 ? (
          <EmptyState title="Nobody added yet" description="PrismGEO always works on the computer it runs on, even with an empty list." />
        ) : (
          <Table label="Team" className="min-w-[760px]">
            <thead>
              <tr>
                <th className={th}>Person</th>
                <th className={th}>Role</th>
                <th className={th}>Clients</th>
                <th className={th}>Last seen</th>
                <th className={th}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.members.map((m) => {
                const draft = drafts[m.id] ?? { role: m.role, brandIds: m.brandIds };
                const edited = JSON.stringify(draft) !== JSON.stringify({ role: m.role, brandIds: m.brandIds });
                const edit = (patch: Partial<typeof draft>) => setDrafts({ ...drafts, [m.id]: { ...draft, ...patch } });
                return (
                  <tr key={m.id}>
                    <td className={td}>
                      <div className={cn("font-medium", m.active ? "text-zinc-900" : "text-zinc-500")}>{m.name}</div>
                      <div className="text-sm text-zinc-500">{m.email}</div>
                      {!m.active ? <Badge tone="warning">No access</Badge> : m.outsideCompany && <Badge tone="danger">Not a company address: cannot sign in</Badge>}
                    </td>
                    <td className={td}>
                      <select aria-label={`Role of ${m.name}`} className={cn(inputClass, "min-w-36")} value={draft.role} disabled={busy} onChange={(e) => edit({ role: e.target.value as Role })}>
                        {ROLE_IDS.map((r) => (
                          <option key={r} value={r}>
                            {ROLES[r].label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className={cn(td, "max-w-[220px]")}>
                      <ClientPicker clients={data.clients} role={draft.role} value={draft.brandIds} onChange={(brandIds) => edit({ brandIds })} disabled={busy} label={`Clients ${m.name} can see`} />
                    </td>
                    <td className={cn(td, "whitespace-nowrap text-sm text-zinc-500")}>{m.lastSeenAt ? <LocalTime iso={m.lastSeenAt} /> : "Never"}</td>
                    <td className={td}>
                      <div className="flex items-center justify-end gap-1">
                        {edited ? (
                          <>
                            <Button size="sm" variant="primary" disabled={busy} onClick={async () => (await send("PATCH", { id: m.id, ...draft }, `${m.name}'s access was changed.`)) && clearDraft(m.id)}>
                              Save
                            </Button>
                            <Button size="sm" variant="ghost" disabled={busy} onClick={() => clearDraft(m.id)}>
                              Cancel
                            </Button>
                          </>
                        ) : (
                          <Button size="sm" disabled={busy} onClick={() => send("PATCH", { id: m.id, active: !m.active }, m.active ? `${m.name} can no longer sign in.` : `${m.name} can sign in again.`)}>
                            {m.active ? "Switch off" : "Switch on"}
                          </Button>
                        )}
                        <IconButton
                          aria-label={`Remove ${m.name}`}
                          tone="danger"
                          disabled={busy}
                          onClick={() => window.confirm(`Remove ${m.name} from the team list? Their past activity stays in the log.`) && void send("DELETE", { id: m.id }, `${m.name} was removed.`)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </IconButton>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>

      <Card className="overflow-hidden">
        <CardHeader
          title="What each role can do"
          actions={
            <>
              <div className="w-40">
              <select aria-label="Role to preview" className={inputClass} value={preview} onChange={(e) => setPreviewRole(e.target.value as Role)}>
                {ROLE_IDS.filter((r) => r !== "admin").map((r) => (
                  <option key={r} value={r}>
                    {ROLES[r].label}
                  </option>
                ))}
              </select>
              </div>
              <Button
                onClick={async () => {
                  const problem = await setPreview(preview);
                  if (problem) setMessage({ ok: false, text: problem });
                }}
              >
                <Eye className="h-4 w-4" aria-hidden /> Preview
              </Button>
            </>
          }
        />
        <Table label="Permissions by role" className="min-w-[860px]">
          <thead>
            <tr>
              <th className={th}>Can do</th>
              {ROLE_IDS.map((r) => (
                <th key={r} className={cn(th, "text-center")} title={ROLES[r].description}>
                  {ROLES[r].label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PERMISSION_IDS.map((p) => (
              <tr key={p}>
                <td className={cn(td, "text-zinc-800")}>{PERMISSIONS[p]}</td>
                {ROLE_IDS.map((r) => (
                  <td key={r} className={cn(td, "text-center")}>
                    {roleCan(r, p) ? (
                      <>
                        <Check className="mx-auto h-4 w-4 text-emerald-700" aria-hidden />
                        <span className="sr-only">Yes</span>
                      </>
                    ) : (
                      <>
                        <span className="text-zinc-500" aria-hidden>
                          –
                        </span>
                        <span className="sr-only">No</span>
                      </>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="Activity" description="The last 100 changes, exports and refused attempts." />
        {data.activity.length === 0 ? (
          <EmptyState title="Nothing recorded yet" description="Changes and exports appear here from now on." />
        ) : (
          <Table label="Activity" className="min-w-[640px]">
            <thead>
              <tr>
                <th className={th}>When</th>
                <th className={th}>Who</th>
                <th className={th}>What</th>
                <th className={th}>Client</th>
                <th className={th}>Result</th>
              </tr>
            </thead>
            <tbody>
              {data.activity.map((a) => (
                <tr key={a.id}>
                  <td className={cn(td, "whitespace-nowrap text-sm text-zinc-500")}>
                    <LocalTime iso={a.at} />
                  </td>
                  <td className={td}>
                    <div className="text-zinc-900">{a.actorEmail === "this computer" ? "PrismGEO computer" : a.actorEmail}</div>
                    <div className="text-xs text-zinc-500">{roleLabel(a.actorRole)}</div>
                  </td>
                  <td className={td}>
                    {a.action}
                    {a.detail && <span className="text-zinc-500"> ({a.detail})</span>}
                  </td>
                  <td className={cn(td, "text-zinc-700")}>{clientName(a.brandId)}</td>
                  <td className={td}>
                    <Badge tone={a.status < 300 ? "success" : a.status === 403 ? "danger" : "warning"}>{a.status < 300 ? "Done" : a.status === 403 ? "Refused" : "Not done"}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}

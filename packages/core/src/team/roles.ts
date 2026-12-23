/**
 * Roles and what each may do. Only admins control what is asked and when (crawl.run,
 * tracking.manage, settings.manage): audits run on one computer, with its accounts and limits, so
 * one person in charge keeps them free of duplicates. Everyone else asks or suggests.
 * The server checks these on every page, API route and MCP tool;
 * the dashboard also uses them to hide what a person cannot open. No database access here, so
 * the same list serves the server and the browser.
 */
export const PERMISSIONS = {
  "view.summary": "Overview, competitors, results per question and reports",
  "view.insights": "Gaps, sources and the full question list",
  "view.answers": "Full AI answers",
  "view.engines": "Engine status",
  "view.spend": "Spending against the limits",
  collab: "Comment and work on tasks",
  "tracking.suggest": "Suggest questions and competitors",
  "crawl.request": "Ask for an audit",
  "data.export": "Export data",
  "tracking.manage": "Change tracked questions and competitors",
  "crawl.run": "Approve, start and stop audits",
  "clients.manage": "Add, edit and delete clients",
  "settings.manage": "Engines, keys, schedule, backups and logs",
  "team.manage": "People, roles and activity log",
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const PERMISSION_IDS = Object.keys(PERMISSIONS) as Permission[];

export const ROLE_IDS = ["admin", "founder", "decision_maker", "seo_lead", "analyst", "content", "viewer", "client_guest"] as const;
export type Role = (typeof ROLE_IDS)[number];

export const ROLES: Record<Role, { label: string; description: string; permissions: readonly Permission[] }> = {
  admin: { label: "Admin", description: "Complete control", permissions: PERMISSION_IDS },
  founder: {
    label: "Founder",
    description: "Sees all results, answers and spending; comments and suggests",
    permissions: ["view.summary", "view.insights", "view.answers", "view.engines", "view.spend", "collab", "tracking.suggest", "data.export"],
  },
  decision_maker: { label: "Decision maker", description: "Results, gaps and sources; comments and suggests", permissions: ["view.summary", "view.insights", "collab", "tracking.suggest"] },
  seo_lead: {
    label: "SEO/GEO lead",
    description: "All results and spending; asks for audits, suggests what to track",
    permissions: ["view.summary", "view.insights", "view.answers", "view.engines", "view.spend", "collab", "tracking.suggest", "crawl.request", "data.export"],
  },
  analyst: {
    label: "Analyst",
    description: "Checks and exports the data; asks for audits",
    permissions: ["view.summary", "view.insights", "view.answers", "view.engines", "collab", "tracking.suggest", "crawl.request", "data.export"],
  },
  content: { label: "Content", description: "Gaps, sources and answers to write from", permissions: ["view.summary", "view.insights", "view.answers", "collab", "tracking.suggest"] },
  viewer: { label: "Viewer", description: "Results and reports only", permissions: ["view.summary"] },
  client_guest: { label: "Client guest", description: "Results and reports of the clients you choose", permissions: ["view.summary"] },
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLE_IDS as readonly string[]).includes(value);
}

export function roleCan(role: Role, permission: Permission): boolean {
  return ROLES[role].permissions.includes(permission);
}

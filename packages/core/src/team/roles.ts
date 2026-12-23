/**
 * Roles and what each may do. The server checks these on every page, API route and MCP tool;
 * the dashboard also uses them to hide what a person cannot open. No database access here, so
 * the same list serves the server and the browser.
 */
export const PERMISSIONS = {
  "view.summary": "Overview, competitors and the summary report",
  "view.insights": "Gaps, sources and tracked questions",
  "view.answers": "Full AI answers",
  "view.engines": "Engine status",
  "data.export": "Export data",
  "tracking.manage": "Change tracked questions and competitors",
  "crawl.run": "Start and stop audits",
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
    description: "Sees all results and answers; changes nothing",
    permissions: ["view.summary", "view.insights", "view.answers", "view.engines", "data.export"],
  },
  decision_maker: { label: "Decision maker", description: "Results, gaps and sources", permissions: ["view.summary", "view.insights"] },
  seo_lead: {
    label: "SEO/GEO lead",
    description: "Runs the programme: questions, competitors and audits",
    permissions: ["view.summary", "view.insights", "view.answers", "view.engines", "data.export", "tracking.manage", "crawl.run"],
  },
  analyst: {
    label: "Analyst",
    description: "Checks and exports the data",
    permissions: ["view.summary", "view.insights", "view.answers", "view.engines", "data.export"],
  },
  content: { label: "Content", description: "Gaps, sources and answers to write from", permissions: ["view.summary", "view.insights", "view.answers"] },
  viewer: { label: "Viewer", description: "Summary only", permissions: ["view.summary"] },
  client_guest: { label: "Client guest", description: "Summary of the clients you choose", permissions: ["view.summary"] },
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLE_IDS as readonly string[]).includes(value);
}

export function roleCan(role: Role, permission: Permission): boolean {
  return ROLES[role].permissions.includes(permission);
}

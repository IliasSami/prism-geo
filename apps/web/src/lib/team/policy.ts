import type { Permission } from "@prismgeo/core";

/**
 * What each API route needs. route() in _lib/http looks a request up here and refuses anything
 * that is not listed, so a new route is closed until someone decides who may call it
 * (test/team-policy.test.ts fails until it is added).
 */
export interface Rule {
  needs: Permission;
  /** Written to the activity log under this name. Leave out for plain reads. */
  log?: string;
  /** Judged by the person's own role, not the one they preview (so a preview can be ended). */
  realRole?: boolean;
}

export const API_RULES: Record<string, Rule> = {
  "GET /api/actions": { needs: "settings.manage" },
  "POST /api/actions": { needs: "settings.manage", log: "Handled a request that needs a person" },
  "GET /api/autopilot": { needs: "settings.manage" },
  "POST /api/autopilot": { needs: "settings.manage", log: "Switched the autopilot" },
  "GET /api/backup": { needs: "settings.manage", log: "Downloaded a full backup" },
  "GET /api/brands": { needs: "view.summary" },
  "POST /api/brands": { needs: "clients.manage", log: "Added a client" },
  "PATCH /api/brands": { needs: "clients.manage", log: "Edited a client" },
  "DELETE /api/brands": { needs: "clients.manage", log: "Deleted a client" },
  "POST /api/brands/active": { needs: "view.summary" },
  // The capture extension also sends its own token, checked in the route
  // Answers taken on another computer would mix with the measured ones, so this is for admins too
  "GET /api/capture/context": { needs: "settings.manage" },
  "POST /api/capture": { needs: "settings.manage", log: "Saved a captured answer" },
  "GET /api/capture/token": { needs: "settings.manage" },
  "POST /api/capture/token": { needs: "settings.manage", log: "Replaced the capture token" },
  "GET /api/comments": { needs: "collab" },
  "POST /api/comments": { needs: "collab" },
  "DELETE /api/comments": { needs: "collab", log: "Deleted a comment" },
  "GET /api/competitors": { needs: "view.summary" },
  "POST /api/competitors": { needs: "tracking.manage", log: "Added a competitor" },
  "PATCH /api/competitors": { needs: "tracking.manage", log: "Edited a competitor" },
  "DELETE /api/competitors": { needs: "tracking.manage", log: "Deleted a competitor" },
  "GET /api/competitors/suggestions": { needs: "tracking.manage" },
  "GET /api/connector": { needs: "settings.manage" },
  "GET /api/crawl/gaps": { needs: "crawl.request" },
  "POST /api/crawl/start": { needs: "crawl.run", log: "Started an audit" },
  "GET /api/crawl/status": { needs: "view.summary" },
  "POST /api/crawl/stop": { needs: "crawl.run", log: "Stopped an audit" },
  "GET /api/engines/location": { needs: "view.engines" },
  "GET /api/engines/location/calibrate": { needs: "view.engines" },
  "POST /api/engines/location/calibrate": { needs: "settings.manage", log: "Started a location check" },
  "GET /api/engines/sessions": { needs: "settings.manage" },
  "POST /api/engines/sessions": { needs: "settings.manage", log: "Opened or checked an engine session" },
  "DELETE /api/engines/sessions": { needs: "settings.manage", log: "Removed an engine session" },
  // The summary report is for everyone; the route asks for data.export for anything else
  "GET /api/export": { needs: "view.summary", log: "Exported data" },
  "GET /api/geo/locations": { needs: "settings.manage" },
  "GET /api/logs": { needs: "settings.manage" },
  "POST /api/prompts": { needs: "tracking.manage", log: "Added questions" },
  "PATCH /api/prompts": { needs: "tracking.manage", log: "Changed a question" },
  "DELETE /api/prompts": { needs: "tracking.manage", log: "Deleted a question" },
  "GET /api/pulse": { needs: "view.summary" },
  "POST /api/reanalyze": { needs: "tracking.manage", log: "Re-checked past answers" },
  "GET /api/reports": { needs: "view.summary" },
  "POST /api/reports": { needs: "data.export", log: "Kept a report" },
  "DELETE /api/reports": { needs: "team.manage", log: "Deleted a kept report" },
  // Asking for an audit needs crawl.request, deciding needs crawl.run or tracking.manage: checked in the route
  "POST /api/requests": { needs: "tracking.suggest", log: "Sent a request" },
  "PATCH /api/requests": { needs: "tracking.suggest", log: "Handled a request" },
  "GET /api/settings": { needs: "settings.manage" },
  "POST /api/settings": { needs: "settings.manage", log: "Changed settings" },
  "GET /api/settings/keys": { needs: "settings.manage" },
  "GET /api/settings/slack": { needs: "settings.manage" },
  "POST /api/settings/slack": { needs: "settings.manage", log: "Changed the Slack connection" },
  "POST /api/setup/wizard": { needs: "clients.manage", log: "Set up a client" },
  "POST /api/tasks": { needs: "collab", log: "Added a task" },
  "PATCH /api/tasks": { needs: "collab", log: "Changed a task" },
  "DELETE /api/tasks": { needs: "collab", log: "Deleted a task" },
  "GET /api/team/members": { needs: "team.manage" },
  "POST /api/team/members": { needs: "team.manage", log: "Added a person" },
  "PATCH /api/team/members": { needs: "team.manage", log: "Changed a person's access" },
  "DELETE /api/team/members": { needs: "team.manage", log: "Removed a person" },
  "POST /api/team/preview": { needs: "team.manage", realRole: true },
};

/** Routes that answer without route(): health says nothing about the workspace; mcp checks access itself. */
export const SELF_GUARDED = ["/api/health", "/api/mcp"];

export function ruleFor(method: string, pathname: string): Rule | undefined {
  const verb = method === "HEAD" ? "GET" : method;
  const key = `${verb} ${pathname.replace(/\/+$/, "")}`;
  return Object.hasOwn(API_RULES, key) ? API_RULES[key] : undefined;
}

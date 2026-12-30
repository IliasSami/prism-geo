import type { Permission, Role } from "@prismgeo/core";

/**
 * The words of the built-in guide, used by the Guide page, the "?" on every page and the welcome
 * card, so they never disagree. No database access: the browser uses it too.
 */
export interface PageGuide {
  href: string;
  title: string;
  /** Same permission as the page itself (test/guide.test.ts compares them). */
  needs: Permission;
  /** Only useful with a team login. */
  teamOnly?: boolean;
  /** What the page answers, in one sentence. */
  what: string;
  /** How to read or use it. `needs` leaves a line out for people who cannot do it. */
  how: Array<{ text: string; needs?: Permission }>;
}

export const PAGE_GUIDES: PageGuide[] = [
  {
    href: "/today",
    title: "Today",
    needs: "collab",
    what: "What needs you first, then what happened.",
    how: [
      { text: "Your tasks are at hand here; the number next to Tasks in the menu counts the open ones." },
      { text: "Changes to what is measured are listed, because numbers before and after one may not compare." },
      { text: "Decide on requests from the team here or on Requests.", needs: "tracking.manage" },
    ],
  },
  {
    href: "/tasks",
    title: "Tasks",
    needs: "collab",
    what: "Who does what, and by when.",
    how: [
      { text: "Add a general task here. For one about a question, answer or source, use the speech bubble next to it, so the task keeps its link." },
      { text: "Set it to In progress when you start and Done when you finish, so nobody does the same work twice." },
    ],
  },
  {
    href: "/requests",
    title: "Requests",
    needs: "tracking.suggest",
    teamOnly: true,
    what: "Suggestions from the team, and what was decided.",
    how: [
      { text: "Suggest a question buyers ask, or a competitor to compare with. An admin approves it before it is tracked." },
      { text: "Ask for an audit with the button at the top. It waits its turn, so the daily audit is never disturbed.", needs: "crawl.request" },
    ],
  },
  {
    href: "/reports",
    title: "Reports",
    needs: "view.summary",
    what: "Numbers kept exactly as they were on a day.",
    how: [
      { text: "The other pages move with every audit. Open a kept report to talk about the same numbers in a meeting." },
      { text: "Keep one before a meeting or at the end of a month.", needs: "data.export" },
    ],
  },
  {
    href: "/",
    title: "Overview",
    needs: "view.summary",
    what: "Where the brand stands in AI answers now.",
    how: [
      { text: "Start with Named in answers: the share of answers that mention the brand, from questions that do not name it." },
      { text: "Look at the likely range, not only the number: two shares whose ranges overlap may be the same." },
      { text: "Biggest gaps shows where to work next.", needs: "view.insights" },
    ],
  },
  {
    href: "/visibility",
    title: "Competitors",
    needs: "view.summary",
    what: "The brand next to each competitor, per engine and per question.",
    how: [
      { text: "Compare within one engine first: engines answer differently, and not all have answered the same questions." },
      { text: "Questions that name the brand are shown apart, because naming it there is expected." },
    ],
  },
  {
    href: "/opportunities",
    title: "Gaps",
    needs: "view.insights",
    what: "Questions where competitors are named and the brand is not, or less often.",
    how: [
      { text: "Work from the top: high priority first." },
      { text: "Each gap names the sources the answers used. Being covered there, or answering the question better on your own site, is the usual way to close it." },
    ],
  },
  {
    href: "/citations",
    title: "Sources",
    needs: "view.insights",
    what: "The pages the engines cite in their answers.",
    how: [
      { text: "Third-party sites cited often are the ones worth being covered on." },
      { text: "Passages are parts of a page that an answer reused. They show what kind of text gets quoted." },
    ],
  },
  {
    href: "/responses",
    title: "Answers",
    needs: "view.answers",
    what: "Every answer as the engine gave it, with its sources.",
    how: [
      { text: "Read the answers behind a number before you act on it. Search finds words inside the answers." },
      { text: "An engine that did not answer is listed with the reason and never counted as an answer." },
    ],
  },
  {
    href: "/prompts",
    title: "Questions",
    needs: "view.insights",
    what: "The questions every number is measured on.",
    how: [
      { text: "They should sound like a buyer talking to an assistant, mostly without the brand's name." },
      { text: "Pause a question instead of deleting it: its past answers stay.", needs: "tracking.manage" },
      { text: "The wording is locked once a question has answers, so its history stays comparable.", needs: "tracking.manage" },
    ],
  },
  {
    href: "/engines",
    title: "Engines",
    needs: "view.engines",
    what: "Whether each AI engine is answering, and how it is reached.",
    how: [
      { text: "Working means the last audit got answers. Anything else says why and what to do." },
      { text: "Free use is limited per hour and per day on purpose, so covering every question takes days." },
      { text: "Connect your own free account under Signed-in sessions when an engine limits anonymous use.", needs: "settings.manage" },
    ],
  },
  {
    href: "/settings",
    title: "Settings",
    needs: "settings.manage",
    what: "The client, the engines, the schedule and your data.",
    how: [
      { text: "Engines & access holds the search location, accounts and keys. Schedule & network holds the daily audit and the most it may spend." },
      { text: "Slack tells you about problems, and your team the day's result, in the channels you choose." },
      { text: "Claude connector shows how you and the team use PrismGEO from Claude, and what each role gets there." },
      { text: "Changes to the client, engines and schedule apply to the next audit, after you save. Slack saves at once." },
    ],
  },
  {
    href: "/team",
    title: "People",
    needs: "team.manage",
    what: "Who can open PrismGEO, and what they can do.",
    how: [
      { text: "Give each person the smallest role that fits. Preview shows PrismGEO as that role." },
      { text: "Changes count from the person's next click, also in Claude. Only company addresses can sign in." },
    ],
  },
];

/** The guide of the page at this address, or undefined (setup, errors and the guide itself explain themselves). */
export function guideFor(pathname: string): PageGuide | undefined {
  return PAGE_GUIDES.find((p) => (p.href === "/" ? pathname === "/" : pathname === p.href || pathname.startsWith(`${p.href}/`)));
}

export const TERMS: Array<{ term: string; meaning: string }> = [
  { term: "Engine", meaning: "An AI assistant or AI search result that is asked: ChatGPT, Gemini, Perplexity, Google AI Overviews, Google AI Mode, Copilot." },
  { term: "Audit", meaning: "One round of asking the engines the tracked questions and storing what they answer." },
  { term: "Named", meaning: "The answer mentions the company by name." },
  { term: "Cited", meaning: "The answer links to the company's website as a source. Only answers that show sources count." },
  { term: "Likely range", meaning: "Where the true share probably lies, given how many answers there are. More answers make it narrower." },
  { term: "Branded question", meaning: "A question that names the brand itself. Counted apart, so it does not inflate the result." },
  { term: "Question you lead", meaning: "A question where the brand is named at least as often as any competitor." },
  { term: "Gap", meaning: "A question where a competitor is named and the brand is not, or less often." },
];

/** The first things to do, per role. Every link must open for that role (test/guide.test.ts). */
export const FIRST_STEPS: Record<Role, Array<{ text: string; href: string }>> = {
  admin: [
    { text: "See what waits for you", href: "/today" },
    { text: "Check that the engines are answering", href: "/engines" },
    { text: "Read where the brand stands", href: "/" },
  ],
  founder: [
    { text: "Read where the brand stands", href: "/" },
    { text: "Compare with each competitor", href: "/visibility" },
    { text: "Follow what the team is working on", href: "/today" },
  ],
  decision_maker: [
    { text: "Read where the brand stands", href: "/" },
    { text: "See the biggest gaps", href: "/opportunities" },
    { text: "Follow what the team is working on", href: "/today" },
  ],
  seo_lead: [
    { text: "Pick the gaps to work on", href: "/opportunities" },
    { text: "Find the sites worth being covered on", href: "/citations" },
    { text: "Give out the work", href: "/tasks" },
  ],
  analyst: [
    { text: "Check which engines are answering", href: "/engines" },
    { text: "Read the answers behind the numbers", href: "/responses" },
    { text: "Compare with each competitor", href: "/visibility" },
  ],
  content: [
    { text: "See what is assigned to you", href: "/tasks" },
    { text: "Pick a gap to write for", href: "/opportunities" },
    { text: "See which pages get cited", href: "/citations" },
  ],
  viewer: [
    { text: "Read where the brand stands", href: "/" },
    { text: "Compare with each competitor", href: "/visibility" },
    { text: "Open the kept reports", href: "/reports" },
  ],
  client_guest: [
    { text: "Read where the brand stands", href: "/" },
    { text: "Compare with each competitor", href: "/visibility" },
    { text: "Open the kept reports", href: "/reports" },
  ],
};

/** Cookies that remember, in this browser, which cards were put away. */
export const HIDE_WELCOME = "prism_hide_welcome";
export const HIDE_SETUP = "prism_hide_setup";

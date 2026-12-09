import { expect, test } from "vitest";
import { githubIssueUrl } from "@/domain/accessibility/issue-url";

const REPO = "https://github.com/pineops/signal90";

const decoded = (url: string) => {
  const u = new URL(url);
  return { base: `${u.origin}${u.pathname}`, title: u.searchParams.get("title") ?? "", body: u.searchParams.get("body") ?? "", labels: u.searchParams.get("labels") };
};

test("the issue link names the page and carries the description, with personal details removed", () => {
  const url = githubIssueUrl(
    {
      page: "/jobs/42",
      description: "Jane Roe here (jane@example.com, 555-0100). The Sign up button is not read out. Call (555) 010-0199 or mail office@agency.test.",
      createdAt: new Date("2026-12-07T15:00:00Z"),
    },
    ["Jane Roe", "jane@example.com", "555-0100", "office@agency.test"],
    REPO,
  );
  const { base, title, body, labels } = decoded(url);
  expect(url.startsWith("https://github.com/pineops/signal90/issues/new?")).toBe(true);
  expect(base).toBe(`${REPO}/issues/new`);
  expect(title).toBe("Accessibility: /jobs/42");
  expect(labels).toBe("accessibility");
  expect(body).toContain("The Sign up button is not read out.");
  expect(body).toContain("/jobs/42");
  expect(body).toContain("[removed]");
  for (const secret of ["Jane Roe", "jane@example.com", "555-0100", "(555) 010-0199", "office@agency.test", "agency.test"]) expect(body).not.toContain(secret);
});

test("a blank redaction entry removes nothing extra", () => {
  const { body } = decoded(githubIssueUrl({ page: "/home", description: "Focus is lost after saving.", createdAt: new Date() }, ["", "  "], REPO));
  expect(body).toContain("Focus is lost after saving.");
  expect(body).not.toContain("[removed]");
});

test("a first name on its own and phone numbers written without separators are removed too", () => {
  const { body } = decoded(
    githubIssueUrl(
      { page: "/home", description: "Hi, this is Jane. Call me at 5550100199 or +15550100199. Roe is my last name.", createdAt: new Date() },
      ["Jane Roe", "jane@example.com", "555-010-0199"],
      REPO,
    ),
  );
  for (const secret of ["Jane", "Roe", "5550100199", "+15550100199"]) expect(body).not.toContain(secret);
  expect(body).toContain("Hi, this is [removed].");
});

test("a date or a detail number in the description is kept", () => {
  const { body } = decoded(githubIssueUrl({ page: "/home", description: "On 2026-12-07 detail 1042 would not open.", createdAt: new Date() }, [], REPO));
  expect(body).toContain("On 2026-12-07 detail 1042 would not open.");
});

test("a phone number right after a date, or on the next line, is removed and the date kept", () => {
  const { body } = decoded(githubIssueUrl({ page: "/home", description: "2026-12-07\n2125550199 and 12/07/2026 212 555 0188", createdAt: new Date() }, ["212-555-0199"], REPO));
  for (const secret of ["2125550199", "212 555 0188"]) expect(body).not.toContain(secret);
  expect(body).toContain("2026-12-07");
  expect(body).toContain("12/07/2026");
});

test("a listed phone number is removed however it is written", () => {
  const { body } = decoded(githubIssueUrl({ page: "/home", description: "Ring 0044 20 7946 0958 or 020 7946 0958.", createdAt: new Date() }, ["+44 20 7946 0958"], REPO));
  expect(body).not.toMatch(/7946/);
});

test("short and non-Latin name words are removed, but not from inside other words", () => {
  const { body } = decoded(githubIssueUrl({ page: "/home", description: "李明 cannot use the button. Ask Lisa or Al.", createdAt: new Date() }, ["李明 王", "Al Li"], REPO));
  expect(body).not.toContain("李明");
  expect(body).toContain("Lisa");
  expect(body).toContain("Ask Lisa or [removed].");
});

test("a phone number with a date-shaped end is still removed", () => {
  const { body } = decoded(githubIssueUrl({ page: "/home", description: "Call +49-2026-12-07. Seen on 2026-12-07.", createdAt: new Date() }, [], REPO));
  expect(body).toContain("Call [removed].");
  expect(body).toContain("Seen on 2026-12-07.");
});

test("a date after a phone number does not hide the phone", () => {
  const { body } = decoded(githubIssueUrl({ page: "/home", description: "Call 2125550199 2026-12-07.", createdAt: new Date() }, [], REPO));
  expect(body).toContain("Call [removed] 2026-12-07.");
});

test("text that looks like an internal marker is passed through as written", () => {
  const description = "Icon \uE0000\uE000 is missing on 2026-12-07.";
  const { body } = decoded(githubIssueUrl({ page: "/home", description, createdAt: new Date() }, [], REPO));
  expect(body).toContain(description);
});

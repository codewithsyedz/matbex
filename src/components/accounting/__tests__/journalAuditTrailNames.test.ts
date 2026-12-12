import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// COD-21: the Journal Approval Audit Trail names people through GET /api/v1/approvals/people and
// never shows a raw user ID.
const source = readFileSync(resolve(__dirname, "../JournalEntryAuditTrail.tsx"), "utf8");

describe("Journal Approval Audit Trail names", () => {
  it("asks the server for names instead of reading profiles in the browser", () => {
    expect(source).toContain("getApprovalPeople(");
    expect(source).not.toMatch(/from\("profiles"\)/);
  });
  it("falls back to a label, not part of the user ID", () => {
    expect(source).not.toMatch(/slice\(0,\s*8\)/);
    expect(source).toContain('"Unknown user"');
  });
});

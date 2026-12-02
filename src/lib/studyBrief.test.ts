import { describe, expect, it } from "vitest";
import { buildUpcomingStudyBrief } from "./studyBrief";
import type { Assignment, TeacherMessage } from "../types";

const assignment = (overrides: Partial<Assignment>): Assignment => ({
  id: "assignment",
  subject: "Mathematics",
  title: "Complete Exercise 2A",
  description: "",
  dueDate: "2026-12-02",
  materials: [],
  instructions: "",
  status: "pending",
  origin: "synced",
  ...overrides,
});

const now = new Date(2026, 11, 1, 12);

describe("buildUpcomingStudyBrief", () => {
  it("always returns three lines and prioritizes an SEA over nearer regular homework", () => {
    const brief = buildUpcomingStudyBrief(
      [
        assignment({ id: "regular", subject: "Science", title: "Read chapter 4", dueDate: "2026-12-02" }),
        assignment({ id: "sea", subject: "Geography", title: "SEA: Harvest festivals", dueDate: "2026-12-05" }),
        assignment({ id: "later", subject: "English", title: "Write a paragraph", dueDate: "2026-12-08" }),
      ],
      [],
      now,
    );

    expect(brief).toHaveLength(3);
    expect(brief[0].text).toContain("SEA priority");
    expect(brief[0].text).toContain("Harvest festivals");
    expect(brief[1].text).toContain("Read chapter 4");
    expect(brief[2].text).toContain("Write a paragraph");
  });

  it("prioritizes dated exam messages and ignores student replies", () => {
    const examMessage: TeacherMessage = {
      id: "exam",
      teacher: "Anu S Nair",
      sender: "Anu S Nair",
      subject: "Science",
      content: "Upcoming exam will be held on 6 December 2026. Revise chapters 3 and 4.",
      postedAt: "2026-12-01T08:00:00.000Z",
      category: "Exam",
      origin: "synced",
    };
    const studentReply: TeacherMessage = {
      id: "reply",
      teacher: "Anu S Nair",
      sender: "Student",
      subject: "Science",
      content: "Upcoming SEA on 3 December 2026",
      category: "Exam",
      origin: "synced",
    };

    const brief = buildUpcomingStudyBrief(
      [assignment({ subject: "Mathematics", title: "Exercise 2A", dueDate: "2026-12-02" })],
      [examMessage, studentReply],
      now,
    );

    expect(brief[0].text).toContain("exam");
    expect(brief[0].text).toContain("Science");
    expect(brief[0].text).not.toContain("Student");
    expect(brief[1].text).toContain("Exercise 2A");
  });

  it.each([
    ["SA1", "SA1 Mathematics"],
    ["SA2", "SA2 Science"],
    ["Review", "Review 2: Geography"],
  ])("prioritizes %s as an upcoming assessment", (label, title) => {
    const brief = buildUpcomingStudyBrief(
      [assignment({ title, dueDate: "2026-12-10" })],
      [],
      now,
    );

    expect(brief[0].text).toContain(`${label} priority`);
  });

  it("shows a clear three-line empty state when no work is available", () => {
    const brief = buildUpcomingStudyBrief([], [], now);

    expect(brief).toHaveLength(3);
    expect(brief[0].text).toContain("No upcoming assessments");
    expect(brief[1].text).toContain("No other upcoming assignment");
    expect(brief[2].text).toContain("Update from School Canvas");
  });

  it("does not suggest a School Canvas update in the device-only app", () => {
    const brief = buildUpcomingStudyBrief([], [], now, false);

    expect(brief[2].text).toContain("Add homework or load a saved copy");
    expect(brief[2].text).not.toContain("Update from School Canvas");
  });
});

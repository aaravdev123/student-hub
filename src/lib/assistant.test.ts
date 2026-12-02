import { describe, expect, it } from "vitest";
import {
  answerFromRetrievedStudentHubRecords,
  answerFromStudentHubRecords,
  buildAssistantSearchRecords,
  summarizeAnnouncement,
  summarizeAssignment,
  summarizeTeacherMessage,
} from "./assistant";
import { classifyMessage } from "./classify";
import type { Announcement, Assignment, TeacherMessage } from "../types";

const assignment = (overrides: Partial<Assignment>): Assignment => ({
  id: "assignment",
  subject: "Mathematics",
  title: "Complete Exercise 2A",
  description: "Use the math notebook.",
  dueDate: "2026-11-26",
  materials: [],
  instructions: "",
  status: "pending",
  origin: "synced",
  ...overrides,
});

describe("semantic record retrieval", () => {
  const now = new Date(2026, 10, 25, 12);

  it("keeps homework dates and labels overdue records in its searchable evidence", () => {
    const records = buildAssistantSearchRecords([
      assignment({ id: "overdue", title: "Exercise 1A", dueDate: "2026-06-02" }),
      assignment({ id: "upcoming", title: "Exercise 2A", dueDate: "2026-11-26" }),
    ], [], [], now);

    expect(records.find((record) => record.id === "overdue")?.summary).toContain("Overdue");
    expect(records.find((record) => record.id === "overdue")?.searchableText).toContain("2026-06-02");
    expect(records.find((record) => record.id === "upcoming")?.summary).toContain("Pending");
  });

  it("excludes student replies from teacher-message evidence", () => {
    const teacherMessage: TeacherMessage = {
      id: "teacher",
      teacher: "Anu S Nair",
      sender: "Anu S Nair",
      subject: "Mathematics",
      content: "Bring your geometry notebook.",
      category: "General",
      origin: "synced",
    };
    const studentReply: TeacherMessage = {
      id: "student",
      teacher: "Anu S Nair",
      sender: "Student",
      subject: "Mathematics",
      content: "Student-only reply text.",
      category: "General",
      origin: "synced",
    };
    const records = buildAssistantSearchRecords(
      [],
      [teacherMessage, studentReply],
      [],
      now,
    );

    expect(records).toHaveLength(1);
    expect(records[0].searchableText).toContain("Bring your geometry notebook.");
    expect(records[0].searchableText).not.toContain("Student-only reply text.");
  });

  it("filters results to the asked-about category and rejects weak matches", () => {
    const homework = buildAssistantSearchRecords(
      [assignment({ id: "homework", title: "Exercise 2A" })],
      [],
      [],
      now,
    )[0];
    const message: TeacherMessage = {
      id: "teacher-message",
      teacher: "Pooja Sahni",
      subject: "Computer Science",
      content: "Reference material about functions was uploaded to E-Content.",
      category: "Study material",
      origin: "synced",
    };
    const teacherRecord = buildAssistantSearchRecords([], [message], [], now)[0];

    const answer = answerFromRetrievedStudentHubRecords("Tell me about this teacher message", [
      { record: homework, score: 0.9 },
      { record: teacherRecord, score: 0.8 },
    ]);
    const noMatch = answerFromRetrievedStudentHubRecords("Tell me about this teacher message", [
      { record: teacherRecord, score: 0.1 },
    ]);

    expect(answer).toContain("functions reference material uploaded to E-Content");
    expect(answer).not.toContain("Exercise 2A");
    expect(noMatch).toContain("couldn't find a close match");
  });
});

describe("answerFromStudentHubRecords", () => {
  const now = new Date(2026, 10, 25, 12);

  it("answers tomorrow questions from matching pending records", () => {
    const answer = answerFromStudentHubRecords(
      "What do I have tomorrow?",
      [
        assignment({ id: "tomorrow", title: "Complete Exercise 2A", dueDate: "2026-11-26" }),
        assignment({ id: "today", title: "Classwork", dueDate: "2026-11-25" }),
        assignment({ id: "done", title: "Already completed", dueDate: "2026-11-26", status: "completed" }),
      ],
      [],
      [],
      now,
    );

    expect(answer).toContain("Complete Exercise 2A");
    expect(answer).toContain("2026-11-26");
    expect(answer).not.toContain("Classwork");
    expect(answer).not.toContain("Already completed");
  });

  it("reports missing records instead of generating a generic answer", () => {
    const answer = answerFromStudentHubRecords(
      "What homework do I have tomorrow?",
      [],
      [],
      [],
      now,
    );

    expect(answer).toContain("No pending homework");
    expect(answer).toContain("2026-11-26");
  });

  it("keeps overdue homework out of upcoming answers and labels it in broad lists", () => {
    const records = [
      assignment({ id: "old", title: "Exercise 1A", dueDate: "2026-06-02" }),
      assignment({ id: "next", title: "Exercise 2A", dueDate: "2026-12-03" }),
    ];

    const upcoming = answerFromStudentHubRecords("What homework is coming up?", records, [], [], now);
    const allHomework = answerFromStudentHubRecords("Show all Mathematics homework", records, [], [], now);

    expect(upcoming).toContain("Exercise 2A");
    expect(upcoming).not.toContain("Exercise 1A");
    expect(allHomework).toContain("Overdue");
    expect(allHomework).toContain("Exercise 1A");
  });

  it("defers topic-specific homework questions to semantic retrieval", () => {
    const answer = answerFromStudentHubRecords(
      "Which assignment is about fractions?",
      [assignment({ title: "Exercise 1A" })],
      [],
      [],
      now,
    );

    expect(answer).toBeNull();
  });

  it("summarizes only the requested teacher's messages, never homework records", () => {
    const homework = assignment({ id: "homework", title: "Exercise 1A" });
    const teacherMessage: TeacherMessage = {
      id: "teacher-message",
      teacher: "Pooja Sahni",
      sender: "Pooja Sahni",
      subject: "Mathematics",
      content: "Please review the fractions notes.",
      category: "General",
      origin: "synced",
    };
    const studentReply: TeacherMessage = {
      id: "student-reply",
      teacher: "Pooja Sahni",
      sender: "Student",
      subject: "Mathematics",
      content: "Student reply should not be included.",
      category: "General",
      origin: "synced",
    };

    const answer = answerFromStudentHubRecords(
      "Summarise all Pooja Mam msgs",
      [homework],
      [teacherMessage, studentReply],
      [],
      now,
    );

    expect(answer).toContain("Please review the fractions notes.");
    expect(answer).not.toContain("Exercise 1A");
    expect(answer).not.toContain("Student reply should not be included.");
    expect(answer).not.toContain("Message ID");
  });

  it.each([
    ["Math", "Mathematics"],
    ["Bio", "Biology"],
    ["Phy", "Physics"],
    ["CS", "Computer Science"],
    ["SST", "Social Studies"],
  ])("filters homework by the %s subject alias", (alias, subject) => {
    const answer = answerFromStudentHubRecords(
      `Show ${alias} homework`,
      [
        assignment({ id: "matching", subject, title: `${subject} worksheet` }),
        assignment({ id: "other", subject: "English", title: "English reading" }),
      ],
      [],
      [],
      now,
    );

    expect(answer).toContain(`${subject} worksheet`);
    expect(answer).not.toContain("English reading");
  });

  it("expands hw to homework and ws to worksheet", () => {
    const records = [
      assignment({ id: "worksheet", title: "Fractions worksheet" }),
      assignment({ id: "exercise", title: "Exercise 2A" }),
    ];

    const homeworkAnswer = answerFromStudentHubRecords("What hw do I have tomorrow?", records, [], [], now);
    const worksheetAnswer = answerFromStudentHubRecords("Show my ws", records, [], [], now);

    expect(homeworkAnswer).toContain("Fractions worksheet");
    expect(homeworkAnswer).toContain("Exercise 2A");
    expect(worksheetAnswer).toContain("Fractions worksheet");
    expect(worksheetAnswer).not.toContain("Exercise 2A");
  });

  it.each([
    ["SEA", "Upcoming SEA Mathematics will be on 07/12/2026."],
    ["SA1", "SA1 Mathematics assessment will be on 08/12/2026."],
    ["SA2", "SA2 Science assessment will be on 09/12/2026."],
    ["Review", "Review 2 for Science is scheduled on 10/12/2026."],
  ])("recognizes %s as an assessment in teacher messages", (label, content) => {
    const message: TeacherMessage = {
      id: `assessment-${label}`,
      teacher: "Anu S Nair",
      sender: "Anu S Nair",
      subject: "Science",
      content,
      category: classifyMessage(content),
      origin: "synced",
    };

    const answer = answerFromStudentHubRecords(
      `When is the ${label}?`,
      [],
      [message],
      [],
      now,
    );

    expect(message.category).toBe("Exam");
    expect(answer).toContain("Assessment information");
    expect(answer).toContain(label);
  });

  it("finds upcoming SEA homework even when no teacher message mentions it", () => {
    const seaAssignment = assignment({
      id: "sea-assignment",
      title: "SEA: Harvest festivals",
      dueDate: "2026-12-05",
    });

    const answer = answerFromStudentHubRecords(
      "What assessments are coming up?",
      [seaAssignment],
      [],
      [],
      now,
    );

    expect(answer).toContain("SEA: Harvest festivals");
    expect(answer).toContain("2026-12-05");
  });
});

describe("summarizeTeacherMessage", () => {
  it("condenses study-material messages to the resource, topic, and location", () => {
    const message: TeacherMessage = {
      id: "material",
      teacher: "Pooja Sahni",
      subject: "Computer Science",
      content: "Dear Parents, Reference material for computer subject on the topic functions is uploaded on e-cont. With regards, Pooja Sahni",
      category: "Study material",
      origin: "synced",
    };

    const summary = summarizeTeacherMessage(message);

    expect(summary).toBe("functions reference material uploaded to E-Content.");
    expect(summary).not.toContain("Dear Parents");
    expect(summary).not.toMatch(/regards|Pooja Sahni/i);
  });

  it("keeps actionable schedule details while removing greetings and sign-offs", () => {
    const message: TeacherMessage = {
      id: "schedule",
      teacher: "Anu S Nair",
      subject: "General",
      content: "Dear students,\nOnline classes will commence at 8:30 a.m. and conclude by 1:20 p.m.\nStudents must attend in proper school uniform.\nThank you.\nRegards,\nAnu S Nair",
      category: "Schedule change",
      origin: "synced",
    };

    const summary = summarizeTeacherMessage(message);

    expect(summary).toContain("8:30 a.m.");
    expect(summary).toContain("1:20 p.m.");
    expect(summary).toContain("proper school uniform");
    expect(summary).not.toMatch(/dear students|regards|Anu S Nair/i);
    expect(summary).not.toContain("Dear students");
  });
});

describe("summarizeAssignment and summarizeAnnouncement", () => {
  it("keeps assignment deadline and useful instructions without repeating the task title", () => {
    const summary = summarizeAssignment(assignment({
      title: "Complete Exercise 2A",
      description: "Complete Exercise 2A. Do it in the math notebook.",
      instructions: "Do it in the math notebook.",
      materials: ["Math notebook"],
    }));

    expect(summary).toContain("Complete Exercise 2A");
    expect(summary).toContain("due 2026-11-26");
    expect(summary).toContain("math notebook");
    expect(summary.length).toBeLessThan(180);
  });

  it("summarizes announcements by their actionable details", () => {
    const announcement: Announcement = {
      id: "online-class",
      title: "Online class instructions",
      content: "Dear students,\nOnline classes will commence at 8:30 a.m. and conclude by 1:20 p.m.\nStudents must attend in proper school uniform.\nThank you.\nRegards,\nAnu S Nair",
      origin: "synced",
    };

    const summary = summarizeAnnouncement(announcement);

    expect(summary).toContain("8:30 a.m.");
    expect(summary).toContain("proper school uniform");
    expect(summary).not.toMatch(/dear students|regards|Anu S Nair/i);
    expect(summary).not.toContain("Dear students");
  });
});

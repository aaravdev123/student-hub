import type { Assignment, TeacherMessage } from "../types";
import { extractDatesFromText } from "./calendarEvents";
import { summarizeAssignment, summarizeTeacherMessage } from "./assistant";

export interface StudyBriefLine {
  label: string;
  text: string;
}

function localIsoDate(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function dateLabel(date: string): string {
  const parsed = new Date(`${date}T12:00:00`);
  return parsed.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(parsed.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
  });
}

type AssessmentKind = "Exam" | "SEA" | "SA1" | "SA2" | "Review";

function assessmentKind(text: string): AssessmentKind | undefined {
  if (/\bsea(?:s)?\b|\bsubject enrichment activit(?:y|ies)\b/i.test(text)) return "SEA";
  const sa = text.match(/\bsa\s*[- ]?\s*([12])\b/i);
  if (sa?.[1] === "1") return "SA1";
  if (sa?.[1] === "2") return "SA2";
  if (/\breviews?\b/i.test(text)) return "Review";
  if (/\b(exam|examination|test|quiz|assessment|midterm|half yearly|unit test|periodic test)\b/i.test(text)) return "Exam";
  return undefined;
}

function assessmentLabel(kind: AssessmentKind): string {
  return kind;
}

function assignmentBrief(item: Assignment): string {
  return summarizeAssignment(item).replace(`(due ${item.dueDate})`, `· ${dateLabel(item.dueDate)}`);
}

function isTeacherMessage(message: TeacherMessage): boolean {
  return Boolean(
    message.teacher &&
    (!message.sender || message.sender.toLocaleLowerCase() === message.teacher.toLocaleLowerCase()),
  );
}

export function buildUpcomingStudyBrief(
  assignments: Assignment[],
  messages: TeacherMessage[],
  now = new Date(),
  hasCanvasSync = true,
): StudyBriefLine[] {
  const today = localIsoDate(now);
  const upcoming = assignments
    .filter((item) => item.status !== "completed" && item.dueDate >= today)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const assessmentAssignments = upcoming
    .map((item) => ({
      item,
      kind: assessmentKind(`${item.title} ${item.description} ${item.instructions}`),
    }))
    .filter((item): item is { item: Assignment; kind: AssessmentKind } => Boolean(item.kind));

  const assessmentMessages = messages
    .filter(isTeacherMessage)
    .flatMap((message) => {
      const kind = assessmentKind(`${message.subject ?? ""} ${message.content}`);
      if (!kind) return [];
      const futureDates = extractDatesFromText(message.content, message.postedAt?.slice(0, 10))
        .filter((date) => date >= today)
        .sort();
      const futureLanguage = /\b(upcoming|next|will be|will have|scheduled|coming up)\b/i.test(message.content);
      if (!futureDates.length && !futureLanguage) return [];
      return [{
        kind,
        date: futureDates[0],
        subject: message.subject,
        summary: summarizeTeacherMessage(message),
      }];
    })
    .sort((a, b) => (a.date ?? "9999-12-31").localeCompare(b.date ?? "9999-12-31"));

  const nearestAssignmentAssessment = assessmentAssignments[0];
  const nearestMessageAssessment = assessmentMessages[0];
  const assignmentAssessmentDate = nearestAssignmentAssessment?.item.dueDate;
  const messageAssessmentDate = nearestMessageAssessment?.date;
  const messageComesFirst = Boolean(
    nearestMessageAssessment &&
    (!assignmentAssessmentDate || (messageAssessmentDate ?? "9999-12-31") < assignmentAssessmentDate),
  );
  const priorityText = messageComesFirst && nearestMessageAssessment
    ? `${assessmentLabel(nearestMessageAssessment.kind)} priority${nearestMessageAssessment.subject ? ` (${nearestMessageAssessment.subject})` : ""}: ${nearestMessageAssessment.summary}${nearestMessageAssessment.date ? ` · ${dateLabel(nearestMessageAssessment.date)}` : " · date not specified"}`
    : nearestAssignmentAssessment
      ? `${assessmentLabel(nearestAssignmentAssessment.kind)} priority: ${assignmentBrief(nearestAssignmentAssessment.item)}`
      : nearestMessageAssessment
        ? `${assessmentLabel(nearestMessageAssessment.kind)} priority: ${nearestMessageAssessment.summary}${nearestMessageAssessment.date ? ` · ${dateLabel(nearestMessageAssessment.date)}` : " · date not specified"}`
        : "No upcoming assessments were found in Student Hub yet.";

  const priorityAssignmentId = messageComesFirst ? undefined : nearestAssignmentAssessment?.item.id;
  const otherAssignments = upcoming.filter((item) => item.id !== priorityAssignmentId);
  const nextAssignment = otherAssignments[0];
  const followingAssignment = otherAssignments[1];

  return [
    { label: "Priority", text: priorityText },
    {
      label: "Next",
      text: nextAssignment
        ? assignmentBrief(nextAssignment)
        : "No other upcoming assignment was found.",
    },
    {
      label: "After that",
      text: followingAssignment
        ? assignmentBrief(followingAssignment)
        : hasCanvasSync
          ? "Update from School Canvas to check for new work."
          : "Add homework or load a saved copy to see more upcoming work.",
    },
  ];
}

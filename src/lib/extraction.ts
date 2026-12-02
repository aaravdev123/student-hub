import type {
  Announcement,
  Assignment,
  CalendarEvent,
  PageCapture,
  TeacherMessage,
} from "../types";
import { classifyMessage, hasAssignmentAndDeadline } from "./classify";

const SUBJECTS = [
  "Computer Science",
  "Social Science",
  "Mathematics",
  "Geography",
  "Kannada",
  "Science",
  "English",
  "Hindi",
  "French",
  "Physics",
  "Chemistry",
  "Biology",
  "History",
  "Sanskrit",
  "Social Emotional Learning",
  "Career Counselling",
  "Career Counseling",
  "Physical Education",
  "Student Support",
  "Career Guidance",
  "Life Skills",
  "Counselling",
  "Counseling",
  "Theatre",
  "Theater",
  "Faculty",
  "Wellbeing",
  "Wellness",
  "Library",
  "Sports",
  "Drama",
  "Music",
  "Dance",
  "Art",
];

const DATE_PATTERN = /\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b/;

function stableId(prefix: string, value: string): string {
  let hash = 0;
  for (const char of value.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return `${prefix}-${Math.abs(hash)}`;
}

function toIsoDate(match: RegExpMatchArray): string {
  const day = match[1].padStart(2, "0");
  const month = match[2].padStart(2, "0");
  const shortYear = Number(match[3]);
  const year = String(shortYear < 100 ? 2000 + shortYear : shortYear);
  return `${year}-${month}-${day}`;
}

function toIsoTime(value?: string): string {
  if (!value) return "00:00:00";
  const match = value.match(/(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)/i);
  if (!match) return "00:00:00";
  let hour = Number(match[1]) % 12;
  if (match[4].toUpperCase() === "PM") hour += 12;
  return `${String(hour).padStart(2, "0")}:${match[2]}:${match[3]}`;
}

function messageDateTime(value?: string): string | undefined {
  if (!value) return undefined;
  const match = value.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM)/i);
  if (!match) return undefined;
  const month = match[1].padStart(2, "0");
  const day = match[2].padStart(2, "0");
  let hour = Number(match[4]) % 12;
  if (match[7].toUpperCase() === "PM") hour += 12;
  return `${match[3]}-${month}-${day}T${String(hour).padStart(2, "0")}:${match[5]}:${match[6]}`;
}

function noticeDateTime(value?: string): string | undefined {
  if (!value) return undefined;
  const match = value.match(
    /(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:\s+(\d{1,2}):(\d{2}):(\d{2})\s*(AM|PM))?/i,
  );
  if (!match) return undefined;
  const year = Number(match[3]) < 100 ? 2000 + Number(match[3]) : Number(match[3]);
  if (!match[4]) return `${year}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  let hour = Number(match[4]) % 12;
  if (match[7].toUpperCase() === "PM") hour += 12;
  return `${year}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}T${String(hour).padStart(2, "0")}:${match[5]}:${match[6]}`;
}

export function sanitizeAnnouncementContent(value: string): string {
  const lines = value.split("\n").map((line) => line.trim()).filter(Boolean);
  const safeLines: string[] = [];
  let inStudentDetails = false;
  const portalNavigation = /^(?:Notice Board|Fees|Transport|Report Card|E-Content|Messaging|More|Logout)$/i;
  for (const line of lines) {
    if (/^Student Details$/i.test(line)) {
      inStudentDetails = true;
      continue;
    }
    if (inStudentDetails && /^(?:Notice Details|Posted On\s*:)/i.test(line)) {
      inStudentDetails = false;
    }
    if (!inStudentDetails && !portalNavigation.test(line)) safeLines.push(line);
  }
  const noticeHeading = safeLines.findIndex((line) => /^Notice Details$/i.test(line));
  const noticeLines = noticeHeading >= 0 ? safeLines.slice(noticeHeading + 1) : safeLines;
  const postedIndex = noticeLines.findIndex((line) => /^Posted On\s*:/i.test(line));
  return noticeLines.slice(0, postedIndex >= 0 ? postedIndex : undefined).join("\n").trim();
}

function noticeContentOnly(value: string): string {
  return sanitizeAnnouncementContent(value);
}

function canonicalTeacherName(value: string): string {
  return canonicalPersonName(value);
}

function canonicalPersonName(value: string): string {
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (/^pooja\s+sahini$/i.test(cleaned)) return "Pooja Sahni";
  return cleaned;
}

function parseMessageIdentity(
  nameOrHeader?: string,
  explicitSubject?: string,
): { sender?: string; teacher?: string; subject?: string } {
  const header = nameOrHeader?.replace(/\s+/g, " ").trim() ?? "";
  const subject = explicitSubject?.trim() || [...SUBJECTS]
    .sort((a, b) => b.length - a.length)
    .find((candidate) =>
      new RegExp(`\\b${candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i").test(header),
    );
  const hasSubjectSuffix = subject && new RegExp(
    `\\b${subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`,
    "i",
  ).test(header);
  const personName = hasSubjectSuffix
    ? header.slice(0, header.length - subject.length).replace(/[\s:|,-]+$/, "")
    : header;
  const sender = personName ? canonicalPersonName(personName) : undefined;
  if (!subject) return { sender };
  return {
    sender,
    teacher: personName ? canonicalTeacherName(personName) : undefined,
    subject,
  };
}

function findMaterials(text: string): string[] {
  const patterns = [
    /\bhalf[- ]chart paper\b/i,
    /\b(?:math|exercise|science|class|rough) notebook\b/i,
    /\btextbook(?:\s+\d+)?\b/i,
    /\bchart paper\b/i,
  ];
  const found = [...new Set(patterns.flatMap((pattern) => text.match(pattern) ?? []).map((item) => item.trim()))];
  return found.some((item) => /half[- ]chart paper/i.test(item))
    ? found.filter((item) => !/^chart paper$/i.test(item))
    : found;
}

function findSubjectAndTitle(block: string): { subject: string; title: string } | null {
  const lines = block.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const subject = SUBJECTS.find((candidate) =>
    lines.some((line) => new RegExp(`\\b${candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(line)),
  );
  if (!subject) return null;
  const subjectLine = lines.find((line) => line.toLowerCase().includes(subject.toLowerCase())) ?? "";
  const inlineTitle = subjectLine
    .slice(subjectLine.toLowerCase().indexOf(subject.toLowerCase()) + subject.length)
    .replace(/^[\s:|.-]+/, "")
    .trim();
  const strongAssignmentLine = lines.find((line) =>
    /^(?:(?:complete|do)\s+)?(?:ebsb\s+)?(?:exercise|activity|project|assignment|comparative study|questions?\s*\d|chapter|worksheet)\b/i.test(line),
  );
  const assignmentLine = strongAssignmentLine ?? lines.find((line) =>
    /\b(exercise|activity|project|assignment|comparative study|questions?\s*\d|chapter|worksheet)\b/i.test(line),
  );
  const titleLine = assignmentLine ?? inlineTitle;
  if (!titleLine) return null;
  const title = assignmentTitleOnly(titleLine
    .replace(new RegExp(`^${subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[:|-]?\\s*`, "i"), "")
    .replace(/\s*\|\s*due\s*date.*$/i, ""));
  return title ? { subject, title } : null;
}

function assignmentTitleOnly(value: string): string {
  return value
    .replace(/\s*(?:topic|instructions)\s*:.*/i, "")
    .replace(/\s+\b(?:for (?:all )?(?:the )?above questions|do it in|write (?:the )?numbers given)\b.*$/i, "")
    .replace(/[\s|:.-]+$/, "")
    .trim();
}

function findTitle(subject: string, description: string): string {
  const lines = description.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const candidates = lines.map((line) =>
    line.replace(new RegExp(`^${subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[:|-]?\\s*`, "i"), "").trim(),
  );
  const assignmentLine = candidates.find((line) =>
    /^(?:(?:complete|do)\s+)?(?:ebsb\s+)?(?:exercise|activity|project|assignment|comparative study|questions?\s*\d|chapter|worksheet)\b/i.test(line),
  ) ?? candidates.find((line) =>
    /\b(exercise|activity|project|assignment|comparative study|worksheet)\b/i.test(line),
  );
  const title = assignmentTitleOnly(assignmentLine ?? candidates[0] ?? subject);
  return title.length > 120 ? `${title.slice(0, 117)}...` : title;
}

function extractStructuredAssignments(capture: PageCapture): Assignment[] {
  return (capture.homeworkItems ?? [])
    .filter((item) => item.subject && item.description && item.dueDate)
    .map((item) => {
      const dateMatch = item.dueDate?.match(DATE_PATTERN);
      if (!dateMatch) return null;
      const dueDate = toIsoDate(dateMatch);
      const description = item.description.trim();
      const materials = findMaterials(description);
      const instructionLines = description
        .split(/\n/)
        .map((line) => line.trim())
        .filter((line) => /\b(for (?:all )?(?:the )?above questions|write (?:the )?numbers given|do it|submit|present|presentation|notebook|chart paper|include|prepare|materials to be brought)\b/i.test(line));
      const sourceStatus = description.match(/\bstatus\s*:\s*(completed|submitted|pending|incomplete)\b/i)?.[1]?.toLowerCase();
      const teacher = description.match(/(?:teacher|assigned by)\s*:\s*([^\n|]+)/i)?.[1]?.trim();
      const title = findTitle(item.subject, description);
      return {
        id: stableId("sync-assignment", `${item.subject}|${title}|${dueDate}`),
        subject: item.subject,
        title,
        description,
        dueDate,
        teacher: teacher || undefined,
        materials,
        instructions: instructionLines.join(" ") || description,
        status: sourceStatus === "completed" || sourceStatus === "submitted" ? "completed" as const : "pending" as const,
        origin: "synced" as const,
        originalUrl: capture.url,
        attachments: item.attachments,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

function academicCalendarDate(value: string): string | undefined {
  const isoMatch = value.match(/^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/);
  const portalMatch = value.match(/^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/);
  const year = Number(isoMatch?.[1] ?? portalMatch?.[3]);
  const month = Number(isoMatch?.[2] ?? portalMatch?.[2]);
  const day = Number(isoMatch?.[3] ?? portalMatch?.[1]);
  if (!isoMatch && !portalMatch) return undefined;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) return undefined;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function academicCalendarCategory(title: string): CalendarEvent["category"] {
  if (/\b(vacations?|school break|winter break|summer break)\b/i.test(title)) {
    return "Vacation";
  }
  if (/\bholidays?\b/i.test(title)) return "Holiday";
  if (/\b(exam|assessment|test|pre[- ]?board|review|mock|olympiad|imo|icso|sea|sa\s*[- ]?\s*[12])\b/i.test(title)) {
    return "Exam";
  }
  if (/\b(project|activity|exhibition|festival|resonart|hike|competition)\b/i.test(title)) {
    return "Project";
  }
  return "Announcement";
}

function extractAcademicCalendarEvents(capture: PageCapture): CalendarEvent[] {
  if (!/\/user\/student\/academiccalendar\/?$/i.test(capturePathname(capture.url))) return [];
  return (capture.academicCalendarItems ?? []).flatMap((item) => {
    const date = academicCalendarDate(item.date);
    const title = item.title.trim();
    if (!date || !title || /^(?:na|no event)$/i.test(title)) return [];
    return [{
      id: stableId("school-calendar", `${date}|${title}`),
      title,
      date,
      category: academicCalendarCategory(title),
      origin: "synced" as const,
    }];
  });
}

const ATTENDANCE_MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
  apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10,
  october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function attendanceDate(monthName: string, day: number, capturedAt: string): string | undefined {
  const month = ATTENDANCE_MONTHS[monthName.trim().toLowerCase()];
  const capturedDate = new Date(capturedAt);
  if (!month || !Number.isInteger(day) || Number.isNaN(capturedDate.getTime())) return undefined;
  const captureYear = capturedDate.getFullYear();
  const captureMonth = capturedDate.getMonth() + 1;
  const academicYearStart = captureMonth >= 4 ? captureYear : captureYear - 1;
  const year = month >= 4 ? academicYearStart : academicYearStart + 1;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return undefined;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function attendanceItemsFromText(text: string): NonNullable<PageCapture["attendanceItems"]> {
  const monthPattern = /^(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;
  return text.split(/\r?\n/).flatMap((line) => {
    const cells = line.trim().split(/\s+/);
    const month = cells[0]?.match(monthPattern)?.[0];
    if (!month) return [];
    return cells.slice(1, 32).flatMap((value, index) => {
      const code = value.match(/\b(PR|AB)\b/i)?.[1]?.toUpperCase();
      if (code !== "PR" && code !== "AB") return [];
      return [{
        month,
        day: index + 1,
        status: code === "PR" ? "Present" as const : "Absent" as const,
      }];
    });
  });
}

function extractAttendanceEvents(capture: PageCapture): CalendarEvent[] {
  if (!/\/user\/student\/attendancereport\/?$/i.test(capturePathname(capture.url))) return [];
  const attendanceItems = capture.attendanceItems?.length
    ? capture.attendanceItems
    : attendanceItemsFromText(capture.text);
  return attendanceItems.flatMap((item) => {
    const date = attendanceDate(item.month, item.day, capture.capturedAt);
    if (!date) return [];
    return [{
      id: stableId("attendance", date),
      title: item.status,
      date,
      category: "Attendance" as const,
      origin: "synced" as const,
      attendanceStatus: item.status,
    }];
  });
}

function extractAssignments(capture: PageCapture): Assignment[] {
  if (capture.homeworkItems?.length) return extractStructuredAssignments(capture);
  const url = new URL(capture.url);
  const likelyHomework = /homework|assignment|diary/i.test(`${capture.title} ${url.pathname}`) ||
    (/\bdue\s*date\s*[:|-]/i.test(capture.text) && !/message|notice|announcement/i.test(url.pathname));
  if (!likelyHomework) return [];
  const duePattern = /due\s*date\s*[:|-]?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})|due\s+on\s*[:|-]?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/gi;
  const markers = [...capture.text.matchAll(duePattern)];
  const results: Assignment[] = [];

  for (let index = 0; index < markers.length; index += 1) {
    const marker = markers[index];
    const start = index === 0 ? 0 : (markers[index - 1].index ?? 0) + markers[index - 1][0].length;
    const dueStart = marker.index ?? 0;
    const nextStart = index + 1 < markers.length ? markers[index + 1].index ?? capture.text.length : capture.text.length;
    const beforeDate = capture.text.slice(start, dueStart).trim();
    let afterDate = capture.text.slice(dueStart + marker[0].length, nextStart).trim();
    const nextSubjectLine = afterDate.search(new RegExp(
      `(?:^|\\n)\\s*(?:${SUBJECTS.map((subject) => subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\s*[:|]`,
      "i",
    ));
    if (nextSubjectLine >= 0) afterDate = afterDate.slice(0, nextSubjectLine).trim();
    const block = [beforeDate, afterDate].filter(Boolean).join("\n");
    const dateText = marker[1] ?? marker[2];
    if (!dateText) continue;
    const parsed = findSubjectAndTitle(block);
    if (!parsed) continue;

    const description = block.replace(/\s+/g, " ").trim();
    const instructionParts = block
      .split(/\n/)
      .map((line) => line.trim())
      .filter((line) => /\b(for (?:all )?(?:the )?above questions|write (?:the )?numbers given|do it|submit|present|presentation|notebook|chart paper|include|prepare)\b/i.test(line));
    const teacher = block.match(/(?:teacher|assigned by)\s*:\s*([^\n|]+)/i)?.[1]?.trim();
    const sourceStatus = block.match(/\bstatus\s*:\s*(completed|submitted|pending|incomplete)\b/i)?.[1]?.toLowerCase();
    results.push({
      id: stableId("sync-assignment", `${parsed.subject}|${parsed.title}|${toIsoDate(dateText.match(DATE_PATTERN)!)}`),
      subject: parsed.subject,
      title: parsed.title,
      description,
      dueDate: toIsoDate(dateText.match(DATE_PATTERN)!),
      teacher: teacher || undefined,
      materials: findMaterials(block),
      instructions: instructionParts.join(" ") || description,
      status: sourceStatus === "completed" || sourceStatus === "submitted" ? "completed" : "pending",
      origin: "synced",
      originalUrl: capture.url,
    });
  }
  return results;
}

function extractMessages(capture: PageCapture): TeacherMessage[] {
  if (capture.messageItems?.length) {
    return capture.messageItems
      .filter((item) => item.content.trim())
      .map((item) => {
        const postedAt = messageDateTime(item.postedAt);
        const identity = parseMessageIdentity(item.sender ?? item.teacher, item.subject);
        return {
          id: stableId("sync-message", `${identity.sender ?? identity.teacher ?? "student"}|${identity.subject ?? ""}|${postedAt ?? ""}|${item.content}`),
          ...identity,
          content: item.content.trim(),
          postedAt,
          category: classifyMessage(item.content),
          origin: "synced" as const,
          originalUrl: capture.url,
        };
      });
  }
  if (!/twcmessages|twcmessagedetails|messaging/i.test(`${capture.title} ${capture.url}`)) return [];
  const datePattern = /Posted On\s*:\s*\d{1,2}\/\d{1,2}\/\d{4}\s*(?:\d{1,2}:\d{2}:\d{2}\s*[AP]M)?/gi;
  const markers = [...capture.text.matchAll(datePattern)];
  const blocks = markers.map((marker, index) => {
    const start = index === 0 ? 0 : (markers[index - 1].index ?? 0) + markers[index - 1][0].length;
    const end = (marker.index ?? 0) + marker[0].length;
    return capture.text.slice(start, end).trim();
  }).filter(Boolean);
  return blocks.flatMap((block) => {
    const dateMatch = block.match(/Posted On\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})\s*(\d{1,2}:\d{2}:\d{2}\s*[AP]M)?/i);
    if (!dateMatch) return [];
    const date = dateMatch[1].match(DATE_PATTERN);
    if (!date) return [];
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    const headerIndex = lines.findIndex((line) => SUBJECTS.some((candidate) =>
      new RegExp(`\\b${candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i").test(line),
    ));
    const header = lines[headerIndex >= 0 ? headerIndex : 0] ?? "";
    const identity = parseMessageIdentity(header);
    const content = lines
      .slice(headerIndex >= 0 ? headerIndex + 1 : 1)
      .filter((line) => !/^Posted On\s*:/i.test(line))
      .join(" ")
      .trim();
    if (!content) return [];
    return [{
      id: stableId("sync-message", `${identity.sender ?? identity.teacher ?? "student"}|${identity.subject ?? ""}|${dateMatch[1]}|${content}`),
      ...identity,
      content,
      postedAt: `${toIsoDate(date)}T${toIsoTime(dateMatch[2])}`,
      category: classifyMessage(content),
      origin: "synced" as const,
      originalUrl: capture.url,
    }];
  });
}

function extractAnnouncements(capture: PageCapture): Announcement[] {
  const noticeId = (() => {
    try {
      const url = new URL(capture.url);
      return /\/user\/student\/noticedetails\/?$/i.test(url.pathname)
        ? url.searchParams.get("NoticeId")
        : null;
    } catch {
      return null;
    }
  })();
  if (capture.announcementItems?.length) {
    return capture.announcementItems
      .filter((item) => item.title.trim())
      .map((item) => {
        return {
          id: stableId("sync-notice", noticeId || `${item.title}|${item.content}`),
          title: item.title.trim(),
          content: noticeContentOnly(item.content),
          postedAt: noticeDateTime(item.postedAt),
          origin: "synced" as const,
          originalUrl: capture.url,
        };
      });
  }
  if (!/notice|announcement/i.test(`${capture.title} ${capture.url}`)) return [];
  const boundedText = noticeContentOnly(capture.text);
  if (/\bRead More\b/i.test(boundedText)) return [];
  const rawLines = capture.text.split("\n").map((line) => line.trim()).filter(Boolean);
  const noticeHeadingIndex = rawLines.findIndex((line) => /^Notice Details$/i.test(line));
  const postedIndex = rawLines.findIndex((line) => /^Posted On\s*:/i.test(line));
  const title = noticeHeadingIndex >= 0
    ? rawLines.slice(noticeHeadingIndex + 1).find((line) =>
        line &&
        !/^Student Details$/i.test(line) &&
        !/^(?:Attendance|Announcement|Notice Board|Fees|Transport|Report Card|E-Content|Messaging|More|Logout)$/i.test(line),
      )
    : postedIndex > 0
      ? rawLines[postedIndex - 1]
      : boundedText.split("\n").map((line) => line.trim()).find(Boolean);
  const postedMatch = capture.text.match(/Posted On\s*:?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}(?:\s+\d{1,2}:\d{2}:\d{2}\s*[AP]M)?)/i);
  if (!title) return [];
  const content = boundedText
    .split("\n")
    .filter((line) => line.trim() !== title)
    .join("\n")
    .trim();
  return [{
    id: stableId("sync-notice", noticeId || `${title}|${content}`),
    title,
    content,
    postedAt: noticeDateTime(postedMatch?.[1]),
    origin: "synced",
    originalUrl: capture.url,
  }];
}

function capturePathname(urlValue: string): string {
  try {
    return new URL(urlValue).pathname;
  } catch {
    return "";
  }
}

function isMessageListCapture(urlValue: string): boolean {
  return /\/user\/student\/twcmessages\/?$/i.test(capturePathname(urlValue));
}

function isMessageDetailCapture(urlValue: string): boolean {
  return /\/user\/student\/twcmessagedetails\/?$/i.test(capturePathname(urlValue));
}

export function parseCaptures(captures: PageCapture[]): {
  studentName?: string;
  assignments: Assignment[];
  messages: TeacherMessage[];
  announcements: Announcement[];
  events: CalendarEvent[];
  taskSuggestions: Array<{ message: TeacherMessage; suggested: boolean }>;
} {
  const assignments = new Map<string, Assignment>();
  const messages = new Map<string, TeacherMessage>();
  const announcements = new Map<string, Announcement>();
  const events = new Map<string, CalendarEvent>();
  const taskSuggestions: Array<{ message: TeacherMessage; suggested: boolean }> = [];
  const rawMessages = captures.map((capture) => ({
    capture,
    messages: extractMessages(capture),
  }));
  const teacherByName = new Map<string, { teacher: string; subjects: Set<string> }>();
  const teacherByStaffId = new Map<string, { teacher: string; subject?: string }>();

  for (const { capture, messages: capturedMessages } of rawMessages) {
    for (const message of capturedMessages) {
      if (!message.teacher || !message.subject) continue;
      const key = canonicalPersonName(message.teacher).toLocaleLowerCase();
      const existing = teacherByName.get(key) ?? { teacher: canonicalTeacherName(message.teacher), subjects: new Set<string>() };
      existing.subjects.add(message.subject);
      teacherByName.set(key, existing);
    }
    for (const ref of capture.messageThreadRefs ?? []) {
      teacherByStaffId.set(ref.staffId, {
        teacher: canonicalTeacherName(ref.teacher),
        subject: ref.subject,
      });
    }
  }

  const resolvedMessages = rawMessages.map(({ capture, messages: capturedMessages }) => {
    let staffId: string | undefined;
    try {
      staffId = new URL(capture.url).searchParams.get("StaffId") ?? undefined;
    } catch {
      staffId = undefined;
    }
    const thread = staffId ? teacherByStaffId.get(staffId) : undefined;
    const listCapture = isMessageListCapture(capture.url);
    const detailCapture = isMessageDetailCapture(capture.url);
    const items = capturedMessages.map((item) => {
      const senderKey = item.sender?.toLocaleLowerCase();
      const knownTeacher = senderKey ? teacherByName.get(senderKey) : undefined;
      const threadTeacher = item.teacher ??
        knownTeacher?.teacher ??
        thread?.teacher;
      const subject = item.subject ??
        (knownTeacher?.subjects.size === 1 ? [...knownTeacher.subjects][0] : undefined) ??
        thread?.subject;
      return {
        ...item,
        id: stableId(
          "sync-message",
          `${item.sender ?? threadTeacher ?? "student"}|${subject ?? ""}|${item.postedAt ?? ""}|${item.content}`,
        ),
        teacher: threadTeacher,
        subject,
      };
    });
    return { listCapture, detailCapture, items };
  });

  // TwcMessages only shows a cover preview per teacher; prefer real thread messages from TwcMessageDetails.
  const teachersWithDetailMessages = new Set<string>();
  for (const { detailCapture, items } of resolvedMessages) {
    if (!detailCapture) continue;
    for (const message of items) {
      if (message.teacher) {
        teachersWithDetailMessages.add(canonicalPersonName(message.teacher).toLocaleLowerCase());
      }
    }
  }

  for (const { listCapture, items } of resolvedMessages) {
    for (const message of items) {
      if (
        listCapture &&
        message.teacher &&
        teachersWithDetailMessages.has(canonicalPersonName(message.teacher).toLocaleLowerCase())
      ) {
        continue;
      }
      messages.set(message.id, message);
    }
  }

  for (const message of messages.values()) {
    taskSuggestions.push({ message, suggested: hasAssignmentAndDeadline(message.content) });
  }

  for (const capture of captures) {
    for (const item of extractAssignments(capture)) assignments.set(item.id, item);
    for (const item of extractAnnouncements(capture)) announcements.set(item.id, item);
    for (const item of extractAcademicCalendarEvents(capture)) events.set(item.id, item);
    for (const item of extractAttendanceEvents(capture)) events.set(item.id, item);
  }
  return {
    studentName: [...captures].reverse().find((capture) => capture.studentName?.trim())?.studentName?.trim(),
    assignments: [...assignments.values()],
    messages: [...messages.values()],
    announcements: [...announcements.values()],
    events: [...events.values()],
    taskSuggestions,
  };
}

import type { Announcement, Assignment, TeacherMessage } from "../types";

export type AssistantRecordKind = "homework" | "teacher message" | "announcement";

export interface AssistantSearchRecord {
  id: string;
  kind: AssistantRecordKind;
  searchableText: string;
  summary: string;
  dueDate?: string;
  status?: Assignment["status"];
}

export interface RankedAssistantRecord {
  record: AssistantSearchRecord;
  score: number;
}

const MIN_RECORD_SIMILARITY = 0.32;

const subjectAliases: Record<string, string[]> = {
  Mathematics: ["math", "maths"],
  Calculus: ["calc"],
  Statistics: ["stats"],
  Biology: ["bio"],
  Chemistry: ["chem"],
  "Organic Chemistry": ["orgo"],
  Physics: ["phys", "phy"],
  "Computer Science": ["cs", "compsci"],
  "Data Structures & Algorithms": ["dsa"],
  "Database Management Systems": ["dbms"],
  "Operating Systems": ["os"],
  "Artificial Intelligence": ["ai"],
  "Machine Learning": ["ml"],
  English: ["eng"],
  Literature: ["lit"],
  History: ["hist"],
  Geography: ["geo"],
  "Social Studies": ["sst"],
  Psychology: ["psych"],
  Sociology: ["soc", "socio"],
  "Political Science": ["polsci", "polisci"],
  Economics: ["econ"],
  Accounting: ["acct", "acc"],
  Management: ["mgmt"],
  "Environmental Studies": ["evs"],
  "Physical Education": ["pe", "pt"],
  Engineering: ["engg"],
  "Mechanical Engineering": ["mech"],
  "Electronics & Communication Engineering": ["ece"],
  "Computer Science & Engineering": ["cse"],
};

function isoDate(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function normalizeWords(value: string): string {
  return value.toLocaleLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function containsPhrase(text: string, phrase: string): boolean {
  const normalizedText = ` ${normalizeWords(text)} `;
  const normalizedPhrase = normalizeWords(phrase);
  return Boolean(normalizedPhrase) && normalizedText.includes(` ${normalizedPhrase} `);
}

export function buildAssistantSearchRecords(
  assignments: Assignment[],
  messages: TeacherMessage[],
  announcements: Announcement[],
  now = new Date(),
): AssistantSearchRecord[] {
  const today = isoDate(now);
  const homeworkRecords: AssistantSearchRecord[] = [...assignments]
    .sort((a, b) => {
      const aOverdue = a.status !== "completed" && a.dueDate < today;
      const bOverdue = b.status !== "completed" && b.dueDate < today;
      if (aOverdue !== bOverdue) return aOverdue ? 1 : -1;
      if (aOverdue) return b.dueDate.localeCompare(a.dueDate);
      if (a.status !== b.status) return a.status === "pending" ? -1 : 1;
      return a.dueDate.localeCompare(b.dueDate);
    })
    .slice(0, 40)
    .map((item) => {
    const summary = summarizeAssignment(item);
    const status = item.status === "completed"
      ? "Completed"
      : item.dueDate < today
        ? "Overdue"
        : "Pending";
    return {
      id: item.id,
      kind: "homework",
      dueDate: item.dueDate,
      status: item.status,
      searchableText: compactText(
        `${item.subject} ${item.title} ${item.description} ${item.instructions} ${item.materials.join(" ")} ${item.dueDate} ${status}`,
        1200,
      ),
      summary: `${status}: ${compactText(summary, 180)}`,
    };
    });
  const teacherRecords: AssistantSearchRecord[] = messages
    .filter((item) =>
      item.teacher &&
      (!item.sender || item.sender.toLocaleLowerCase() === item.teacher.toLocaleLowerCase()),
    )
    .sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""))
    .slice(0, 30)
    .map((item) => ({
      id: item.id,
      kind: "teacher message",
      searchableText: compactText(
        `${item.teacher} ${item.subject ?? ""} ${item.category} ${item.postedAt ?? ""} ${item.content}`,
        1200,
      ),
      summary: `${item.teacher}${item.subject ? ` · ${item.subject}` : ""}${item.postedAt ? ` · ${item.postedAt.slice(0, 10)}` : ""}: ${compactText(summarizeTeacherMessage(item), 150)}`,
    }));
  const announcementRecords: AssistantSearchRecord[] = [...announcements]
    .sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""))
    .slice(0, 15)
    .map((item) => ({
    id: item.id,
    kind: "announcement",
    searchableText: compactText(`${item.title} ${item.postedAt ?? ""} ${item.content}`, 1200),
    summary: `${item.title}${item.postedAt ? ` · ${item.postedAt.slice(0, 10)}` : ""}: ${compactText(summarizeAnnouncement(item), 150)}`,
    }));
  return [...homeworkRecords, ...teacherRecords, ...announcementRecords];
}

export function answerFromRetrievedStudentHubRecords(
  question: string,
  rankedRecords: RankedAssistantRecord[],
): string {
  const query = question.toLowerCase();
  const preferredKind: AssistantRecordKind | undefined =
    /\b(message|messages|teacher)\b/.test(query)
      ? "teacher message"
      : /\b(announcement|announcements|notice|notices)\b/.test(query)
        ? "announcement"
        : /\b(homework|assignment|assignments|task|tasks)\b/.test(query)
          ? "homework"
          : undefined;
  const matches = rankedRecords
    .filter(({ record, score }) =>
      score >= MIN_RECORD_SIMILARITY && (!preferredKind || record.kind === preferredKind),
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  if (!matches.length) {
    return "I couldn't find a close match in your school information.";
  }
  const label = preferredKind === "homework"
    ? "Relevant homework"
    : preferredKind === "teacher message"
      ? "Relevant teacher messages"
      : preferredKind === "announcement"
        ? "Relevant school notices"
        : "Relevant school information";
  return `${label}:\n${matches.map(({ record }) => `- ${compactText(record.summary, 150)}`).join("\n")}`;
}

export function answerQuestion(
  question: string,
  assignments: Assignment[],
  messages: TeacherMessage[],
  announcements: Announcement[] = [],
  now = new Date(),
): string {
  return answerFromStudentHubRecords(question, assignments, messages, announcements, now) ??
    "I couldn't find that information in Student Hub. Try asking about homework, deadlines, subjects, messages, or notices.";
}

function compactText(text: string, maximum = 220): string {
  if (text.length <= maximum) return text;
  const boundary = text.lastIndexOf(" ", maximum - 3);
  return `${text.slice(0, boundary > maximum * 0.7 ? boundary : maximum - 3).trimEnd()}...`;
}

function stripMessageCourtesy(text: string): string {
  return text
    .replace(
      /^\s*(?:(?:dear|respected)\s+(?:all\s+)?(?:students?|parents?|all|children|everyone|teachers?|class|team|colleagues|families|sir|madam|ma['-]?am)(?:\s+(?:and|&)\s+(?:students?|parents?|children|everyone|teachers?|families))?\b|(?:dear|respected)\s+[^,\n:!?]{1,60}[,:!]|(?:hello|hi)(?:\s+(?:students?|parents?|all|children|everyone|teachers?|class|team|colleagues|families|there))?|good\s+(?:morning|afternoon|evening)(?:\s+(?:students?|parents?|all|children|everyone|teachers?|class|team|colleagues|families))?|greetings)\s*[,!:.-]?\s*/i,
      "",
    )
    .replace(
      /(?:^|[\r\n]+|(?<=[.!?])\s+|,\s+)(?:(?:with\s+)?(?:(?:warm|best|kind|many|thanks and)\s+)?regards|(?:yours?\s+)?(?:sincerely|faithfully|truly)|(?:warm|best|kind)\s+wishes|respectfully|cordially|cheers|thanking you|thank you(?:\s+for\s+your\s+(?:consideration|support|cooperation|understanding|help|time))?|thanks(?:\s+for\s+your\s+(?:support|cooperation|understanding|help|time))?|take care|have a (?:great|nice|wonderful) (?:day|weekend))\b[\s\S]*$/i,
      "",
    )
    .replace(/\s+/g, " ")
    .trim();
}

export function summarizeTeacherMessage(message: TeacherMessage): string {
  const content = stripMessageCourtesy(message.content)
    .replace(/^(?:kindly find|please find)\s+(?:the\s+)?/i, "")
    .trim();

  if (!content || /^(?:sure|okay|ok|noted|thanks|thank you)\b/i.test(content)) {
    return "Acknowledgement only; no new task, deadline, or schedule change.";
  }

  if (message.category === "Study material") {
    const notesTopic = content.match(/^(.{3,100}?)\s+notes?\b/i)?.[1];
    if (notesTopic) {
      return `Notes shared on ${notesTopic.replace(/\s*[-–]\s*/g, ", ").trim()}.`;
    }

    const topic = content.match(
      /(?:on the )?topic\s+(?:of\s+)?(.+?)(?:\s+(?:is|has been|was|were)\b|[.;]|$)/i,
    )?.[1] ?? content.match(
      /\b(?:about|for)\s+(.+?)(?:\s+(?:is|has been|was|were|uploaded|shared|available)\b|[.;]|$)/i,
    )?.[1];
    const resource = /\breference material\b/i.test(content)
      ? "reference material"
      : /\bnotes?\b/i.test(content)
        ? "notes"
        : "study material";
    const uploaded = /\b(uploaded|posted|shared|available)\b/i.test(content);
    const destination = /\be-?cont(?:ent)?\b/i.test(content) ? " to E-Content" : "";
    if (topic) {
      return `${topic.replace(/^of\s+/i, "").trim()} ${resource} ${uploaded ? "uploaded" : "shared"}${destination}.`;
    }
    return `${resource[0].toUpperCase()}${resource.slice(1)} ${uploaded ? "uploaded" : "shared"}${destination}.`;
  }

  if (/\b(?:sure|okay|ok|noted|thanks|thank you)\b/i.test(content) &&
      !/\b(?:submit|complete|prepare|bring|must|required|deadline|due|by|on)\b/i.test(content)) {
    return "Acknowledgement only; no new task, deadline, or schedule change.";
  }

  const sentences = content
    .split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map((sentence) => sentence.trim().replace(/(?<![ap]\.m)[!?]+$/i, "").replace(/(?<![ap]\.m)\.$/i, ""))
    .filter(Boolean);
  const ranked = sentences.map((sentence, index) => {
    let score = 0;
    if (/\b(deadline|last date|due|submit by|register by|registration|by \d|on \d)\b/i.test(sentence)) score += 4;
    if (/\b(must|required|submit|bring|attend|join|complete|prepare|wear|follow|participate|do|write|solve|answer|read|study|use|make|carry)\b/i.test(sentence)) score += 3;
    if (/\b(notebook|chart paper|textbook|worksheet|materials?|uniform)\b/i.test(sentence)) score += 2;
    if (/\b(test|exam|sea|sa\s*[- ]?\s*[12]|review|project|exhibition|activity|excursion|hike|holiday|non-working)\b/i.test(sentence)) score += 2;
    if (/\b(uploaded|posted|available|schedule|timetable|rescheduled|postponed)\b/i.test(sentence)) score += 2;
    if (/\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?\b|\b\d{1,2}(?:st|nd|rd|th)?\s+[A-Z][a-z]+\b/i.test(sentence)) score += 2;
    return { sentence, index, score };
  });
  const keySentences = ranked
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .filter(({ sentence }, index, list) =>
      list.findIndex((entry) => entry.sentence.toLowerCase() === sentence.toLowerCase()) === index,
    )
    .slice(0, 3)
    .sort((a, b) => a.index - b.index)
    .map(({ sentence }) => sentence
      .replace(/^(?:please note that|kindly note that)\s*/i, "")
      .replace(/^students are required to\s*/i, "Students must ")
      .replace(/\s+/g, " "),
    );

  if (!keySentences.length) {
    return content.length > 180 ? `${content.slice(0, 177).trimEnd()}...` : content;
  }
  return keySentences.map((sentence) =>
    sentence.length > 180 ? `${sentence.slice(0, 177).trimEnd()}...` : sentence,
  ).join("; ") + ".";
}

export function summarizeAssignment(item: Assignment): string {
  const rawDetails = [item.description, item.instructions]
    .map((value) => value.trim())
    .filter(Boolean)
    .join("\n");
  let details = rawDetails
    ? summarizeTeacherMessage({
      id: item.id,
      teacher: item.teacher,
      subject: item.subject,
      content: rawDetails,
      category: "Homework",
      origin: item.origin,
    })
    : "";
  if (details.toLowerCase().includes(item.title.toLowerCase())) {
    details = details
      .split(/;\s*/)
      .filter((part) => !part.toLowerCase().includes(item.title.toLowerCase()))
      .join("; ");
  }
  details = compactText(details, 180);
  const additionalMaterials = item.materials.filter((material) =>
    !details.toLowerCase().includes(material.toLowerCase()),
  );
  const materials = additionalMaterials.length ? `Materials: ${additionalMaterials.join(", ")}.` : "";
  const teacher = item.teacher ? `Teacher: ${item.teacher}.` : "";
  const extra = [details, materials, teacher].filter(Boolean).join(" ");
  return `${item.subject}: ${item.title} (due ${item.dueDate})${extra ? ` — ${extra}` : ""}`;
}

export function summarizeAnnouncement(item: Announcement): string {
  const summary = summarizeTeacherMessage({
    id: item.id,
    teacher: "School",
    sender: "School",
    subject: "Announcement",
    content: item.content,
    category: "Announcement",
    origin: item.origin,
  });
  return `${item.title}: ${compactText(summary, 220)}`;
}

export function answerFromStudentHubRecords(
  question: string,
  assignments: Assignment[],
  messages: TeacherMessage[],
  announcements: Announcement[] = [],
  now = new Date(),
): string | null {
  const query = question.toLowerCase()
    .replace(/\bhw\b/g, "homework")
    .replace(/\bws\b/g, "worksheet");
  const worksheetRequested = /\bworksheets?\b/.test(query);
  const asksSpecificTopic = /\b(?:about|on|with|related to|containing|contains|named|called|titled)\b/.test(query);
  const today = isoDate(now);
  const tomorrowDate = new Date(now);
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrow = isoDate(tomorrowDate);
  const teacherMessages = messages.filter((message) =>
    message.teacher &&
    (!message.sender || message.sender.toLocaleLowerCase() === message.teacher.toLocaleLowerCase()),
  );
  const requestedTeacherText = query.match(/\b(?:from|by)\s+([^?!,.]+)/)?.[1] ?? "";
  const requestedTeacherTokens = requestedTeacherText
    .split(/[^a-z]+/)
    .filter((token) => token.length > 2 && !["teacher", "teachers", "mam", "maam", "madam", "sir"].includes(token));
  const queryWords = normalizeWords(question).split(" ");
  const mentionedTeachers = [...new Set(teacherMessages.flatMap((message) => message.teacher ? [message.teacher] : []))]
    .filter((teacher) =>
      teacher.split(/[^a-z]+/).some((token) =>
        token.length > 2 &&
        !["teacher", "teachers", "mam", "maam", "madam", "sir"].includes(token) &&
        queryWords.includes(token),
      ),
    );
  const requestedTeachers = requestedTeacherTokens.length
    ? [...new Set(teacherMessages.flatMap((message) => message.teacher ? [message.teacher] : []))]
      .filter((teacher) => requestedTeacherTokens.some((token) =>
        teacher.toLowerCase().split(/[^a-z]+/).includes(token),
      ))
    : mentionedTeachers;
  const matchingTeacherMessages = requestedTeachers.length
    ? teacherMessages.filter((message) => requestedTeachers.includes(message.teacher ?? ""))
    : teacherMessages;
  const teacherWasRequested = requestedTeacherTokens.length > 0 || mentionedTeachers.length > 0;
  const activeAssignments = assignments.filter((item) => item.status !== "completed");
  const knownSubjects = [
    ...assignments.map((item) => item.subject),
    ...teacherMessages.flatMap((message) => message.subject ? [message.subject] : []),
  ];
  const subject = [...new Set(knownSubjects)]
    .sort((a, b) => b.length - a.length)
    .find((name) => {
      const aliases = Object.entries(subjectAliases)
        .find(([canonical]) => normalizeWords(canonical) === normalizeWords(name))?.[1] ?? [];
      return [name, ...aliases].some((phrase) => containsPhrase(query, phrase));
    });
  const matchingAssignments = (predicate: (item: Assignment) => boolean) =>
    activeAssignments
      .filter((item) =>
        (!subject || item.subject.toLowerCase() === subject.toLowerCase()) &&
        (!worksheetRequested || /\bworksheets?\b/i.test(`${item.title} ${item.description} ${item.instructions}`)) &&
        predicate(item),
      )
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const assignmentList = (items: Assignment[]) => items
    .slice(0, 5)
    .map((item) => `${item.dueDate < today ? "Overdue · " : ""}${compactText(summarizeAssignment(item), 130)}`)
    .join("; ");

  if (/unread/.test(query) && /\b(messages?|msgs?)\b/.test(query)) {
    const unread = matchingTeacherMessages.filter((message) => message.readState === "unread");
    if (!unread.length && matchingTeacherMessages.some((message) => message.readState === undefined)) {
      return "School Canvas doesn't show which messages are unread, so I can't identify them.";
    }
    return unread.length
      ? `Unread teacher messages: ${unread.slice(0, 3).map((item) => `${item.subject ?? "General"}: ${compactText(summarizeTeacherMessage(item), 130)}`).join(" | ")}`
      : "There are no unread teacher messages in Student Hub.";
  }

  if (/(important|instruction)/.test(query)) {
    const important = teacherMessages.filter((message) =>
      /\b(please|kindly|must|remember|submit|deadline|due date|important|instructions?)\b/i.test(message.content),
    );
    return important.length
      ? `Teacher messages with important instructions: ${important.slice(0, 3).map((item) => `${item.subject ?? "General"}: ${compactText(summarizeTeacherMessage(item), 130)}`).join(" | ")}`
      : "I couldn't find teacher messages with clear instructions in Student Hub.";
  }

  if (/overdue|late/.test(query)) {
    const overdue = matchingAssignments((item) => item.dueDate < today);
    return overdue.length
      ? `Overdue homework: ${overdue.slice(0, 5).map((item) => compactText(summarizeAssignment(item), 130)).join("; ")}`
      : `No overdue homework${subject ? ` in ${subject}` : ""} was found in Student Hub.`;
  }

  if (/tomorrow/.test(query) && !/(message|announcement|notice|test|exam|project)/.test(query)) {
    const dueTomorrow = matchingAssignments((item) => item.dueDate === tomorrow);
    return dueTomorrow.length
      ? `Homework due tomorrow (${tomorrow}): ${assignmentList(dueTomorrow)}`
      : `No pending homework${subject ? ` in ${subject}` : ""} is due tomorrow (${tomorrow}) in Student Hub.`;
  }

  if (/\btoday\b/.test(query) && !/(message|announcement|notice|test|exam|project)/.test(query)) {
    const dueToday = matchingAssignments((item) => item.dueDate === today);
    return dueToday.length
      ? `Homework due today (${today}): ${assignmentList(dueToday)}`
      : `No pending homework${subject ? ` in ${subject}` : ""} is due today (${today}) in Student Hub.`;
  }

  if (/project/.test(query) && !asksSpecificTopic) {
    const projects = matchingAssignments((item) => /project|activity|study/i.test(`${item.title} ${item.description}`));
    const projectMessages = teacherMessages.filter((message) => message.category === "Project");
    const results = [
      ...projects.map(summarizeAssignment),
      ...projectMessages.map((item) => `${item.subject ?? "General"} message: ${compactText(summarizeTeacherMessage(item), 180)}`),
    ];
    return results.length
      ? `Projects: ${results.slice(0, 3).map((item) => compactText(item, 140)).join(" | ")}`
      : "I couldn't find project assignments or announcements in Student Hub yet.";
  }

  if (/\b(test|exam|examination|assessments?|quiz|sea|sa\s*[- ]?\s*[12]|reviews?)\b/.test(query)) {
    const assessmentAssignments = matchingAssignments((item) =>
      item.dueDate >= today &&
      /\b(test|exam|examination|assessment|quiz|sea|sa\s*[- ]?\s*[12]|reviews?)\b/i.test(
        `${item.title} ${item.description} ${item.instructions}`,
      ),
    );
    const assessmentMessages = teacherMessages.filter((message) =>
      message.category === "Exam" ||
      /\b(test|exam|examination|sea|sa\s*[- ]?\s*[12]|reviews?)\b/i.test(message.content),
    );
    const assessmentRecords = [
      ...assessmentAssignments.map((item) => compactText(summarizeAssignment(item), 130)),
      ...assessmentMessages.map((item) => `${item.subject ?? "General"}: ${compactText(summarizeTeacherMessage(item), 130)}`),
    ];
    return assessmentRecords.length
      ? `Assessment information: ${assessmentRecords.slice(0, 4).join(" | ")}`
      : "I couldn't find exam, SEA, SA1/SA2, or Review information in Student Hub.";
  }

  if (/\b(upcoming|coming up|next|soon)\b/.test(query) && !/(message|teacher|announcement|notice)/.test(query)) {
    const upcoming = matchingAssignments((item) => item.dueDate >= today);
    return upcoming.length
      ? `Upcoming homework${subject ? ` in ${subject}` : ""}: ${assignmentList(upcoming)}`
      : `No upcoming homework${subject ? ` in ${subject}` : ""} was found in Student Hub.`;
  }

  if (/announcement|notice/.test(query)) {
    return announcements.length
      ? `School notices: ${announcements.slice(0, 3).map((item) => compactText(summarizeAnnouncement(item), 150)).join(" | ")}`
      : "There are no school notices in Student Hub yet.";
  }

  if (/\b(messages?|msgs?)\b/.test(query)) {
    const unread = matchingTeacherMessages.filter((message) => message.readState === "unread");
    const relevant = unread.length ? unread : matchingTeacherMessages;
    const selected = relevant.slice(0, 3);
    return relevant.length
      ? `Message summary${teacherWasRequested ? ` for ${relevant[0].teacher}` : ""}: ${selected.map((item) => `${item.subject ?? "General"}${item.postedAt ? ` (${item.postedAt.slice(0, 10)})` : ""}: ${compactText(summarizeTeacherMessage(item), 130)}`).join(" | ")}`
      : `No teacher messages${teacherWasRequested ? ` matching "${requestedTeacherText.trim() || mentionedTeachers.join(", ")}"` : ""} were found in Student Hub.`;
  }

  const broadHomeworkRequest = /\b(homework|assignments?|worksheets?)\b/.test(query) &&
    /\b(all|show|list|what|which|my)\b/.test(query) &&
    !asksSpecificTopic;
  if ((subject && /\b(homework|assignments?|worksheets?)\b/.test(query) && !asksSpecificTopic) || broadHomeworkRequest) {
    const items = matchingAssignments(() => true);
    return items.length
      ? `${subject ? `${subject} homework` : "Homework"}: ${assignmentList(items.slice(0, 10))}`
      : `No pending${subject ? ` ${subject}` : ""} homework was found in Student Hub.`;
  }

  return null;
}

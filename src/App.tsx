import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlarmClock,
  ArrowLeft,
  ArrowDownUp,
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  ClipboardList,
  Cloud,
  FileText,
  Filter,
  GraduationCap,
  LayoutDashboard,
  LoaderCircle,
  Menu,
  MessageSquareText,
  Moon,
  MoreHorizontal,
  Plus,
  Search,
  Send,
  Settings,
  Sparkles,
  Sun,
  Upload,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { buildCalendarEvents, type CalendarEventType, type DerivedCalendarEvent } from "./lib/calendarEvents";
import { hasAssignmentAndDeadline } from "./lib/classify";
import { groupMessagesByTeacher } from "./lib/messageThreads";
import { buildUpcomingStudyBrief } from "./lib/studyBrief";
import { getStorageMode, loadHubData, requestSync, saveHubData, setSyncInterval } from "./lib/store";
import type {
  Assignment,
  AssistantQuerySpec,
  CalendarEvent,
  HubData,
  MessageCategory,
  TeacherMessage,
} from "./types";

type View =
  | "Dashboard"
  | "Homework"
  | "Calendar"
  | "Messages"
  | "Notices"
  | "Study Materials"
  | "Report Cards"
  | "AI Assistant"
  | "Settings";

const navigation: Array<{ label: View; icon: LucideIcon }> = [
  { label: "Dashboard", icon: LayoutDashboard },
  { label: "Homework", icon: ClipboardList },
  { label: "Calendar", icon: CalendarDays },
  { label: "Messages", icon: MessageSquareText },
  { label: "Notices", icon: FileText },
  { label: "Study Materials", icon: BookOpen },
  { label: "Report Cards", icon: GraduationCap },
  { label: "AI Assistant", icon: Sparkles },
  { label: "Settings", icon: Settings },
];

const categories: MessageCategory[] = [
  "Homework",
  "Exam",
  "Project",
  "Study material",
  "Announcement",
  "Schedule change",
  "General",
];
const messageFilterOptions: Array<"All messages" | MessageCategory> = ["All messages", ...categories];

function messageCategoryLabel(category: MessageCategory): string {
  return category === "Announcement" ? "School update" : category;
}

const todayISO = () => {
  const date = new Date();
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
};

const formatDate = (value?: string) => {
  if (!value) return "Date not provided";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T00:00:00`)
    : new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric" }).format(date);
};

const formatDateTime = (value?: string) => {
  if (!value) return "Date not provided";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? formatDate(value)
    : new Intl.DateTimeFormat("en", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }).format(date);
};

const id = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const LOCAL_ASSISTANT_API = "http://127.0.0.1:8765";

function priority(assignment: Assignment) {
  if (assignment.status === "completed") return "completed";
  if (assignment.dueDate < todayISO()) return "overdue";
  if (assignment.dueDate === todayISO()) return "today";
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const next = new Date(tomorrow.getTime() - tomorrow.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  return assignment.dueDate === next ? "tomorrow" : "upcoming";
}

function originLabel(origin: Assignment["origin"]) {
  return origin === "synced" ? "School Canvas" : origin === "sample" ? "Example" : "Added by you";
}

function App() {
  const [data, setData] = useState<HubData | null>(null);
  const [view, setView] = useState<View>("Dashboard");
  const [loadError, setLoadError] = useState("");
  const [busySync, setBusySync] = useState(false);
  const [syncError, setSyncError] = useState("");
  const [dismissedSyncAt, setDismissedSyncAt] = useState("");
  const [modal, setModal] = useState<"assignment" | "event" | null>(null);
  const [editing, setEditing] = useState<Assignment | null>(null);
  const [subjectFilter, setSubjectFilter] = useState("All subjects");
  const [sortOrder, setSortOrder] = useState<"Soonest first" | "Latest first">("Latest first");
  const [homeworkGroup, setHomeworkGroup] = useState("All");
  const [messageFilter, setMessageFilter] = useState("All messages");
  const [selectedMessageThread, setSelectedMessageThread] = useState<string | null>(null);
  const [calendarMode, setCalendarMode] = useState<"Month" | "Week" | "Day">("Month");
  const [calendarDate, setCalendarDate] = useState(new Date());
  const [selectedCalendarDay, setSelectedCalendarDay] = useState(todayISO);
  const [eventDraftDate, setEventDraftDate] = useState(todayISO);
  const [calendarTypeFilter, setCalendarTypeFilter] = useState<"All" | CalendarEventType>("All");
  const [chatInput, setChatInput] = useState("");
  const [chat, setChat] = useState<Array<{
    id: string;
    question: string;
    answer: string;
    querySpec?: AssistantQuerySpec;
  }>>([]);
  const [localModelState, setLocalModelState] = useState<"not-loaded" | "loading" | "ready" | "error">("not-loaded");
  const [localModelProgress, setLocalModelProgress] = useState("");
  const [localAssistantError, setLocalAssistantError] = useState("");
  const [assistantBusy, setAssistantBusy] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [search, setSearch] = useState("");
  const autoSyncStarted = useRef(false);

  useEffect(() => {
    let cancelled = false;
    async function initialize() {
      try {
        const loaded = await loadHubData();
        if (cancelled) return;
        setData(loaded);

        if (getStorageMode() !== "extension" || autoSyncStarted.current) return;
        autoSyncStarted.current = true;
        try {
          await requestSync();
          if (cancelled) return;
          setData((current) => current ? {
            ...current,
            syncStatus: {
              running: true,
              status: "loading",
              error: null,
              startedAt: new Date().toISOString(),
            },
          } : current);
        } catch (error) {
          console.error("Could not update School Canvas automatically.", error);
          if (!cancelled) {
            setSyncError("Could not update School Canvas automatically. Please try again.");
          }
        }
      } catch (error) {
        console.error("Could not load Student Hub information.", error);
        if (!cancelled) {
          setLoadError("Student Hub couldn't open your saved information. Please refresh the page.");
        }
      }
    }
    void initialize();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!data) return;
    saveHubData(data).catch((error: unknown) => {
      console.error("Could not save Student Hub information.", error);
      setLoadError("Student Hub couldn't save your changes. Please try again.");
    });
  }, [data]);

  useEffect(() => {
    if (!data?.syncStatus?.running) return;
    const timer = window.setInterval(() => {
      loadHubData().then(setData).catch(() => undefined);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [data?.syncStatus?.running]);

  useEffect(() => {
    if (!data || !("Notification" in window) || Notification.permission !== "granted") return;
    const timers = new Set<number>();
    const maxTimeout = 2_147_000_000;
    const schedule = (item: Assignment, dueAt: number) => {
      const delay = Math.min(dueAt - Date.now(), maxTimeout);
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        if (Date.now() < dueAt) {
          schedule(item, dueAt);
          return;
        }
        new Notification(`Homework reminder: ${item.subject}`, {
          body: item.title,
          tag: `student-hub-${item.id}`,
        });
      }, delay);
      timers.add(timer);
    };
    for (const item of data.assignments) {
      if (!item.reminderAt) continue;
      const dueAt = new Date(item.reminderAt).getTime();
      if (dueAt > Date.now()) schedule(item, dueAt);
    }
    return () => timers.forEach(window.clearTimeout);
  }, [data?.assignments]);

  const assignments = data?.assignments ?? [];
  const messages = data?.messages ?? [];
  const announcements = data?.announcements ?? [];
  const sortedAssignments = useMemo(() => {
    return assignments
      .filter((item) => subjectFilter === "All subjects" || item.subject === subjectFilter)
      .filter((item) => {
        if (homeworkGroup === "All") return true;
        if (homeworkGroup === "Completed") return item.status === "completed";
        return priority(item) === homeworkGroup.toLowerCase();
      })
      .filter((item) => `${item.subject} ${item.title} ${item.description}`.toLowerCase().includes(search.toLowerCase()))
      .sort((a, b) => sortOrder === "Soonest first"
        ? a.dueDate.localeCompare(b.dueDate)
        : b.dueDate.localeCompare(a.dueDate));
  }, [assignments, subjectFilter, homeworkGroup, sortOrder, search]);
  const allMessageThreads = groupMessagesByTeacher(messages);
  const filteredMessageThreads = groupMessagesByTeacher(messages
    .filter((message) => messageFilter === "All messages" || message.category === messageFilter)
    .filter((message) => `${message.teacher ?? ""} ${message.subject ?? ""} ${message.content}`.toLowerCase().includes(search.toLowerCase())));
  const filteredNotices = [...announcements]
    .filter((notice) => `${notice.title} ${notice.content}`.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""));
  const activeMessageThread = allMessageThreads.find((thread) => thread.key === selectedMessageThread);
  const calendarEvents = useMemo(
    () => buildCalendarEvents({
      assignments,
      messages,
      announcements,
      events: data?.events ?? [],
    }),
    [assignments, messages, announcements, data?.events],
  );

  if (loadError && !data) {
    return <main className="fatal-state"><CircleHelp size={32} /><h1>Student Hub could not load</h1><p>{loadError}</p><button className="button primary" onClick={() => location.reload()}>Try again</button></main>;
  }
  if (!data) return <main className="loading-state"><LoaderCircle className="spin" size={26} /> Loading Student Hub...</main>;

  const save = (update: (current: HubData) => HubData) => setData((current) => current ? update(current) : current);
  const isExtension = getStorageMode() === "extension";
  const dueToday = assignments.filter((item) => priority(item) === "today");
  const overdue = assignments.filter((item) => priority(item) === "overdue");
  const completed = assignments.filter((item) => item.status === "completed");
  const progress = assignments.length ? Math.round((completed.length / assignments.length) * 100) : 0;
  const demoMode = [...assignments, ...messages, ...announcements].some((item) => item.origin === "sample");
  const completedSyncAt = data.syncStatus?.status === "complete" ? data.syncStatus.completedAt ?? "" : "";
  const showSyncConfirmation = Boolean(completedSyncAt && completedSyncAt !== dismissedSyncAt);
  const syncedCounts = {
    assignments: assignments.filter((item) => item.origin === "synced").length,
    messages: messages.filter((item) => item.origin === "synced").length,
    announcements: announcements.filter((item) => item.origin === "synced").length,
  };
  const noticeBoardWasOpened = data.captures.some((capture) =>
    /\/user\/student\/noticeboard\/?$/i.test(capture.url),
  );
  const syncLabel = !isExtension
    ? "Update manually"
    : data.syncStatus?.running
      ? "Updating..."
      : data.syncStatus?.status === "complete"
        ? `Updated ${formatDate(data.syncStatus.completedAt)}`
        : data.syncStatus?.status === "needs-sign-in"
          ? "Sign in to School Canvas"
          : "Not updated yet";

  async function syncNow() {
    setSyncError("");
    if (!isExtension) {
      setSyncError("Open Student Hub from its browser button while signed in to School Canvas to update your information.");
      return;
    }
    setDismissedSyncAt(data?.syncStatus?.completedAt ?? "");
    setBusySync(true);
    try {
      await requestSync();
      setData((current) => current ? {
        ...current,
        syncStatus: { running: true, status: "loading", error: null, startedAt: new Date().toISOString() },
      } : current);
    } catch (error) {
      console.error("Could not update School Canvas.", error);
      setSyncError("Could not update School Canvas. Check that you are signed in, then try again.");
    } finally {
      setBusySync(false);
    }
  }

  function setTheme(theme: "light" | "dark") {
    save((current) => ({ ...current, theme, themePreferenceSet: true }));
    document.documentElement.dataset.theme = theme;
  }

  function toggleComplete(item: Assignment) {
    save((current) => ({
      ...current,
      assignments: current.assignments.map((task) =>
        task.id === item.id ? { ...task, status: task.status === "completed" ? "pending" : "completed" } : task),
    }));
  }

  function completeAllAssignments() {
    save((current) => ({
      ...current,
      assignments: current.assignments.map((task) => ({ ...task, status: "completed" })),
    }));
  }

  function openAssignment(item?: Assignment) {
    setEditing(item ?? null);
    setModal("assignment");
  }

  function submitAssignment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const assignment: Assignment = {
      id: editing?.id ?? id("manual-assignment"),
      subject: String(form.get("subject") ?? "").trim(),
      title: String(form.get("title") ?? "").trim(),
      description: String(form.get("description") ?? "").trim(),
      dueDate: String(form.get("dueDate") ?? ""),
      teacher: String(form.get("teacher") ?? "").trim() || undefined,
      materials: String(form.get("materials") ?? "").split(",").map((part) => part.trim()).filter(Boolean),
      instructions: String(form.get("instructions") ?? "").trim(),
      status: editing?.status ?? "pending",
      origin: editing?.origin === "synced" ? "synced" : "manual",
      originalUrl: String(form.get("originalUrl") ?? "").trim() || undefined,
      attachments: editing?.attachments,
      reminderAt: String(form.get("reminderAt") ?? "").trim() || undefined,
      studentEdited: true,
    };
    save((current) => ({
      ...current,
      assignments: editing
        ? current.assignments.map((item) => item.id === editing.id ? assignment : item)
        : [assignment, ...current.assignments],
    }));
    if (assignment.reminderAt && "Notification" in window && Notification.permission === "default") {
      Notification.requestPermission().then((permission) => {
        if (permission === "granted") {
          setData((current) => current ? { ...current, assignments: [...current.assignments] } : current);
        }
      }).catch(() => undefined);
    }
    setModal(null);
    setEditing(null);
  }

  function openEventModal(dateIso?: string) {
    setEventDraftDate(dateIso || selectedCalendarDay || todayISO());
    setModal("event");
  }

  function submitEvent(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const item: CalendarEvent = {
      id: id("personal-event"),
      title: String(form.get("title") ?? "").trim(),
      date: String(form.get("date") ?? ""),
      category: "Personal",
      origin: "manual",
    };
    save((current) => ({ ...current, events: [...current.events, item] }));
    setModal(null);
  }

  function createFromMessage(message: TeacherMessage) {
    if (assignments.some((item) =>
      item.description.trim() === message.content.trim() ||
      item.title === message.content.slice(0, 80),
    )) return;
    const dateMatch = message.content.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b/);
    const dueDate = dateMatch
      ? `${dateMatch[3].length === 2 ? `20${dateMatch[3]}` : dateMatch[3]}-${dateMatch[2].padStart(2, "0")}-${dateMatch[1].padStart(2, "0")}`
      : "";
    setEditing(null);
    setModal("assignment");
    window.setTimeout(() => {
      const titleInput = document.querySelector<HTMLInputElement>("#assignment-title");
      const descriptionInput = document.querySelector<HTMLTextAreaElement>("#assignment-description");
      const subjectInput = document.querySelector<HTMLInputElement>("#assignment-subject");
      const dueInput = document.querySelector<HTMLInputElement>("#assignment-due");
      if (titleInput) titleInput.value = message.content.slice(0, 80);
      if (descriptionInput) descriptionInput.value = message.content;
      if (subjectInput && message.subject) subjectInput.value = message.subject;
      if (dueInput && dueDate) dueInput.value = dueDate;
    }, 20);
  }

  async function checkLocalAssistant() {
    setLocalAssistantError("");
    setLocalModelProgress("Checking your schoolwork helper...");
    setLocalModelState("loading");
    try {
      const response = await fetch(`${LOCAL_ASSISTANT_API}/health`, { cache: "no-store" });
      if (!response.ok) throw new Error(`Helper check failed (${response.status}).`);
      const health: { status?: string; model_loaded?: boolean } = await response.json();
      if (health.status !== "ok") throw new Error("The helper is not ready.");
      setLocalModelState("ready");
      setLocalModelProgress("Ready to help");
    } catch (error) {
      console.error("Could not check the schoolwork helper.", error);
      setLocalAssistantError("The schoolwork helper isn't available right now. Please try again later.");
      setLocalModelProgress("");
      setLocalModelState("error");
    }
  }

  async function askAssistant(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = chatInput.trim();
    if (!question || assistantBusy) return;
    const turnId = id("assistant-turn");
    const teacherMessages = messages.filter((message) =>
      message.teacher &&
      (!message.sender || message.sender.toLocaleLowerCase() === message.teacher.toLocaleLowerCase()),
    );
    setChat((current) => [...current, {
      id: turnId,
      question,
      answer: "Looking through your school information...",
    }]);
    setAssistantBusy(true);
    setChatInput("");
    try {
      const response = await fetch(`${LOCAL_ASSISTANT_API}/api/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question,
          assignments,
          messages: teacherMessages,
          announcements,
          events: calendarEvents.map((item) => ({
            id: item.id,
            title: item.title,
            date: item.date,
            type: item.type,
            subject: item.subject,
            details: item.details,
            sourceLabel: item.sourceLabel,
          })),
          conversation_context: chat
            .filter((turn) => turn.querySpec)
            .slice(-4)
            .map((turn) => ({
              question: turn.question,
              query_spec: turn.querySpec,
            })),
        }),
      });
      const result: {
        answer?: string;
        detail?: string;
        model_loaded?: boolean;
        query_spec?: AssistantQuerySpec;
      } = await response.json();
      if (!response.ok) throw new Error(result.detail ?? `HubQuery request failed (${response.status}).`);
      setChat((current) => current.map((turn) =>
        turn.id === turnId
          ? {
              ...turn,
              answer: result.answer ?? "I couldn't find that information in Student Hub.",
              querySpec: result.query_spec,
            }
          : turn,
      ));
      setLocalModelState("ready");
      setLocalModelProgress("Ready to help");
      setLocalAssistantError("");
    } catch (error) {
      console.error("Could not answer the schoolwork question.", error);
      const message = "I couldn't answer that just now. Please try again.";
      setLocalAssistantError(message);
      setLocalModelProgress("");
      setLocalModelState("error");
      setChat((current) => current.map((turn) =>
        turn.id === turnId ? { ...turn, answer: message } : turn,
      ));
    } finally {
      setAssistantBusy(false);
    }
  }

  const addExampleAction = (item: Assignment) => (
    <button className="icon-button" title="Edit assignment" onClick={() => openAssignment(item)}><MoreHorizontal size={18} /></button>
  );

  const assignmentCard = (item: Assignment) => {
    const level = priority(item);
    return (
      <article className={`assignment-card ${item.status === "completed" ? "is-complete" : ""}`} key={item.id}>
        <button className={`check-control ${item.status === "completed" ? "checked" : ""}`} aria-label={item.status === "completed" ? "Mark incomplete" : "Mark complete"} onClick={() => toggleComplete(item)}>
          {item.status === "completed" && <Check size={15} />}
        </button>
        <div className="assignment-main">
          <div className="assignment-topline">
            <span className="subject-pill">{item.subject}</span>
            <span className={`origin-tag ${item.origin}`}>{originLabel(item.origin)}</span>
            <span className={`priority-tag ${level}`}>{level === "today" ? "Due today" : level === "tomorrow" ? "Tomorrow" : level === "overdue" ? "Overdue" : level === "completed" ? "Completed" : "Upcoming"}</span>
          </div>
          <h3 className={item.status === "completed" ? "struck" : ""}>{item.title}</h3>
          <p className="assignment-description">{item.description}</p>
          {item.instructions && <p className="assignment-instruction"><span>Instructions</span> {item.instructions}</p>}
          {!!item.materials.length && <div className="chips">{item.materials.map((material) => <span className="material-chip" key={material}><BookOpen size={12} />{material}</span>)}</div>}
          {!!item.attachments?.length && <div className="chips">{item.attachments.map((attachment) => <a className="material-chip attachment-chip" key={attachment.url} href={attachment.url} target="_blank" rel="noreferrer"><FileText size={12} />{attachment.label}<ArrowUpRight size={11} /></a>)}</div>}
          <div className="assignment-meta">
            <span><CalendarDays size={14} /> Due {formatDate(item.dueDate)}</span>
            {item.teacher && <span><GraduationCap size={14} />{item.teacher}</span>}
            {item.reminderAt && <span><AlarmClock size={14} />Reminder set</span>}
          </div>
        </div>
        <div className="card-actions">
          {item.originalUrl && <a className="icon-button" href={item.originalUrl} target="_blank" rel="noreferrer" title="Open original School Canvas page"><ArrowUpRight size={17} /></a>}
          {addExampleAction(item)}
        </div>
      </article>
    );
  };

  const messageCard = (message: TeacherMessage) => {
    const canOfferTask = hasAssignmentAndDeadline(message.content);
    return (
      <article className="message-card" key={message.id}>
        <div className="avatar">{(message.teacher ?? message.subject ?? "S").slice(0, 1)}</div>
        <div className="message-body">
          <div className="message-heading">
            <div><h3 className="message-person">{message.teacher ?? "Student"}</h3>{message.subject && <span className="message-subject">{message.subject}</span>}</div>
            <span className={`category-tag ${message.category.toLowerCase().replaceAll(" ", "-")}`}>{messageCategoryLabel(message.category)}</span>
          </div>
          <p>{message.content}</p>
          <div className="message-footer">
            <span>{formatDateTime(message.postedAt)}{message.origin === "sample" ? " · Sample" : message.origin === "manual" ? " · Added by you" : " · Synced"}</span>
            {message.readState && <span className={`read-state ${message.readState}`}>{message.readState}</span>}
            {message.originalUrl && <a href={message.originalUrl} target="_blank" rel="noreferrer">Open original <ArrowUpRight size={13} /></a>}
            {canOfferTask && <button className="text-button" onClick={() => createFromMessage(message)}>Create homework</button>}
          </div>
        </div>
      </article>
    );
  };

  const setViewAndClose = (next: View) => {
    setView(next);
    setMobileMenu(false);
  };

  const viewLabel = (label: View) => label === "Dashboard" ? "Good to see you" : label;
  const dateNow = new Intl.DateTimeFormat("en", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date());

  return (
    <div className={`app-shell ${data.theme === "dark" ? "dark-theme" : ""}`}>
      <aside className={`sidebar ${mobileMenu ? "mobile-open" : ""}`}>
        <div className="brand">
          <div className="brand-mark"><GraduationCap size={21} /></div>
          <div><strong>student hub</strong><small>DEENS ACADEMY</small></div>
          <button className="mobile-close icon-button" onClick={() => setMobileMenu(false)} aria-label="Close menu"><X size={18} /></button>
        </div>
        <div className="nav-caption">WORKSPACE</div>
        <nav className="side-nav">
          {navigation.map(({ label, icon: Icon }) => (
            <button key={label} className={`nav-link ${view === label ? "active" : ""}`} onClick={() => setViewAndClose(label)}>
              <Icon size={18} strokeWidth={1.8} /><span>{label}</span>
              {label === "Homework" && overdue.length > 0 && <span className="nav-count">{overdue.length}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="sync-mini"><span className={`status-dot ${data.syncStatus?.status === "complete" ? "online" : ""}`} /><div><strong>{isExtension ? "School Canvas" : "Saved on this device"}</strong><small>{syncLabel}</small></div></div>
          {isExtension && <button className="connect-link" onClick={syncNow}><Cloud size={16} /> Update now <ArrowUpRight size={14} /></button>}
          <div className="local-note">{isExtension ? "Your school information stays on this device." : "Saved on this device only."}</div>
        </div>
      </aside>

      {mobileMenu && <button className="mobile-scrim" onClick={() => setMobileMenu(false)} aria-label="Close navigation" />}

      <main className="main-area">
        <header className="topbar">
          <button className="menu-button icon-button" onClick={() => setMobileMenu(true)} aria-label="Open menu"><Menu size={21} /></button>
          <div className="breadcrumb"><span className="breadcrumb-brand"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a2 2 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z" /><path d="M22 10v6" /><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5" /></svg>Student Hub</span><ChevronRight size={14} /><strong>{view}</strong></div>
          <div className="topbar-actions">
            <span className="current-date">{dateNow}</span>
            <button
              className={`theme-switch ${data.theme === "dark" ? "is-dark" : ""}`}
              role="switch"
              aria-checked={data.theme === "dark"}
              aria-label={`Switch to ${data.theme === "light" ? "night" : "day"} mode`}
              onClick={() => setTheme(data.theme === "light" ? "dark" : "light")}
            >
              <span className="theme-switch-label">Day</span>
              <span className="theme-switch-track">
                <span className="theme-switch-thumb">{data.theme === "light" ? <Sun size={13} /> : <Moon size={13} />}</span>
              </span>
              <span className="theme-switch-label">Night</span>
            </button>
            {isExtension && <button className="button sync-button" onClick={syncNow} disabled={busySync || !!data.syncStatus?.running}>
              {busySync || data.syncStatus?.running ? <LoaderCircle className="spin" size={16} /> : <Cloud size={16} />}
              <span>{busySync || data.syncStatus?.running ? "Updating" : "Update"}</span>
            </button>}
          </div>
        </header>

        <div className="page-content">
          {(demoMode || syncError || data.syncStatus?.error || showSyncConfirmation) && (
            <div
              className={`notice-banner ${syncError || data.syncStatus?.error ? "error-banner" : showSyncConfirmation ? "success-banner" : ""}`}
              role={showSyncConfirmation && !syncError && !data.syncStatus?.error ? "status" : "alert"}
            >
              {syncError || data.syncStatus?.error
                ? <><CircleHelp size={17} /><span>{syncError || "Could not update School Canvas. Check that you are signed in, then try again."}</span></>
                : showSyncConfirmation
                  ? <><CheckCircle2 size={17} /><span>School Canvas updated. We found {syncedCounts.assignments} homework {syncedCounts.assignments === 1 ? "assignment" : "assignments"}, {syncedCounts.messages} {syncedCounts.messages === 1 ? "message" : "messages"}, and {syncedCounts.announcements} {syncedCounts.announcements === 1 ? "notice" : "notices"}.{syncedCounts.announcements === 0 ? noticeBoardWasOpened
                    ? " The Notice Board was checked, but no notices were found."
                    : " We couldn't open the Notice Board. Check that you're signed in and try again."
                    : ""}</span></>
                  : <><Sparkles size={16} /><span>Preview examples are marked <b>Example</b>; they do not come from your School Canvas account.</span></>}
              <button
                onClick={() => {
                  setSyncError("");
                  if (showSyncConfirmation) setDismissedSyncAt(completedSyncAt);
                }}
                aria-label="Dismiss"
              ><X size={15} /></button>
            </div>
          )}

          <div className="page-heading">
            <div><div className="eyebrow">{view === "Dashboard" ? dateNow : "STUDENT WORKSPACE"}</div><h1>{viewLabel(view)}{view === "Dashboard" && <span className="heading-period">, student</span>}</h1><p>{viewDescription(view)}</p></div>
            {(view === "Homework" || view === "Calendar") && (
              <div className="heading-actions">
                {view === "Homework" && <button className="button subtle" onClick={completeAllAssignments} disabled={!assignments.some((item) => item.status !== "completed")}><CheckCircle2 size={15} />Mark all complete</button>}
                <button className="button primary" onClick={() => view === "Homework" ? openAssignment() : openEventModal()}><Plus size={17} />{view === "Homework" ? "Add homework" : "Add event"}</button>
              </div>
            )}
          </div>

          {view === "Dashboard" && (
            <DashboardView
              studentName={data.studentName}
              assignments={assignments}
              messages={messages.filter((message) =>
                message.teacher &&
                (!message.sender || message.sender.toLocaleLowerCase() === message.teacher.toLocaleLowerCase()),
              )}
              calendarEvents={calendarEvents}
              progress={progress}
              dueToday={dueToday}
              overdue={overdue}
              hasCanvasSync={isExtension}
              openView={setViewAndClose}
              renderMessage={messageCard}
              onAdd={() => openAssignment()}
            />
          )}

          {view === "Homework" && (
            <section className="content-section">
              <div className="homework-summary">
                <MiniMetric label="Overdue" value={overdue.length} tone="red" />
                <MiniMetric label="Due today" value={dueToday.length} tone="blue" />
                <MiniMetric label="Completed" value={completed.length} tone="green" />
                <div className="summary-progress"><div className="progress-ring" style={{ "--progress": `${progress}%` } as React.CSSProperties}><span>{progress}%</span></div><div><strong>Overall progress</strong><small>{completed.length} of {assignments.length} done</small></div></div>
              </div>
              <div className="toolbar">
                <div className="segmented">
                  {["All", "Overdue", "Today", "Tomorrow", "Upcoming", "Completed"].map((item) => <button key={item} className={homeworkGroup === item ? "selected" : ""} onClick={() => setHomeworkGroup(item)}>{item}</button>)}
                </div>
                <div className="toolbar-actions">
                  <label className="select-wrap"><Filter size={14} /><select value={subjectFilter} onChange={(event) => setSubjectFilter(event.target.value)}><option>All subjects</option>{[...new Set(assignments.map((item) => item.subject))].sort().map((subject) => <option key={subject}>{subject}</option>)}</select><ChevronDown size={14} /></label>
                  <button className="button subtle" onClick={() => setSortOrder(sortOrder === "Soonest first" ? "Latest first" : "Soonest first")}><ArrowDownUp size={15} />{sortOrder}</button>
                </div>
              </div>
              {sortedAssignments.length ? <div className="assignment-list">{sortedAssignments.map(assignmentCard)}</div> : <EmptyState icon={ClipboardList} title="No homework in this view" detail="Try another filter or add an assignment to get started." action="Add homework" onAction={() => openAssignment()} />}
            </section>
          )}

          {view === "Messages" && (
            <section className="content-section">
              <div className="toolbar messages-toolbar">
                <div className="search-field"><Search size={15} /><input aria-label="Search teachers and messages" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search teachers or messages" /></div>
                <label className="message-filter"><span>Type</span><select aria-label="Filter messages by type" value={messageFilter} onChange={(event) => setMessageFilter(event.target.value)}>{messageFilterOptions.map((item) => <option key={item} value={item}>{item === "All messages" ? item : messageCategoryLabel(item)}</option>)}</select></label>
              </div>
              {activeMessageThread ? (
                <div className="conversation-view">
                  <header className="conversation-header">
                    <button className="button subtle" onClick={() => setSelectedMessageThread(null)}><ArrowLeft size={15} />All conversations</button>
                    <div className="conversation-teacher">
                      <span className="avatar">{activeMessageThread.teacher.slice(0, 1)}</span>
                      <div><h2>{activeMessageThread.teacher}</h2><p>{activeMessageThread.messages.length} {activeMessageThread.messages.length === 1 ? "message" : "messages"} in this conversation</p></div>
                    </div>
                  </header>
                  <div className="conversation-messages">
                    {activeMessageThread.messages.map(messageCard)}
                  </div>
                  <p className="subtle-copy">Showing messages found in School Canvas. Replies are sent there.</p>
                </div>
              ) : (
                <>
                  <div className="conversation-list-heading"><div><h2>Conversations</h2><p>Choose a teacher to view messages from School Canvas.</p></div><span>{filteredMessageThreads.length} {filteredMessageThreads.length === 1 ? "teacher" : "teachers"}</span></div>
                  <div className="conversation-list">{filteredMessageThreads.map((thread) => {
                    const latest = thread.messages[0];
                    return (
                      <button className="conversation-row" key={thread.key} onClick={() => setSelectedMessageThread(thread.key)}>
                        <span className="avatar">{thread.teacher.slice(0, 1)}</span>
                        <span className="conversation-row-content">
                          <span className="conversation-row-top"><strong>{thread.teacher}</strong><time>{formatDateTime(latest?.postedAt)}</time></span>
                          <span className="conversation-row-preview">{latest?.content}</span>
                          <span className="conversation-row-bottom"><span>{thread.messages.length} {thread.messages.length === 1 ? "message" : "messages"}</span><span className={`category-tag ${latest?.category.toLowerCase().replaceAll(" ", "-")}`}>{latest ? messageCategoryLabel(latest.category) : ""}</span></span>
                        </span>
                        <ChevronRight className="conversation-chevron" size={17} />
                      </button>
                    );
                  })}
                    {!filteredMessageThreads.length && <EmptyState icon={MessageSquareText} title={messages.length ? "No messages match" : "No messages yet"} detail={messages.length ? "Try another category or search term." : isExtension ? "Update from School Canvas to see your messages." : "Load a saved copy to bring messages to this device."} />}
                  </div>
                </>
              )}
            </section>
          )}

          {view === "Calendar" && (
            <CalendarView
              date={calendarDate}
              mode={calendarMode}
              selectedDay={selectedCalendarDay}
              typeFilter={calendarTypeFilter}
              eventItems={calendarEvents}
              assignments={assignments}
              setDate={setCalendarDate}
              setMode={setCalendarMode}
              setSelectedDay={setSelectedCalendarDay}
              setTypeFilter={setCalendarTypeFilter}
              onAddEvent={openEventModal}
              onToggleAssignment={toggleComplete}
              openView={setViewAndClose}
            />
          )}

          {view === "Notices" && (
            <section className="content-section notices-page">
              <div className="toolbar notices-toolbar">
                <div className="search-field"><Search size={15} /><input aria-label="Search school notices" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search notices" /></div>
                <span className="notice-count">{filteredNotices.length} {filteredNotices.length === 1 ? "notice" : "notices"}</span>
              </div>
              <div className="notice-list">
                {filteredNotices.map((item) => (
                  <article className="notice-card" key={item.id}>
                    <div className="notice-card-heading">
                      <span className="notice-type"><FileText size={15} />School notice</span>
                      <time>{formatDateTime(item.postedAt)}</time>
                    </div>
                    <h2>{item.title}</h2>
                    <p>{item.content}</p>
                    <footer className="notice-card-footer">
                      <span className={`origin-tag ${item.origin}`}>{originLabel(item.origin)}</span>
                      {item.originalUrl && <a href={item.originalUrl} target="_blank" rel="noreferrer">Open original notice <ArrowUpRight size={14} /></a>}
                    </footer>
                  </article>
                ))}
                {!filteredNotices.length && <EmptyState icon={FileText} title={announcements.length ? "No notices match" : "No school notices yet"} detail={announcements.length ? "Try a different search." : isExtension ? "Update from School Canvas to see school notices." : "Load a saved copy to bring notices to this device."} />}
              </div>
            </section>
          )}

          {view === "Study Materials" && (
            <section className="content-section">
              <div className="material-list">
                {messages.filter((item) => item.subject && item.category === "Study material" && item.sender?.toLocaleLowerCase() === item.teacher?.toLocaleLowerCase()).sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? "")).map((item) => <article className="material-card" key={item.id}><div className="material-icon"><BookOpen size={19} /></div><div><div className="material-head"><span className="subject-pill">{item.subject}</span><span className={`origin-tag ${item.origin}`}>{originLabel(item.origin)}</span></div><h3>{item.content}</h3><p>{item.teacher ?? "Teacher not identified"} · {formatDateTime(item.postedAt)}</p></div>{item.originalUrl && <a href={item.originalUrl} target="_blank" rel="noreferrer" className="icon-button" title="Open original"><ArrowUpRight size={17} /></a>}</article>)}
                {!messages.some((item) => item.subject && item.category === "Study material" && item.sender?.toLocaleLowerCase() === item.teacher?.toLocaleLowerCase()) && <EmptyState icon={BookOpen} title="No study materials yet" detail={isExtension ? "Update from School Canvas to see study materials shared by your teachers." : "Load a saved copy to bring study materials to this device."} />}
              </div>
            </section>
          )}

          {view === "Report Cards" && (
            <EmptyState icon={GraduationCap} title="Report cards aren't available yet" detail="School results will appear here when they are available from School Canvas." />
          )}

          {view === "AI Assistant" && (
            <section className="assistant-layout">
              <div className="assistant-intro"><div className="assistant-orb"><Sparkles size={23} /></div><div><h2>Ask about your schoolwork</h2><p>Get answers using the homework, messages, notices, and calendar saved in Student Hub.</p></div></div>
              <div className="local-model-panel">
                <div>
                  <strong>Your schoolwork helper</strong>
                  <p>It uses the information saved in Student Hub, so it won't make up homework or school updates. Your information stays on this device.</p>
                  {localModelState === "ready" && <small>{localModelProgress}</small>}
                  {localModelState === "loading" && <small>{localModelProgress || "Checking your schoolwork helper..."}</small>}
                  {localAssistantError && <small className="local-model-error">{localAssistantError}</small>}
                </div>
                <button className="button subtle" onClick={checkLocalAssistant} disabled={localModelState === "loading"}>
                  {localModelState === "loading"
                    ? <><LoaderCircle className="spin" size={15} /> Checking</>
                    : localModelState === "ready"
                      ? <><CheckCircle2 size={15} /> Check again</>
                      : localModelState === "error"
                        ? <><Cloud size={15} /> Try again</>
                        : <><Cloud size={15} /> Check availability</>}
                </button>
              </div>
              <div className="suggestion-row">{["What homework do I have tomorrow?", "Which assignments are overdue?", "Show Mathematics homework", "Summarise all Pooja Mam messages"].map((prompt) => <button key={prompt} onClick={() => setChatInput(prompt)}>{prompt}</button>)}</div>
              <div className="chat-log">{chat.map((item) => <div key={item.id} className="chat-turn"><div className="user-bubble">{item.question}</div><div className="assistant-bubble"><Sparkles size={15} />{item.answer}</div></div>)}{!chat.length && <div className="chat-empty"><Sparkles size={20} /><p>Ask a question to get started.</p></div>}</div>
              <form className="chat-form" onSubmit={askAssistant}><input value={chatInput} onChange={(event) => setChatInput(event.target.value)} placeholder="Ask about your assignments or messages..." /><button className="button primary" type="submit" disabled={!chatInput.trim() || assistantBusy}>{assistantBusy ? <LoaderCircle className="spin" size={16} /> : <Send size={16} />}{assistantBusy ? "Thinking" : "Ask"}</button></form>
              <p className="assistant-footnote">Answers are based on the school information available in Student Hub.</p>
            </section>
          )}

          {view === "Settings" && (
            <SettingsView
              data={data}
              syncLabel={syncLabel}
              isExtension={isExtension}
              setTheme={setTheme}
              onSync={syncNow}
              onExport={() => downloadJson(data)}
              onImport={(items) => save((current) => ({ ...current, assignments: [...items, ...current.assignments] }))}
              onRestoreBackup={(backup) => setData(backup)}
              onInterval={(hours) => {
                save((current) => ({ ...current, syncIntervalHours: hours }));
                setSyncInterval(hours).catch((error: unknown) => {
                  console.error("Could not change the update schedule.", error);
                  setSyncError("Could not change how often Student Hub updates School Canvas. Please try again.");
                });
              }}
            />
          )}
        </div>
      </main>

      <nav className="mobile-bottom-nav">
        {navigation.slice(0, 5).map(({ label, icon: Icon }) => <button key={label} className={view === label ? "active" : ""} onClick={() => setViewAndClose(label)}><Icon size={18} /><span>{label === "Dashboard" ? "Home" : label}</span></button>)}
        <button onClick={() => setMobileMenu(true)}><Menu size={18} /><span>More</span></button>
      </nav>

      {modal === "assignment" && <Modal title={editing ? "Edit homework" : "Add homework"} close={() => { setModal(null); setEditing(null); }}>
        <form className="form-grid" onSubmit={submitAssignment}>
          <label>Subject<input id="assignment-subject" name="subject" required defaultValue={editing?.subject} placeholder="e.g. Mathematics" /></label>
          <label>Assignment title<input id="assignment-title" name="title" required defaultValue={editing?.title} placeholder="What needs to be done?" /></label>
          <label className="full">Description<textarea id="assignment-description" name="description" rows={3} defaultValue={editing?.description} placeholder="Full assignment details" /></label>
          <label>Due date<input id="assignment-due" name="dueDate" type="date" required defaultValue={editing?.dueDate} /></label>
          <label>Teacher (optional)<input name="teacher" defaultValue={editing?.teacher} /></label>
          <label>Materials (comma separated)<input name="materials" defaultValue={editing?.materials.join(", ")} placeholder="Notebook, chart paper" /></label>
          <label>Reminder time (optional)<input name="reminderAt" type="datetime-local" defaultValue={editing?.reminderAt} /><small>Reminders appear while Student Hub is open.</small></label>
          <label className="full">Submission instructions<textarea name="instructions" rows={2} defaultValue={editing?.instructions} /></label>
          <label className="full">Original link (optional)<input name="originalUrl" type="url" defaultValue={editing?.originalUrl} placeholder="https://student.schoolcanvas.com/..." /></label>
          <div className="form-actions"><button type="button" className="button subtle" onClick={() => setModal(null)}>Cancel</button><button type="submit" className="button primary">{editing ? "Save changes" : "Add homework"}</button></div>
        </form>
      </Modal>}
      {modal === "event" && <Modal title="Add calendar event" close={() => setModal(null)}><form className="form-grid" onSubmit={submitEvent}><label className="full">Event title<input name="title" required placeholder="e.g. Reading time" /></label><label className="full">Date<input name="date" type="date" required defaultValue={eventDraftDate} /></label><div className="form-actions"><button className="button subtle" type="button" onClick={() => setModal(null)}>Cancel</button><button className="button primary" type="submit">Add event</button></div></form></Modal>}
    </div>
  );
}

function viewDescription(view: View) {
  const descriptions: Record<View, string> = {
    Dashboard: "Your schoolwork, thoughtfully organized.",
    Homework: "Keep track of every assignment and deadline.",
    Calendar: "See school deadlines and personal plans together.",
    Messages: "Teacher messages and their useful takeaways.",
    Notices: "Official school notices, separate from teacher conversations.",
    "Study Materials": "Find resources shared by your teachers.",
    "Report Cards": "See your latest school results.",
    "AI Assistant": "Get answers based on your saved school information.",
    Settings: "Manage your information, theme, and update preferences.",
  };
  return descriptions[view];
}

function DashboardView({
  studentName,
  assignments,
  messages,
  calendarEvents,
  progress,
  dueToday,
  overdue,
  hasCanvasSync,
  openView,
  renderMessage,
  onAdd,
}: {
  studentName?: string;
  assignments: Assignment[];
  messages: TeacherMessage[];
  calendarEvents: DerivedCalendarEvent[];
  progress: number;
  dueToday: Assignment[];
  overdue: Assignment[];
  hasCanvasSync: boolean;
  openView: (view: View) => void;
  renderMessage: (item: TeacherMessage) => JSX.Element;
  onAdd: () => void;
}) {
  const next = assignments
    .filter((item) => item.status !== "completed" && item.dueDate >= todayISO())
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .slice(0, 3);
  const studyBrief = buildUpcomingStudyBrief(assignments, messages, new Date(), hasCanvasSync);
  const completed = assignments.filter((item) => item.status === "completed").length;

  return (
    <>
      <section className="welcome-panel">
        <div className="welcome-copy"><span className="welcome-kicker">YOUR ACADEMIC OVERVIEW</span><h2>{studentName ? `Welcome back, ${studentName}.` : "A little progress goes a long way."}</h2><p>Keep your tasks close, your plans clear, and your focus on what matters.</p><button className="button light-button" onClick={() => openView("Homework")}>View homework <ArrowUpRight size={16} /></button></div>
        <div className="welcome-art" aria-hidden="true"><div className="orbit orbit-one"></div><div className="orbit orbit-two"></div><div className="art-book"><BookOpen size={48} /></div><Sparkles className="art-sparkle sparkle-one" size={18} /><Sparkles className="art-sparkle sparkle-two" size={13} /></div>
        <div className="progress-panel"><div className="progress-ring large" style={{ "--progress": `${progress}%` } as React.CSSProperties}><span>{progress}%</span></div><div><strong>Your progress</strong><small>{completed} of {assignments.length} tasks completed</small></div></div>
      </section>
      <section className="panel study-brief">
        <div className="study-brief-heading">
          <span className="study-brief-icon"><Sparkles size={16} /></span>
          <div><h2>Your 3-line study brief</h2><p>{hasCanvasSync ? "Updated from School Canvas · upcoming exams and assessments come first" : "Based on homework and teacher messages saved on this device"}</p></div>
        </div>
        <ol>{studyBrief.map((line) => <li key={line.label}><strong>{line.label}</strong><span>{line.text}</span></li>)}</ol>
      </section>
      <section className="metric-grid">
        <MetricCard label="Due today" value={dueToday.length} note={dueToday.length ? "Keep these on your radar" : "Nothing due today"} icon={CalendarDays} tone="blue" onClick={() => openView("Homework")} />
        <MetricCard label="Overdue" value={overdue.length} note={overdue.length ? "A good place to start" : "You're all caught up"} icon={AlarmClock} tone="rose" onClick={() => openView("Homework")} />
        <MetricCard label="Open tasks" value={assignments.filter((item) => item.status === "pending").length} note="Across all subjects" icon={ClipboardList} tone="violet" onClick={() => openView("Homework")} />
        <MetricCard label="Teacher messages" value={messages.length} note="Available in your inbox" icon={MessageSquareText} tone="mint" onClick={() => openView("Messages")} />
      </section>
      <div className="dashboard-columns">
        <section className="panel upcoming-panel"><PanelHeader title="Coming up" subtitle="Your next deadlines" action="All homework" onAction={() => openView("Homework")} />{next.length ? <div className="compact-assignment-list">{next.map((item) => <div className="compact-assignment" key={item.id}><div className={`due-date-box ${priority(item)}`}><strong>{new Date(`${item.dueDate}T00:00:00`).getDate()}</strong><small>{new Date(`${item.dueDate}T00:00:00`).toLocaleDateString("en", { month: "short" })}</small></div><div className="compact-assignment-copy"><span>{item.subject}</span><strong>{item.title}</strong></div><span className={`priority-tag ${priority(item)}`}>{priority(item) === "today" ? "Today" : priority(item) === "tomorrow" ? "Tomorrow" : "Upcoming"}</span></div>)}</div> : <EmptyState icon={CalendarDays} title="No upcoming deadlines" detail="Add homework to plan your week." action="Add homework" onAction={onAdd} />}</section>
        <section className="panel week-panel"><PanelHeader title="Your week" subtitle="A quick look at your workload" /><div className="week-visual">{Array.from({ length: 7 }, (_, index) => { const date = new Date(); date.setDate(date.getDate() - date.getDay() + index); const isoDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);         const count = calendarEvents.filter((item) => item.date === isoDate && !item.completed && item.source !== "attendance").length; return <div className={`week-day ${isoDate === todayISO() ? "current" : ""}`} key={isoDate}><span>{date.toLocaleDateString("en", { weekday: "short" })}</span><div className="week-bar-track"><div style={{ height: `${count ? Math.min(100, 25 + count * 30) : 5}%` }} className={count ? "has-task" : ""} /></div><strong>{date.getDate()}</strong><small>{count ? `${count} item${count > 1 ? "s" : ""}` : "Free"}</small></div>; })}</div><div className="week-legend"><span><i className="legend-dot due-dot" />Scheduled</span><span><i className="legend-dot free-dot" />Free day</span></div></section>
      </div>
      <section className="panel dashboard-message-panel"><PanelHeader title="Recent messages" subtitle="The latest from your teachers" action="Open inbox" onAction={() => openView("Messages")} />{messages.length ? <div className="message-list compact-messages">{[...messages].sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? "")).slice(0, 2).map(renderMessage)}</div> : <EmptyState icon={MessageSquareText} title="No messages yet" detail={hasCanvasSync ? "Update from School Canvas to see your teacher messages." : "Load a saved copy to bring messages to this device."} />}</section>
      <div className="quick-links"><strong>Quick access</strong>{(["Homework", "Messages", "Notices", "Study Materials"] as View[]).map((item) => <button key={item} onClick={() => openView(item)}>{item}<ArrowUpRight size={15} /></button>)}</div>
    </>
  );
}

function MetricCard({ label, value, note, icon: Icon, tone, onClick }: { label: string; value: number; note: string; icon: LucideIcon; tone: string; onClick: () => void }) {
  return <button className="metric-card" onClick={onClick}><span className={`metric-icon ${tone}`}><Icon size={18} /></span><span className="metric-label">{label}</span><strong>{value}</strong><small>{note}</small></button>;
}

function MiniMetric({ label, value, tone }: { label: string; value: number; tone: string }) {
  return <div className="mini-metric"><span className={`metric-dot ${tone}`} /><div><strong>{value}</strong><small>{label}</small></div></div>;
}

function PanelHeader({ title, subtitle, action, onAction }: { title: string; subtitle: string; action?: string; onAction?: () => void }) {
  return <div className="panel-header"><div><h2>{title}</h2><p>{subtitle}</p></div>{action && onAction && <button className="text-button" onClick={onAction}>{action}<ArrowUpRight size={14} /></button>}</div>;
}

function EmptyState({ icon: Icon, title, detail, action, onAction }: { icon: LucideIcon; title: string; detail: string; action?: string; onAction?: () => void }) {
  return <div className="empty-state"><div className="empty-icon"><Icon size={21} /></div><h3>{title}</h3><p>{detail}</p>{action && onAction && <button className="button subtle" onClick={onAction}><Plus size={15} />{action}</button>}</div>;
}

function CalendarView({
  date,
  mode,
  selectedDay,
  typeFilter,
  eventItems,
  assignments,
  setDate,
  setMode,
  setSelectedDay,
  setTypeFilter,
  onAddEvent,
  onToggleAssignment,
  openView,
}: {
  date: Date;
  mode: "Month" | "Week" | "Day";
  selectedDay: string;
  typeFilter: "All" | CalendarEventType;
  eventItems: DerivedCalendarEvent[];
  assignments: Assignment[];
  setDate: (date: Date) => void;
  setMode: (mode: "Month" | "Week" | "Day") => void;
  setSelectedDay: (iso: string) => void;
  setTypeFilter: (filter: "All" | CalendarEventType) => void;
  onAddEvent: (dateIso?: string) => void;
  onToggleAssignment: (assignment: Assignment) => void;
  openView: (view: View) => void;
}) {
  const [expandedUpdateMessageId, setExpandedUpdateMessageId] = useState<string | null>(null);
  const year = date.getFullYear();
  const month = date.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthStart = new Date(year, month, 1).getDay();
  const totalMonthCells = Math.ceil((monthStart + daysInMonth) / 7) * 7;
  const toISO = (value: Date) =>
    new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const move = (offset: number) => {
    const next = new Date(date);
    if (mode === "Month") next.setMonth(next.getMonth() + offset);
    else next.setDate(next.getDate() + offset * (mode === "Week" ? 7 : 1));
    setDate(next);
    if (mode === "Day") setSelectedDay(toISO(next));
  };

  const filteredEvents = typeFilter === "All"
    ? eventItems
    : eventItems.filter((item) => item.type === typeFilter);

  const calendarDays: Array<{ date: Date; outside: boolean }> = mode === "Month"
    ? Array.from({ length: totalMonthCells }, (_, index) => {
        const current = new Date(year, month, index - monthStart + 1);
        return { date: current, outside: current.getMonth() !== month };
      })
    : (() => {
        const first = new Date(date);
        if (mode === "Week") first.setDate(date.getDate() - date.getDay());
        return Array.from({ length: mode === "Week" ? 7 : 1 }, (_, index) => {
          const current = new Date(first);
          current.setDate(first.getDate() + index);
          return { date: current, outside: false };
        });
      })();

  const weekdays = mode === "Day"
    ? [date.toLocaleDateString("en", { weekday: "long" })]
    : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const heading = mode === "Month"
    ? date.toLocaleDateString("en", { month: "long", year: "numeric" })
    : mode === "Week"
      ? `Week of ${new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(calendarDays[0]?.date ?? date)}`
      : date.toLocaleDateString("en", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

  const selectedDayEvents = filteredEvents.filter((item) => item.date === selectedDay);
  const filterTabs: Array<"All" | CalendarEventType> = ["All", "Homework", "Exam", "Project", "Holiday", "Vacation", "Attendance", "Announcement", "Personal"];
  const calendarTypeLabel = (type: "All" | CalendarEventType) => type === "Announcement" ? "Notices" : type;
  const eventClassName = (item: DerivedCalendarEvent) =>
    item.source === "attendance"
      ? `attendance ${item.attendanceStatus?.toLowerCase() ?? ""}`
      : item.type.toLowerCase().replaceAll(" ", "-");
  const now = new Date();
  const monthWindow = Array.from({ length: 5 }, (_, index) => {
    const offset = index - 2;
    const monthDate = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const monthKey = `${monthDate.getFullYear()}-${String(monthDate.getMonth() + 1).padStart(2, "0")}`;
    const count = filteredEvents.filter((item) => item.date.startsWith(monthKey)).length;
    return {
      offset,
      date: monthDate,
      monthKey,
      count,
      label: monthDate.toLocaleDateString("en", { month: "short", year: "numeric" }),
      isActive: date.getFullYear() === monthDate.getFullYear() && date.getMonth() === monthDate.getMonth(),
    };
  });

  const selectMonthFromWindow = (monthDate: Date, monthKey: string) => {
    setDate(monthDate);
    if (monthKey === todayISO().slice(0, 7)) {
      setSelectedDay(todayISO());
      return;
    }
    const firstMatch = filteredEvents.find((item) => item.date.startsWith(monthKey));
    setSelectedDay(firstMatch?.date ?? `${monthKey}-01`);
  };

  return (
    <section className="calendar-layout">
      <div className="calendar-panel panel">
        <div className="calendar-toolbar">
          <div className="calendar-title">
            <div className="calendar-switch">
              <button className="icon-button" onClick={() => move(-1)} aria-label="Previous"><ChevronLeft size={17} /></button>
              <button className="icon-button" onClick={() => move(1)} aria-label="Next"><ChevronRight size={17} /></button>
            </div>
            <h2>{heading}</h2>
            <button className="text-button" onClick={() => { const current = new Date(); setDate(current); setSelectedDay(todayISO()); }}>Today</button>
          </div>
          <div className="calendar-toolbar-controls">
            <div className="segmented compact">
              {(["Month", "Week", "Day"] as const).map((item) =>
                <button key={item} className={mode === item ? "selected" : ""} onClick={() => setMode(item)}>{item}</button>,
              )}
            </div>
          </div>
        </div>
        <div className="calendar-month-strip" aria-label="Quick month switcher">
          {monthWindow.map((item) => (
            <button
              key={item.monthKey}
              type="button"
              className={`month-pill ${item.isActive ? "selected" : ""}`}
              onClick={() => selectMonthFromWindow(item.date, item.monthKey)}
            >
              <span>{item.label}</span>
              <small>{item.count}</small>
            </button>
          ))}
        </div>
        <div className="calendar-filter-bar">
          <div className="segmented compact">
            {filterTabs.map((tab) => {
              const count = tab === "All" ? eventItems.length : eventItems.filter((item) => item.type === tab).length;
              return (
                <button key={tab} className={typeFilter === tab ? "selected" : ""} onClick={() => setTypeFilter(tab)}>
                  {calendarTypeLabel(tab)} ({count})
                </button>
              );
            })}
          </div>
        </div>
        <div className="calendar-grid">
          <div className={`weekday-row ${mode.toLowerCase()}`}>
            {weekdays.map((day) => <span key={day}>{day}</span>)}
          </div>
          <div className={`date-grid ${mode.toLowerCase()}`}>
            {calendarDays.map(({ date: day, outside }) => {
              const iso = toISO(day);
              const matches = filteredEvents.filter((item) => item.date === iso);
              const isSelected = iso === selectedDay;
              const isToday = iso === todayISO();
              const maxVisible = mode === "Month" ? 3 : matches.length;
              const attendance = eventItems.find((item) =>
                item.source === "attendance" && item.date === iso,
              );
              const attendanceStatus = attendance?.attendanceStatus ??
                (attendance?.title === "Present" || attendance?.title === "Absent"
                  ? attendance.title
                  : undefined);
              return (
                <div
                  key={iso}
                  role="button"
                  tabIndex={0}
                  className={`calendar-cell ${outside ? "outside" : ""} ${isToday ? "is-today" : ""} ${isSelected ? "is-selected" : ""}`}
                  onClick={() => setSelectedDay(iso)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setSelectedDay(iso);
                    }
                  }}
                >
                  <div className="calendar-cell-top">
                    <span className="day-number">{day.getDate()}</span>
                    {attendanceStatus && (
                      <span
                        className={`attendance-day-marker ${attendanceStatus.toLowerCase()}`}
                        title={attendanceStatus}
                        aria-label={attendanceStatus}
                      >
                        {attendanceStatus === "Present" ? "P" : "A"}
                      </span>
                    )}
                    {matches.length > 0 && <span className="cell-count">{matches.length}</span>}
                  </div>
                  <div className="cell-events">
                    {matches.slice(0, maxVisible).map((item) => (
                      <div key={item.id} className={`calendar-event ${eventClassName(item)} ${item.completed ? "is-complete" : ""}`} title={item.title}>
                        <span className="calendar-event-title">{item.title}</span>
                        {mode !== "Month" && item.details && item.details !== item.title && (
                          <small className="calendar-event-detail">{item.details}</small>
                        )}
                      </div>
                    ))}
                    {matches.length > maxVisible && <small>+{matches.length - maxVisible} more</small>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <aside className="calendar-aside panel">
        <div className="agenda-header">
          <div>
            <span className="eyebrow">SELECTED DAY</span>
            <h3>{new Date(`${selectedDay}T00:00:00`).toLocaleDateString("en", { weekday: "long", day: "numeric", month: "short", year: "numeric" })}</h3>
          </div>
          <button className="button subtle" onClick={() => onAddEvent(selectedDay)}><Plus size={14} /> Add</button>
        </div>
        {selectedDayEvents.length ? (
          <div className="agenda-list">
            {selectedDayEvents.map((item) => {
              const linkedAssignment = item.assignmentId
                ? assignments.find((assignment) => assignment.id === item.assignmentId)
                : undefined;
              return (
                <article className="agenda-card" key={item.id}>
                  <div className="agenda-card-top">
                    <span className={`calendar-event ${eventClassName(item)}`}>{item.source === "attendance" ? "Attendance" : calendarTypeLabel(item.type)}</span>
                    {item.updatedFromPrevious && <span className="updated-badge">Updated date</span>}
                  </div>
                  <strong className={item.completed ? "struck" : ""}>{item.title}</strong>
                  {item.details && item.details !== item.title && <p>{item.details}</p>}
                  {item.updateMessage && (
                    <>
                      <button
                        type="button"
                        className="text-button"
                        aria-expanded={expandedUpdateMessageId === item.id}
                        onClick={() => setExpandedUpdateMessageId((current) =>
                          current === item.id ? null : item.id,
                        )}
                      >
                        {expandedUpdateMessageId === item.id ? "Hide update message" : "Show update message"}
                      </button>
                      {expandedUpdateMessageId === item.id && (
                        <div className="calendar-update-message">
                          {item.updateMessage.teacher && <strong>From {item.updateMessage.teacher}</strong>}
                          <p>{item.updateMessage.content}</p>
                        </div>
                      )}
                    </>
                  )}
                  <div className="agenda-card-footer">
                    <span className="agenda-source">{item.sourceLabel}</span>
                    {linkedAssignment && (
                      <button className="text-button" onClick={() => onToggleAssignment(linkedAssignment)}>
                        {linkedAssignment.status === "completed" ? "Mark pending" : "Mark done"}
                      </button>
                    )}
                    {item.source === "message" && (
                      <button className="text-button" onClick={() => openView("Messages")}>View message</button>
                    )}
                    {item.source === "announcement" && (
                      <button className="text-button" onClick={() => openView("Notices")}>View notice</button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="agenda-empty">
            <p>Nothing scheduled on this date{typeFilter !== "All" ? ` under ${calendarTypeLabel(typeFilter)}` : ""}.</p>
            <button className="button subtle" onClick={() => onAddEvent(selectedDay)}><Plus size={14} /> Add event</button>
          </div>
        )}
        <div className="calendar-aside-divider" />
        <h4>Event types</h4>
        <div className="calendar-legend">
          <span><i className="legend-dot due-dot" />Homework</span>
          <span><i className="legend-dot exam-dot" />Exams</span>
          <span><i className="legend-dot project-dot" />Projects</span>
          <span><i className="legend-dot holiday-dot" />Holidays</span>
          <span><i className="legend-dot vacation-dot" />Vacations</span>
          <span><i className="legend-dot notice-dot" />Notices</span>
          <span><i className="legend-dot present-dot" />Present (P)</span>
          <span><i className="legend-dot absent-dot" />Absent (A)</span>
          <span><i className="legend-dot personal-dot" />Personal</span>
        </div>
        <div className="calendar-aside-note">
          <CalendarDays size={17} />
          <p>Homeworks, exams, and notices are read from Homework, teacher messages, and Notice Board. Newer notices or messages automatically update matching dates. {eventItems.some((item) => item.source === "attendance")
            ? "Present (P) and absent (A) marks come from the School Canvas Attendance Report. Select a marked date to see its status."
            : "No attendance marks have been added yet. Open the School Canvas Attendance Report, then update Student Hub to add Present (P) and Absent (A) marks to the calendar."}</p>
        </div>
      </aside>
    </section>
  );
}

function SettingsView({
  data,
  syncLabel,
  isExtension,
  setTheme,
  onSync,
  onExport,
  onImport,
  onRestoreBackup,
  onInterval,
}: {
  data: HubData;
  syncLabel: string;
  isExtension: boolean;
  setTheme: (theme: "light" | "dark") => void;
  onSync: () => void;
  onExport: () => void;
  onImport: (items: Assignment[]) => void;
  onRestoreBackup: (data: HubData) => void;
  onInterval: (hours: number) => void;
}) {
  const [importError, setImportError] = useState("");
  function importFile(file?: File) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed: unknown = JSON.parse(String(reader.result));
        if (isHubDataBackup(parsed)) {
          if (!window.confirm("Restore this saved copy and replace the information currently in Student Hub?")) return;
          onRestoreBackup(parsed);
          setImportError("");
          return;
        }
        if (!Array.isArray(parsed)) throw new Error("Choose a Student Hub copy or a homework file.");
        const items = parsed.map((item: unknown, index: number) => {
          if (!item || typeof item !== "object" || typeof (item as Record<string, unknown>).subject !== "string" || typeof (item as Record<string, unknown>).title !== "string" || typeof (item as Record<string, unknown>).dueDate !== "string") {
            throw new Error(`Homework item ${index + 1} needs a subject, title, and due date.`);
          }
          const record = item as Record<string, unknown>;
          return {
            id: id("imported"),
            subject: record.subject as string,
            title: record.title as string,
            description: typeof record.description === "string" ? record.description : "",
            dueDate: record.dueDate as string,
            materials: Array.isArray(record.materials) ? record.materials.filter((entry: unknown): entry is string => typeof entry === "string") : [],
            instructions: typeof record.instructions === "string" ? record.instructions : "",
            status: "pending" as const,
            origin: "manual" as const,
          };
        });
        onImport(items);
        setImportError("");
      } catch (error) {
        console.error("Could not restore the selected file.", error);
        setImportError("This file couldn't be opened. Choose a saved Student Hub copy or a homework file with a subject, title, and due date.");
      }
    };
    reader.readAsText(file);
  }
  return <section className="settings-layout">
    <div className="settings-section panel"><div className="settings-heading"><div className="settings-icon"><Cloud size={18} /></div><div><h2>School Canvas updates</h2><p>Student Hub never asks for or saves your School Canvas password.</p></div></div>{isExtension ? <><div className="setting-row"><div><strong>Last updated</strong><small>{syncLabel}{data.syncStatus?.completedAt ? ` · ${new Date(data.syncStatus.completedAt).toLocaleString()}` : ""}</small></div><button className="button primary" onClick={onSync}><Cloud size={15} /> Update now</button></div><div className="setting-row"><div><strong>Automatic updates</strong><small>Student Hub updates while your browser is open and you're signed in to School Canvas.</small></div><select value={data.syncIntervalHours} onChange={(event) => onInterval(Number(event.target.value))}><option value={1}>Every hour</option><option value={6}>Every 6 hours</option><option value={12}>Every 12 hours</option><option value={24}>Daily</option></select></div><div className="settings-callout"><CircleHelp size={16} /><span>Student Hub gets information from the School Canvas pages you can see. Safari may limit automatic updates.</span></div></> : <div className="settings-callout"><CircleHelp size={16} /><span>To update School Canvas, open Student Hub from its browser button while you're signed in.</span></div>}</div>
    <div className="settings-section panel"><div className="settings-heading"><div className="settings-icon"><Sun size={18} /></div><div><h2>Appearance</h2><p>Choose your preferred reading theme.</p></div></div><div className="theme-choices"><button className={data.theme === "light" ? "chosen" : ""} onClick={() => setTheme("light")}><Sun size={17} />Light</button><button className={data.theme === "dark" ? "chosen" : ""} onClick={() => setTheme("dark")}><Moon size={17} />Dark</button></div></div>
    <div className="settings-section panel"><div className="settings-heading"><div className="settings-icon"><Upload size={18} /></div><div><h2>Save or move your information</h2><p>Your information stays on this device. Save a copy if you want to move it to another device.</p></div></div><div className="setting-actions"><button className="button subtle" onClick={onExport}><Upload size={15} />Save a copy</button><label className="button subtle file-button"><Plus size={15} />Restore a copy or homework<input type="file" accept="application/json,.json" onChange={(event) => importFile(event.target.files?.[0])} /></label></div>{importError && <p className="field-error">{importError}</p>}<p className="json-hint">Homework files need a subject, title, and due date. A saved copy brings back all your Student Hub information.</p></div>
  </section>;
}

function isHubDataBackup(value: unknown): value is HubData {
  if (!value || typeof value !== "object") return false;
  const backup = value as Record<string, unknown>;
  const hasStringFields = (item: unknown, fields: string[]) =>
    Boolean(item && typeof item === "object" && fields.every((field) =>
      typeof (item as Record<string, unknown>)[field] === "string",
    ));
  return Array.isArray(backup.assignments) &&
    backup.assignments.every((item) => hasStringFields(item, ["id", "subject", "title", "dueDate"])) &&
    Array.isArray(backup.messages) &&
    backup.messages.every((item) => hasStringFields(item, ["id", "content", "category", "origin"])) &&
    Array.isArray(backup.announcements) &&
    backup.announcements.every((item) => hasStringFields(item, ["id", "title", "content", "origin"])) &&
    Array.isArray(backup.events) &&
    backup.events.every((item) => hasStringFields(item, ["id", "title", "date", "category"])) &&
    Array.isArray(backup.captures) &&
    typeof backup.syncIntervalHours === "number" &&
    (backup.theme === "light" || backup.theme === "dark");
}

function Modal({ title, children, close }: { title: string; children: React.ReactNode; close: () => void }) {
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><header><h2 id="modal-title">{title}</h2><button className="icon-button" onClick={close} aria-label="Close"><X size={18} /></button></header>{children}</section></div>;
}

function downloadJson(data: HubData) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "student-hub-backup.json";
  anchor.click();
  URL.revokeObjectURL(url);
}

export default App;

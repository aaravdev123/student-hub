"""Constrained question parsing and deterministic Student Hub record queries."""

import json
import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Sequence, Tuple

INTENTS = (
    "homework",
    "homework_and_notices",
    "teacher_messages",
    "messages_and_notices",
    "announcements",
    "calendar",
    "projects",
    "important_instructions",
    "school_schedule",
    "report_card",
    "unsupported",
    "clarify",
)
TIME_RANGES = (
    "none",
    "today",
    "tomorrow",
    "this_week",
    "upcoming",
    "current_term",
    "overdue",
    "all",
)
STATUSES = ("pending", "completed", "all")
CATEGORIES = (
    "Homework",
    "Exam",
    "Project",
    "Study material",
    "Announcement",
    "Schedule change",
    "General",
)
RESPONSE_STYLES = ("list", "summary", "count")

QUERY_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "intent": {"type": "string", "enum": list(INTENTS)},
        "time_range": {"type": "string", "enum": list(TIME_RANGES)},
        "status": {"type": ["string", "null"], "enum": [*STATUSES, None]},
        "subject": {"type": ["string", "null"]},
        "teacher": {"type": ["string", "null"]},
        "category": {"type": ["string", "null"], "enum": [*CATEGORIES, None]},
        "read_state": {
            "type": ["string", "null"],
            "enum": ["read", "unread", "all", None],
        },
        "keywords": {"type": "array", "items": {"type": "string"}},
        "response_style": {"type": "string", "enum": list(RESPONSE_STYLES)},
        "clarification": {"type": ["string", "null"]},
    },
    "required": [
        "intent",
        "time_range",
        "status",
        "subject",
        "teacher",
        "category",
        "read_state",
        "keywords",
        "response_style",
        "clarification",
    ],
}

_GRAMMAR: Optional[Any] = None
_HONORIFICS = {
    "all", "every", "the", "of", "my", "teacher", "teachers",
    "mam", "maam", "madam", "sir", "mr", "mrs", "ms", "miss", "dr",
}
_SUBJECT_TOKEN_ALIASES = {
    "math": ("mathematics",),
    "maths": ("mathematics",),
    "calc": ("calculus",),
    "stats": ("statistics",),
    "bio": ("biology",),
    "chem": ("chemistry",),
    "orgo": ("organic", "chemistry"),
    "phys": ("physics",),
    "cs": ("computer", "science"),
    "compsci": ("computer", "science"),
    "dsa": ("data", "structures", "algorithms"),
    "dbms": ("database", "management", "systems"),
    "os": ("operating", "systems"),
    "ai": ("artificial", "intelligence", "machine", "learning"),
    "ml": ("artificial", "intelligence", "machine", "learning"),
    "eng": ("english",),
    "lit": ("literature",),
    "hist": ("history",),
    "geo": ("geography",),
    "sst": ("social", "studies"),
    "psych": ("psychology",),
    "soc": ("sociology",),
    "socio": ("sociology",),
    "polsci": ("political", "science"),
    "polisci": ("political", "science"),
    "econ": ("economics",),
    "acct": ("accounting",),
    "acc": ("accounting",),
    "mgmt": ("management",),
    "evs": ("environmental", "studies"),
    "pe": ("physical", "education"),
    "pt": ("physical", "education"),
    "engg": ("engineering",),
    "mech": ("mechanical", "engineering"),
    "ece": ("electronics", "communication", "engineering"),
    "cse": ("computer", "science", "engineering"),
}


class QueryParseError(ValueError):
    """Raised when a model response cannot be validated as a query."""


def validate_query_spec(value: Any) -> Dict[str, Any]:
    """Validate the parsed query strictly and reject unknown or mistyped fields."""
    if not isinstance(value, dict) or set(value) != set(QUERY_SCHEMA["required"]):
        raise QueryParseError("The query parser returned an invalid field set.")

    if value["intent"] not in INTENTS:
        raise QueryParseError("The query parser returned an unsupported intent value.")
    if value["time_range"] not in TIME_RANGES:
        raise QueryParseError("The query parser returned an invalid time range.")
    if value["status"] is not None and value["status"] not in STATUSES:
        raise QueryParseError("The query parser returned an invalid assignment status.")
    if value["category"] is not None and value["category"] not in CATEGORIES:
        raise QueryParseError("The query parser returned an invalid message category.")
    if value["read_state"] is not None and value["read_state"] not in ("read", "unread", "all"):
        raise QueryParseError("The query parser returned an invalid message read state.")
    if value["response_style"] not in RESPONSE_STYLES:
        raise QueryParseError("The query parser returned an invalid response style.")

    for field in ("subject", "teacher", "clarification"):
        field_value = value[field]
        if field_value is not None and (
            not isinstance(field_value, str) or len(field_value) > 120
        ):
            raise QueryParseError("The query parser returned an invalid {}.".format(field))
        if isinstance(field_value, str) and not field_value.strip():
            value[field] = None

    keywords = value["keywords"]
    if (
        not isinstance(keywords, list)
        or len(keywords) > 8
        or any(not isinstance(keyword, str) or not keyword.strip() or len(keyword) > 80 for keyword in keywords)
    ):
        raise QueryParseError("The query parser returned invalid search terms.")

    if value["intent"] == "clarify" and not value["clarification"]:
        raise QueryParseError("The query parser requested clarification without a question.")
    if value["intent"] != "clarify" and value["clarification"] is not None:
        raise QueryParseError("The query parser returned an unexpected clarification.")

    return {
        "intent": value["intent"],
        "time_range": value["time_range"],
        "status": value["status"],
        "subject": value["subject"].strip() if value["subject"] else None,
        "teacher": value["teacher"].strip() if value["teacher"] else None,
        "category": value["category"],
        "read_state": value["read_state"],
        "keywords": [keyword.strip() for keyword in keywords],
        "response_style": value["response_style"],
        "clarification": value["clarification"].strip() if value["clarification"] else None,
    }


def _query_grammar() -> Any:
    global _GRAMMAR
    if _GRAMMAR is None:
        try:
            from llama_cpp import LlamaGrammar
        except ImportError as error:
            raise RuntimeError(
                "Install the local assistant dependencies with "
                "`python -m pip install -r student_notice_assistant/requirements.txt`."
            ) from error
        _GRAMMAR = LlamaGrammar.from_json_schema(
            json.dumps(QUERY_SCHEMA),
            verbose=False,
        )
    return _GRAMMAR


def _subject_tokens(value: str) -> List[str]:
    tokens = _tokens(value)
    normalized = []
    for token in tokens:
        for replacement in _SUBJECT_TOKEN_ALIASES.get(token, (token,)):
            if replacement not in normalized:
                normalized.append(replacement)
    if "social" in normalized and "science" in normalized:
        normalized[normalized.index("science")] = "studies"
    return normalized


def _new_query(intent: str, **updates: Any) -> Dict[str, Any]:
    query = {
        "intent": intent,
        "time_range": "all",
        "status": None,
        "subject": None,
        "teacher": None,
        "category": None,
        "read_state": None,
        "keywords": [],
        "response_style": "list",
        "clarification": None,
    }
    query.update(updates)
    return query


def _subjects_in_question(
    question: str,
    available_subjects: Optional[Sequence[str]],
) -> List[str]:
    question_tokens = set(_subject_tokens(question))
    matches = [
        subject for subject in set(available_subjects or [])
        if set(_subject_tokens(subject))
        and set(_subject_tokens(subject)).issubset(question_tokens)
    ]
    if not matches:
        return []
    longest = max(len(_subject_tokens(subject)) for subject in matches)
    best = [
        subject for subject in matches
        if len(_subject_tokens(subject)) == longest
    ]
    distinct: Dict[Tuple[str, ...], str] = {}
    for subject in best:
        signature = tuple(_subject_tokens(subject))
        existing = distinct.get(signature)
        if existing is None or len(subject) > len(existing):
            distinct[signature] = subject
    return sorted(distinct.values())


def _teachers_in_question(
    question: str,
    available_teachers: Optional[Sequence[str]],
) -> List[str]:
    question_tokens = set(_tokens(question))
    candidates = {
        teacher for teacher in (available_teachers or [])
        if set(_tokens(teacher)) & question_tokens
    }
    fully_named = [
        teacher for teacher in candidates
        if set(_tokens(teacher)).issubset(question_tokens)
    ]
    return sorted(fully_named or candidates)


def _deterministic_query(
    question: str,
    context: Sequence[Dict[str, Any]],
    available_subjects: Optional[Sequence[str]],
    available_teachers: Optional[Sequence[str]],
) -> Optional[Dict[str, Any]]:
    """Handle common Student Hub questions without relying on model classification."""
    normalized = question.casefold()
    normalized = re.sub(r"\bhw\b", "homework", normalized)
    normalized = re.sub(r"\bws\b", "worksheet", normalized)
    subject_matches = _subjects_in_question(question, available_subjects)
    subject = subject_matches[0] if len(subject_matches) == 1 else None
    teachers = _teachers_in_question(question, available_teachers)
    summary = bool(re.search(r"\b(?:summari[sz]e|summary|recap|overview)\b", normalized))

    if re.search(r"\b(?:write|draft|compose)\b.*\b(?:essay|story|poem|joke)\b", normalized):
        return _new_query("unsupported")
    if re.search(r"\b(?:next class|class timetable|timetable|class schedule)\b", normalized):
        return _new_query("school_schedule")
    if re.search(r"\b(?:did i pass|pass(?:ed)? the exam|report card|my grades)\b", normalized):
        return _new_query("report_card")

    if len(subject_matches) > 1:
        return _new_query(
            "clarify",
            clarification="Which subject do you mean: {}?".format(
                ", ".join(subject_matches)
            ),
        )

    if (
        re.search(r"\b(?:homework|assignments?|tasks?|deadlines?|worksheets?)\b", normalized)
        and re.search(r"\b(?:announcement|announcements|notice|notices)\b", normalized)
    ):
        status = (
            "completed" if re.search(r"\b(?:completed|finished|done)\b", normalized)
            else "all" if re.search(r"\ball\b", normalized)
            else "pending"
        )
        return _new_query(
            "homework_and_notices",
            time_range=_time_range_in_question(normalized),
            status=status,
            subject=subject,
            keywords=["worksheet"] if re.search(r"\bworksheets?\b", normalized) else [],
            response_style="count" if re.search(r"\bhow many\b", normalized) else "list",
        )

    if (
        re.search(r"\b(?:msgs?|messages?|inbox|teacher)\b", normalized)
        and re.search(r"\b(?:announcement|announcements|notice|notices)\b", normalized)
    ):
        if len(teachers) > 1:
            return _new_query(
                "clarify",
                clarification="Which teacher do you mean: {}?".format(", ".join(teachers)),
            )
        category = _category_in_question(normalized)
        return _new_query(
            "messages_and_notices",
            time_range=_time_range_in_question(normalized),
            subject=subject,
            teacher=teachers[0] if len(teachers) == 1 else None,
            category=None if category == "Announcement" else category,
            read_state=(
                "unread" if re.search(r"\bunread\b", normalized)
                else "read" if re.search(r"\bread\b", normalized)
                else None
            ),
            response_style="count" if re.search(r"\bhow many\b", normalized) else "list",
        )

    if re.search(r"^(?:what|how) about\b|^and\b", normalized) and subject and context:
        previous = context[-1]["query_spec"]
        if previous["intent"] not in ("unsupported", "clarify"):
            updated = dict(previous, subject=subject, clarification=None)
            return validate_query_spec(updated)

    if re.search(r"\b(?:unread|read)\b", normalized) and re.search(
        r"\b(?:msgs?|messages?|inbox|teacher)\b", normalized
    ):
        intent = "teacher_messages"
        read_state = "unread" if re.search(r"\bunread\b", normalized) else "read"
        if teachers:
            if len(teachers) > 1:
                return _new_query(
                    "clarify",
                    clarification="Which teacher do you mean: {}?".format(", ".join(teachers)),
                )
            teacher = teachers[0]
        else:
            teacher = None
        return _new_query(
            intent,
            teacher=teacher,
            subject=subject,
            read_state=read_state,
            response_style="summary" if summary else "list",
        )

    if re.search(r"\bstudy material|reference material|e.content\b", normalized):
        return _new_query(
            "teacher_messages",
            teacher=teachers[0] if len(teachers) == 1 else None,
            subject=subject,
            category="Study material",
            response_style="summary" if summary else "list",
        )

    if re.search(r"\bimportant instructions?\b", normalized):
        if len(teachers) > 1:
            return _new_query(
                "clarify",
                clarification="Which teacher do you mean: {}?".format(", ".join(teachers)),
            )
        return _new_query(
            "important_instructions",
            subject=subject,
            teacher=teachers[0] if teachers else None,
            response_style="summary" if summary else "list",
        )

    if re.search(r"\b(?:msgs?|messages?|inbox)\b", normalized):
        if teachers and len(teachers) > 1:
            return _new_query(
                "clarify",
                clarification="Which teacher do you mean: {}?".format(", ".join(teachers)),
            )
        return _new_query(
            "teacher_messages",
            teacher=teachers[0] if teachers else None,
            subject=subject,
            category=_category_in_question(normalized),
            response_style="summary" if summary else "list",
        )

    if re.search(r"\b(?:important instructions?|what do i need to bring|what should i bring|required materials?)\b", normalized):
        if len(teachers) > 1:
            return _new_query(
                "clarify",
                clarification="Which teacher do you mean: {}?".format(", ".join(teachers)),
            )
        return _new_query(
            "important_instructions",
            subject=subject,
            teacher=teachers[0] if len(teachers) == 1 else None,
            time_range=_time_range_in_question(normalized),
            response_style="summary" if summary else "list",
        )

    if re.search(r"\bprojects?\b", normalized):
        if len(teachers) > 1:
            return _new_query(
                "clarify",
                clarification="Which teacher do you mean: {}?".format(", ".join(teachers)),
            )
        return _new_query(
            "projects",
            subject=subject,
            teacher=teachers[0] if len(teachers) == 1 else None,
            time_range=_time_range_in_question(normalized),
            response_style="summary" if summary else "list",
        )

    if (
        re.search(r"\b(?:homework|assignments?|tasks?|deadlines?|worksheets?)\b", normalized)
        or re.search(r"\b(?:due|complete|finish|pending)\b", normalized)
        and re.search(r"\b(?:today|tomorrow|this week|upcoming|overdue)\b", normalized)
    ):
        status = (
            "completed" if re.search(r"\b(?:completed|finished|done)\b", normalized)
            else "all" if re.search(r"\ball\b", normalized)
            else "pending"
        )
        return _new_query(
            "homework",
            time_range=_time_range_in_question(normalized),
            status=status,
            subject=subject,
            teacher=teachers[0] if len(teachers) == 1 else None,
            keywords=["worksheet"] if re.search(r"\bworksheets?\b", normalized) else [],
            response_style="count" if re.search(r"\bhow many\b", normalized) else "list",
        )

    if re.search(r"\b(?:exam|exams|test|tests|holiday|holidays|calendar|event|events)\b", normalized):
        category = _category_in_question(normalized)
        return _new_query(
            "calendar" if category or re.search(r"\b(?:calendar|event|events)\b", normalized) else "announcements",
            time_range=_time_range_in_question(normalized),
            subject=subject,
            category=category,
            response_style="list",
        )

    if re.search(r"\b(?:announcement|announcements|notice|notices)\b", normalized):
        return _new_query(
            "announcements",
            time_range=_time_range_in_question(normalized),
            response_style="summary" if summary else "list",
        )
    return None


def _category_in_question(question: str) -> Optional[str]:
    if re.search(r"\bstudy material|reference material|e.content\b", question):
        return "Study material"
    if re.search(r"\bexam|exams|test|tests\b", question):
        return "Exam"
    if re.search(r"\bproject|projects\b", question):
        return "Project"
    if re.search(r"\bhomework|assignment\b", question):
        return "Homework"
    if re.search(r"\bschedule change|timetable change\b", question):
        return "Schedule change"
    if re.search(r"\bannouncement|notice\b", question):
        return "Announcement"
    return None


def _time_range_in_question(question: str) -> str:
    if re.search(r"\boverdue\b", question):
        return "overdue"
    if re.search(r"\btoday\b", question):
        return "today"
    if re.search(r"\btomorrow\b", question):
        return "tomorrow"
    if re.search(r"\bthis week\b", question):
        return "this_week"
    if re.search(r"\bcurrent term|this term\b", question):
        return "current_term"
    if re.search(r"\bupcoming|next\b", question):
        return "upcoming"
    return "all"


def parse_query(
    question: str,
    conversation_context: Optional[Sequence[Dict[str, Any]]] = None,
    available_subjects: Optional[Sequence[str]] = None,
    available_teachers: Optional[Sequence[str]] = None,
    model: Optional[Any] = None,
) -> Dict[str, Any]:
    """Parse natural language into a grammar-constrained, validated query object."""
    if not question.strip():
        raise QueryParseError("Question must not be empty.")

    context = []
    for turn in list(conversation_context or [])[-4:]:
        if not isinstance(turn, dict) or not isinstance(turn.get("question"), str):
            continue
        try:
            previous_query = validate_query_spec(turn.get("query_spec"))
        except QueryParseError:
            continue
        context.append({
            "question": turn["question"][:500],
            "query_spec": previous_query,
        })

    deterministic = _deterministic_query(
        question,
        context,
        available_subjects,
        available_teachers,
    )
    if deterministic:
        return validate_query_spec(deterministic)

    if model is None:
        from .condenser import _load_model

        model = _load_model()

    prompt = {
        "question": question.strip(),
        "previous_turns": context,
        "available_subjects": sorted(set(available_subjects or [])),
        "available_teachers": sorted(set(available_teachers or [])),
    }
    system_prompt = """Convert the student's question into exactly the JSON query schema enforced by the decoder.
Do not answer the question and do not invent facts.
Choose `unsupported` for general requests such as writing an essay or unrelated chat.
Choose `clarify` and ask one short question when the request is ambiguous or its filters cannot be inferred safely.
Use `school_schedule` for class timetable questions and `report_card` for grades or pass/fail questions.
Use only names and subjects that match the available data when possible. Ignore teacher honorifics such as Mam, Ma'am, Sir, or Dr.
For follow-ups such as "What about Physics?", carry forward the previous intent and filters, replacing only the filter the student changed.
Use relative time values directly: overdue, today, tomorrow, this_week, upcoming, or current_term.
For homework, default status to pending unless the student asks for completed or all assignments.
Use `homework_and_notices` when the student asks for both homework and school notices; the response will keep them in separate sections.
Use `messages_and_notices` when the student asks for both teacher messages and school notices; the response will keep each record in its own section.
Set read_state to unread/read only if the question asks about message read status.
Use summary style for requests to summarize messages; the backend will show source excerpts, not generate unsupported paraphrases.
Set clarification to null unless intent is clarify."""
    try:
        output = model.create_chat_completion(
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(prompt, ensure_ascii=False)},
            ],
            grammar=_query_grammar(),
            max_tokens=300,
            temperature=0.0,
        )
    except (RuntimeError, ValueError) as error:
        raise QueryParseError("The local model could not parse that question.") from error

    content = output.get("choices", [{}])[0].get("message", {}).get("content", "")
    if not isinstance(content, str):
        raise QueryParseError("The query parser returned no JSON response.")
    try:
        parsed = json.loads(content)
    except json.JSONDecodeError as error:
        raise QueryParseError("The query parser returned malformed JSON.") from error
    return validate_query_spec(parsed)


def _tokens(value: str) -> List[str]:
    return [
        token for token in re.findall(r"[a-z0-9]+", value.casefold())
        if token not in _HONORIFICS
    ]


def _date_from_record(record: Dict[str, Any]) -> Optional[date]:
    metadata = record.get("metadata") or {}
    value = metadata.get("due_date") or record.get("timestamp")
    if not isinstance(value, str) or not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).date()
        except ValueError:
            for date_format in ("%d/%m/%Y", "%d-%m-%Y"):
                try:
                    return datetime.strptime(value[:10], date_format).date()
                except ValueError:
                    continue
            return None


def _record_kind(record: Dict[str, Any]) -> str:
    return str((record.get("metadata") or {}).get("kind") or "")


def _record_text(record: Dict[str, Any]) -> str:
    metadata = record.get("metadata") or {}
    return " ".join(
        str(value)
        for value in (
            record.get("sender"),
            record.get("text"),
            metadata.get("subject"),
            metadata.get("title"),
            metadata.get("description"),
            metadata.get("instructions"),
            metadata.get("materials"),
            metadata.get("category"),
        )
        if value
    ).casefold()


def _date_matches(record: Dict[str, Any], time_range: str, today: date) -> bool:
    if time_range in ("none", "all"):
        return True
    record_date = _date_from_record(record)
    if record_date is None:
        return False
    if time_range == "overdue":
        return record_date < today
    if time_range == "today":
        return record_date == today
    if time_range == "tomorrow":
        return record_date == today + timedelta(days=1)
    if time_range == "this_week":
        week_start = today - timedelta(days=today.weekday())
        return week_start <= record_date <= week_start + timedelta(days=6)
    if time_range == "upcoming":
        return record_date >= today
    return False


def _matches_teacher(record: Dict[str, Any], requested_teacher: str) -> bool:
    sender_tokens = set(_tokens(str(record.get("sender") or "")))
    requested_tokens = set(_tokens(requested_teacher))
    return bool(requested_tokens) and requested_tokens.issubset(sender_tokens)


_MESSAGE_OPENING_RE = re.compile(
    r"^\s*(?:(?:dear|respected)\s+(?:all\s+)?(?:students?|parents?|all|children|everyone|teachers?|class|team|colleagues|families|sir|madam|ma['-]?am)"
    r"(?:\s+(?:and|&)\s+(?:students?|parents?|children|everyone|teachers?|class|team|colleagues|families))?\b"
    r"|(?:dear|respected)\s+[^,\n:!?]{1,60}[,:!]"
    r"|(?:hello|hi)(?:\s+(?:students?|parents?|all|children|everyone|teachers?|class|team|colleagues|families|there))?"
    r"|good\s+(?:morning|afternoon|evening)(?:\s+(?:students?|parents?|all|children|everyone|teachers?|class|team|colleagues|families))?"
    r"|greetings)\s*[,!:.-]?\s*",
    re.IGNORECASE,
)
_MESSAGE_SIGNOFF_RE = re.compile(
    r"(?:^|[\r\n]+|(?<=[.!?])\s+|,\s+)"
    r"(?:(?:with\s+)?(?:(?:warm|best|kind|many|thanks and)\s+)?regards"
    r"|(?:yours?\s+)?(?:sincerely|faithfully|truly)"
    r"|(?:warm|best|kind)\s+wishes|respectfully|cordially|cheers|thanking you"
    r"|thank you(?:\s+for\s+your\s+(?:consideration|support|cooperation|understanding|help|time))?"
    r"|thanks(?:\s+for\s+your\s+(?:support|cooperation|understanding|help|time))?"
    r"|take care|have a (?:great|nice|wonderful) (?:day|weekend))\b[\s\S]*$",
    re.IGNORECASE,
)


def _clean_message_content(value: Any) -> str:
    text = str(value or "").strip()
    text = _MESSAGE_OPENING_RE.sub("", text, count=1)
    return _MESSAGE_SIGNOFF_RE.sub("", text, count=1).strip()


def _format_record(record: Dict[str, Any], intent: str) -> str:
    metadata = record.get("metadata") or {}
    if intent == "homework":
        subject = metadata.get("subject") or "Homework"
        title = _clean_assignment_title(
            str(metadata.get("title") or "Untitled assignment")
        )
        due_date = metadata.get("due_date")
        status = metadata.get("status") or "pending"
        lines = ["- {}: {} — {} ({})".format(
            subject,
            title,
            "due {}".format(due_date) if due_date else "no due date recorded",
            status,
        )]
        description = _strip_assignment_prefix(
            str(metadata.get("description") or record.get("text") or ""),
            str(subject),
            str(title),
        )
        description = re.sub(
            r"^\(due\s+[^)]*\)\.?\s*",
            "",
            description,
            flags=re.IGNORECASE,
        )
        description = re.sub(
            r"\s+Status:\s*(?:pending|completed|submitted|incomplete)\.?\s*$",
            "",
            description,
            flags=re.IGNORECASE,
        ).strip()
        if description:
            lines.append("  {}".format(description))
        if metadata.get("materials"):
            lines.append("  Materials: {}".format(", ".join(metadata["materials"])))
        instructions = _strip_assignment_prefix(
            str(metadata.get("instructions") or ""),
            str(subject),
            str(title),
        )
        if instructions and re.sub(r"\s+", " ", instructions).casefold() != re.sub(
            r"\s+", " ", description
        ).casefold():
            lines.append("  Instructions: {}".format(instructions))
        return "\n".join(line for line in lines if line)

    if intent == "teacher_messages":
        posted = record.get("timestamp")
        subject = metadata.get("subject")
        header = "  ".join(
            value for value in (str(record.get("sender") or "Teacher"), str(subject or ""), str(posted or "date not recorded"))
            if value
        )
        content = _clean_message_content(record.get("text"))
        return "- {}{}".format(
            header,
            "\n  {}".format(content) if content else "",
        )

    if intent == "calendar":
        return "- {} — {} ({})".format(
            metadata.get("title") or record.get("text") or "Event",
            metadata.get("event_date") or "date not recorded",
            metadata.get("event_type") or "event",
        )
    if intent in ("projects", "important_instructions"):
        kind = _record_kind(record)
        record_intent = {
            "homework": "homework",
            "teacher message": "teacher_messages",
            "calendar event": "calendar",
        }.get(kind, "announcements")
        return _format_record(record, record_intent)
    return "- {}".format(_clean_message_content(record.get("text")))


def _strip_assignment_prefix(value: str, subject: str, title: str) -> str:
    if not value:
        return ""
    prefix = (
        r"^\s*{}[\s:|-]+{}(?:\s*[:|.-]\s*|\s+|$)".format(
            re.escape(subject),
            re.escape(title),
        )
    )
    return re.sub(prefix, "", value, count=1, flags=re.IGNORECASE).strip()


def _clean_assignment_title(value: str) -> str:
    return re.sub(
        r"\s+\b(?:for (?:all )?(?:the )?above questions|do it in|write (?:the )?numbers given)\b.*$",
        "",
        value,
        flags=re.IGNORECASE,
    ).strip(" \t:|.-")


def _deduplicate_homework(records: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    unique: Dict[Tuple[str, str, str], Dict[str, Any]] = {}
    for record in records:
        metadata = record.get("metadata") or {}
        identity = (
            " ".join(_tokens(str(metadata.get("subject") or ""))),
            " ".join(_tokens(_clean_assignment_title(
                str(metadata.get("title") or "Untitled assignment")
            ))),
            str(metadata.get("due_date") or "")[:10],
        )
        current = unique.get(identity)
        if current is None:
            unique[identity] = record
            continue
        current_metadata = current.get("metadata") or {}
        current_detail_size = sum(
            len(str(current_metadata.get(field) or ""))
            for field in ("description", "instructions")
        )
        new_detail_size = sum(
            len(str(metadata.get(field) or ""))
            for field in ("description", "instructions")
        )
        if new_detail_size > current_detail_size:
            unique[identity] = record
    return list(unique.values())


def _strip_answer_heading(answer: str, heading: str) -> str:
    prefix = "{}:\n".format(heading)
    return answer[len(prefix):] if answer.startswith(prefix) else answer


def execute_query(
    spec: Dict[str, Any],
    records: Sequence[Dict[str, Any]],
    today: Optional[date] = None,
) -> Dict[str, Any]:
    """Apply validated query filters and format an answer solely from source records."""
    query = validate_query_spec(spec)
    reference = today or date.today()
    intent = query["intent"]
    result = {
        "query_spec": query,
        "matched_records": 0,
        "answer": "",
    }

    if intent == "unsupported":
        result["answer"] = (
            "I can help with homework, teacher messages, school notices, and calendar events. "
            "Try asking about one of those."
        )
        return result
    if intent == "clarify":
        result["answer"] = query["clarification"]
        return result
    if intent == "school_schedule":
        result["answer"] = "Class timetable information isn't available in Student Hub yet."
        return result
    if intent == "report_card":
        result["answer"] = "Report card results aren't available in Student Hub yet."
        return result
    if query["time_range"] == "current_term":
        result["answer"] = (
            "I don't have your term dates yet. Try asking about a specific date or upcoming work."
        )
        return result

    if intent == "homework_and_notices":
        homework_query = dict(
            query,
            intent="homework",
            category=None,
            teacher=None,
            read_state=None,
            response_style="list",
        )
        notices_query = dict(
            query,
            intent="announcements",
            status=None,
            subject=None,
            teacher=None,
            category=None,
            read_state=None,
            keywords=[],
            response_style="list",
        )
        homework_result = execute_query(homework_query, records, reference)
        notices_result = execute_query(notices_query, records, reference)
        result["matched_records"] = (
            homework_result["matched_records"] + notices_result["matched_records"]
        )
        if query["response_style"] == "count":
            homework_count = homework_result["matched_records"]
            notices_count = notices_result["matched_records"]
            result["answer"] = (
                "Homework: {} {} found.\n"
                "Notices: {} {} found."
            ).format(
                homework_count,
                "assignment" if homework_count == 1 else "assignments",
                notices_count,
                "notice" if notices_count == 1 else "notices",
            )
        else:
            result["answer"] = "Homework:\n{}\n\nNotices:\n{}".format(
                _strip_answer_heading(homework_result["answer"], "Homework"),
                _strip_answer_heading(notices_result["answer"], "Notices"),
            )
        return result

    if intent == "messages_and_notices":
        messages_query = dict(
            query,
            intent="teacher_messages",
            status=None,
            keywords=[],
            response_style="list",
        )
        notices_query = dict(
            query,
            intent="announcements",
            status=None,
            subject=None,
            teacher=None,
            category=None,
            read_state=None,
            keywords=[],
            response_style="list",
        )
        messages_result = execute_query(messages_query, records, reference)
        notices_result = execute_query(notices_query, records, reference)
        result["matched_records"] = (
            messages_result["matched_records"] + notices_result["matched_records"]
        )
        if query["response_style"] == "count":
            message_count = messages_result["matched_records"]
            notice_count = notices_result["matched_records"]
            result["answer"] = (
                "Messages: {} {} found.\n"
                "Notices: {} {} found."
            ).format(
                message_count,
                "message" if message_count == 1 else "messages",
                notice_count,
                "notice" if notice_count == 1 else "notices",
            )
        else:
            result["answer"] = "Messages:\n{}\n\nNotices:\n{}".format(
                _strip_answer_heading(messages_result["answer"], "Teacher messages"),
                _strip_answer_heading(notices_result["answer"], "Notices"),
            )
        return result

    kind_by_intent = {
        "homework": "homework",
        "teacher_messages": "teacher message",
        "announcements": "announcement",
        "calendar": "calendar event",
    }
    kind = kind_by_intent.get(intent)
    cross_record_intent = intent in ("projects", "important_instructions")
    all_kind_records = (
        list(records)
        if cross_record_intent
        else [record for record in records if _record_kind(record) == kind]
    )
    matches = all_kind_records

    if intent == "homework":
        status = "pending" if query["time_range"] == "overdue" else query["status"] or "pending"
        if status != "all":
            matches = [
                record for record in matches
                if str((record.get("metadata") or {}).get("status") or "pending").casefold() == status
            ]
    if intent == "teacher_messages" and query["read_state"] not in (None, "all"):
        if all_kind_records and not any(
            (record.get("metadata") or {}).get("read_state") in ("read", "unread")
            for record in all_kind_records
        ):
            result["answer"] = (
                "The synced portal data does not expose a reliable read/unread state, "
                "so I can’t filter these messages that way."
            )
            return result
    if intent == "projects":
        matches = [
            record for record in matches
            if (
                str((record.get("metadata") or {}).get("category") or "").casefold() == "project"
                or str((record.get("metadata") or {}).get("event_type") or "").casefold() == "project"
                or re.search(r"\b(?:project|activity|exhibition|ebsb)\b", _record_text(record))
            )
        ]
    if intent == "important_instructions":
        matches = [
            record for record in matches
            if (
                (record.get("metadata") or {}).get("instructions")
                or re.search(
                    r"\b(?:bring|submit|complete|prepare|required|must|include|deadline|due|"
                    r"notebook|chart paper|materials?)\b",
                    _record_text(record),
                )
            )
        ]
    if query["subject"]:
        requested_subject = " ".join(_subject_tokens(query["subject"]))
        matches = [
            record for record in matches
            if " ".join(_subject_tokens(str((record.get("metadata") or {}).get("subject") or "")))
            == requested_subject
        ]

    if query["teacher"]:
        teacher_matches = [
            record for record in matches if _matches_teacher(record, query["teacher"])
        ]
        matching_names = sorted({str(record.get("sender")) for record in teacher_matches})
        if len(matching_names) > 1:
            result["answer"] = "Which teacher do you mean: {}?".format(
                ", ".join(matching_names)
            )
            result["query_spec"]["intent"] = "clarify"
            result["query_spec"]["clarification"] = result["answer"]
            return result
        matches = teacher_matches

    if intent == "teacher_messages" and query["read_state"] not in (None, "all"):
        with_state = [
            record for record in matches
            if (record.get("metadata") or {}).get("read_state") in ("read", "unread")
        ]
        matches = [
            record for record in with_state
            if (record.get("metadata") or {}).get("read_state") == query["read_state"]
        ]

    if query["category"]:
        matches = [
            record for record in matches
            if str(
                (record.get("metadata") or {}).get("category")
                or (record.get("metadata") or {}).get("event_type")
                or ""
            ).casefold() == query["category"].casefold()
        ]

    if query["time_range"] != "none":
        matches = [
            record for record in matches
            if _date_matches(record, query["time_range"], reference)
        ]

    if query["keywords"]:
        matches = [
            record for record in matches
            if all(keyword.casefold() in _record_text(record) for keyword in query["keywords"])
        ]

    if intent == "homework":
        matches = _deduplicate_homework(matches)

    reverse_order = intent in ("teacher_messages", "announcements") and query["time_range"] in (
        "none", "all", "today", "tomorrow", "this_week",
    )
    matches.sort(
        key=lambda record: (
            _date_from_record(record) or date.max,
            str(record.get("timestamp") or ""),
        ),
        reverse=reverse_order,
    )
    result["matched_records"] = len(matches)

    if not matches:
        if not all_kind_records:
            if cross_record_intent:
                result["answer"] = "No homework, teacher messages, notices, or calendar events have been added to Student Hub yet."
            else:
                result["answer"] = "No {} have been added to Student Hub yet.".format({
                    "homework": "homework assignments",
                    "teacher message": "teacher messages",
                    "announcement": "notices",
                    "calendar event": "calendar events",
                }[kind])
        elif intent == "homework" and query["time_range"] == "overdue":
            result["answer"] = "No overdue homework found among your saved assignments."
        elif intent == "teacher_messages" and query["read_state"] not in (None, "all"):
            result["answer"] = "School Canvas doesn't show which of these messages are {}.".format(
                query["read_state"]
            )
        else:
            result["answer"] = "No {} matched your question among {} saved items.".format(
                kind or intent.replace("_", " "),
                len(all_kind_records),
            )
        return result

    if query["response_style"] == "count":
        labels = {
            "homework": ("homework assignment", "homework assignments"),
            "teacher message": ("teacher message", "teacher messages"),
            "announcement": ("notice", "notices"),
            "calendar event": ("calendar event", "calendar events"),
        }
        singular, plural = labels.get(kind, (kind, kind))
        result["answer"] = "You have {} {}.".format(
            len(matches),
            singular if len(matches) == 1 else plural,
        )
        return result

    display = matches[:10]
    title = {
        "homework": "Homework",
        "teacher_messages": (
            "Teacher messages ({} total)".format(len(matches))
            if query["response_style"] == "summary"
            else "Teacher messages"
        ),
        "announcements": "Notices",
        "calendar": "Calendar events",
        "projects": "Projects",
        "important_instructions": "Important instructions",
    }[intent]
    result["answer"] = "{}:\n{}".format(
        title,
        "\n\n".join(_format_record(record, intent) for record in display),
    )
    if len(matches) > len(display):
        result["answer"] += "\n- Showing the first 10 of {} results.".format(len(matches))
    return result

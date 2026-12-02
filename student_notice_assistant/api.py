"""Loopback API for HubQuery's local parser and deterministic record filters."""

import threading
from typing import Any, Dict, List

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from . import condenser
from .query import QueryParseError, execute_query, parse_query

_REQUEST_LOCK = threading.Lock()


class StudentHubAnswerRequest(BaseModel):
    question: str
    assignments: List[Dict[str, Any]] = Field(default_factory=list)
    messages: List[Dict[str, Any]] = Field(default_factory=list)
    announcements: List[Dict[str, Any]] = Field(default_factory=list)
    events: List[Dict[str, Any]] = Field(default_factory=list)
    conversation_context: List[Dict[str, Any]] = Field(default_factory=list)


app = FastAPI(title="Student Hub Local Assistant", docs_url=None, redoc_url=None)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=(
        r"^(https?://localhost(?::\d+)?|https?://127\.0\.0\.1(?::\d+)?|"
        r"chrome-extension://[a-p]{32})$"
    ),
    allow_methods=["GET", "POST"],
    allow_headers=["content-type"],
)


def build_records(request: StudentHubAnswerRequest) -> List[Dict[str, Any]]:
    """Convert the app's saved objects into searchable, source-grounded records."""
    records: List[Dict[str, Any]] = []
    for item in request.assignments:
        title = str(item.get("title") or "Untitled assignment").strip()
        subject = str(item.get("subject") or "Unknown subject").strip()
        details = [
            str(item.get("description") or "").strip(),
            str(item.get("instructions") or "").strip(),
        ]
        materials = item.get("materials")
        materials_list = (
            [value.strip() for value in materials if isinstance(value, str) and value.strip()]
            if isinstance(materials, list)
            else []
        )
        if materials_list:
            details.append("Materials: {}".format(", ".join(materials_list)))
        due_date = str(item.get("dueDate") or "").strip()
        text = "{}: {}".format(subject, title)
        if due_date:
            text += " (due {})".format(due_date)
        useful_details = [detail for detail in details if detail]
        if useful_details:
            text += ". {}".format(" ".join(useful_details))
        if item.get("status"):
            text += " Status: {}.".format(item["status"])
        records.append({
            "id": str(item.get("id") or "assignment-{}".format(len(records) + 1)),
            "text": text,
            "sender": item.get("teacher"),
            "timestamp": due_date or None,
            "metadata": {
                "kind": "homework",
                "subject": subject,
                "title": title,
                "due_date": due_date,
                "status": item.get("status"),
                "description": str(item.get("description") or "").strip(),
                "instructions": str(item.get("instructions") or "").strip(),
                "materials": materials_list,
                "original_url": item.get("originalUrl"),
            },
        })

    for item in request.messages:
        teacher = str(item.get("teacher") or "").strip()
        sender = str(item.get("sender") or teacher).strip()
        if not teacher or (sender and sender.casefold() != teacher.casefold()):
            continue
        content = str(item.get("content") or "").strip()
        if not content:
            continue
        subject = str(item.get("subject") or "").strip()
        text = "Subject: {}. {}".format(subject, content) if subject else content
        records.append({
            "id": str(item.get("id") or "message-{}".format(len(records) + 1)),
            "text": text,
            "sender": teacher,
            "timestamp": item.get("postedAt"),
            "metadata": {
                "kind": "teacher message",
                "subject": subject or None,
                "category": item.get("category"),
                "read_state": item.get("readState"),
                "original_url": item.get("originalUrl"),
            },
        })

    for item in request.announcements:
        title = str(item.get("title") or "").strip()
        content = str(item.get("content") or "").strip()
        text = "{}. {}".format(title, content).strip(". ")
        if not text:
            continue
        records.append({
            "id": str(item.get("id") or "announcement-{}".format(len(records) + 1)),
            "text": text,
            "sender": "School",
            "timestamp": item.get("postedAt"),
            "metadata": {
                "kind": "announcement",
                "title": title,
                "original_url": item.get("originalUrl"),
            },
        })

    for item in request.events:
        title = str(item.get("title") or "").strip()
        event_date = str(item.get("date") or "").strip()
        if not title or not event_date:
            continue
        details = str(item.get("details") or "").strip()
        records.append({
            "id": str(item.get("id") or "event-{}".format(len(records) + 1)),
            "text": "{}{}".format(title, ". " + details if details else ""),
            "sender": item.get("sourceLabel") or "School calendar",
            "timestamp": event_date,
            "metadata": {
                "kind": "calendar event",
                "title": title,
                "event_date": event_date,
                "event_type": item.get("type"),
                "subject": item.get("subject"),
                "original_url": item.get("originalUrl"),
            },
        })
    return records


@app.get("/health")
def health() -> Dict[str, Any]:
    """Report server availability without loading/downloading the Qwen model."""
    return {
        "status": "ok",
        "model": "{} / {}".format(condenser.MODEL_REPO, condenser.MODEL_FILE),
        "model_loaded": condenser.is_model_loaded(),
        "assistant": "HubQuery · constrained local query parser",
    }


@app.post("/api/answer")
def answer(request: StudentHubAnswerRequest) -> Dict[str, Any]:
    """Parse a question locally, filter current records, and return source-grounded results."""
    question = request.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="Question must not be empty.")

    records = build_records(request)
    try:
        with _REQUEST_LOCK:
            subjects = [
                str((record.get("metadata") or {}).get("subject"))
                for record in records
                if (record.get("metadata") or {}).get("subject")
            ]
            teachers = [
                str(record.get("sender"))
                for record in records
                if (record.get("metadata") or {}).get("kind") == "teacher message"
                and record.get("sender")
            ]
            query_spec = parse_query(
                question,
                conversation_context=request.conversation_context,
                available_subjects=subjects,
                available_teachers=teachers,
            )
            result = execute_query(query_spec, records)
    except QueryParseError:
        return {
            "answer": "I couldn’t safely interpret that question. Try asking about homework, a teacher’s messages, school notices, or calendar events.",
            "query_status": "parse_error",
            "available_records": len(records),
            "record_counts": _record_counts(records),
            "model_loaded": condenser.is_model_loaded(),
        }
    except (OSError, RuntimeError, ValueError) as error:
        raise HTTPException(status_code=503, detail=str(error)) from error

    return {
        **result,
        "query_status": "ok",
        "available_records": len(records),
        "record_counts": _record_counts(records),
        "model_loaded": condenser.is_model_loaded(),
    }


def _record_counts(records: List[Dict[str, Any]]) -> Dict[str, int]:
    counts = {
        "homework": 0,
        "teacher_messages": 0,
        "announcements": 0,
        "calendar_events": 0,
    }
    keys = {
        "homework": "homework",
        "teacher message": "teacher_messages",
        "announcement": "announcements",
        "calendar event": "calendar_events",
    }
    for record in records:
        key = keys.get(str((record.get("metadata") or {}).get("kind") or ""))
        if key:
            counts[key] += 1
    return counts


def main() -> None:
    """Serve the API on loopback only; it is not exposed to the network."""
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="warning")


if __name__ == "__main__":
    main()

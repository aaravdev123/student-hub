"""Condense retrieved notices with a locally-run Qwen instruct model."""

import json
import os
import re
from typing import Any, Dict, List, Optional

from .retriever import _relative_homework_deadline, is_broad_summary_request

MODEL_REPO = "Qwen/Qwen2.5-0.5B-Instruct-GGUF"
MODEL_FILE = "qwen2.5-0.5b-instruct-q4_k_m.gguf"
NO_MATCH_ANSWER = "No relevant information found in the notices."

SYSTEM_PROMPT = """You are a precise academic assistant that filters, organizes, and condenses school notices, messages, and announcements to answer a student's specific question.
Rules:
1. Answer ONLY using the provided messages and notices. If no relevant info exists, reply: 'No relevant information found in the notices.'
2. Ignore casual group chat chatter, greetings, and unrelated announcements.
3. Always highlight exact dates, deadlines, times, locations, links, and required items.
4. If multiple notices update the same event, merge them and prioritize the latest update.
5. Output a 1-sentence Direct Answer followed by concise bullet points."""

_MODEL: Optional[Any] = None


def is_model_loaded() -> bool:
    """Return whether the local Qwen model is loaded in this process."""
    return _MODEL is not None


def _fallback_broad_summary(notices: List[Dict[str, Any]]) -> str:
    """Create a short, source-only summary if the model declines a broad summary."""
    candidates = []
    seen = set()
    for notice_index, notice in enumerate(notices):
        text = re.sub(r"\s+", " ", str(notice.get("text", ""))).strip()
        text = re.sub(r"^(?:dear\s+(?:parents|students|all)[,:]?\s*)", "", text, flags=re.I)
        text = re.sub(
            r"\s+(?:regards|warm regards|best regards|kind regards|thank you)[,!.\s]*[^.!?]*$",
            "",
            text,
            flags=re.I,
        )
        for sentence_index, sentence in enumerate(re.split(r"(?<=[.!?])\s+", text)):
            sentence = sentence.strip(" -\t")
            normalized = sentence.lower()
            if len(sentence) < 12 or normalized in seen:
                continue
            if re.fullmatch(r"(?:sure|okay|ok|noted|thanks|thank you)[.!]*", normalized):
                continue
            seen.add(normalized)
            score = 0
            if re.search(
                r"\b(due|deadline|submit|test|exam|sea|sa1|sa2|review|project|"
                r"bring|complete|prepare|upload|schedule|time|date|tomorrow)\b",
                sentence,
                re.I,
            ):
                score += 2
            if re.search(r"\b\d{1,4}[/-]\d{1,2}(?:[/-]\d{1,4})?\b|\b\d{1,2}:\d{2}\b", sentence):
                score += 1
            candidates.append((score, notice_index, sentence_index, sentence))

    candidates.sort(key=lambda item: (-item[0], item[1], item[2]))
    selected = candidates[:5]
    if not selected:
        return NO_MATCH_ANSWER

    def compact(sentence: str) -> str:
        if len(sentence) <= 180:
            return sentence
        return sentence[:177].rsplit(" ", 1)[0].rstrip(" ,;:-") + "..."

    lines = ["Direct answer: {}".format(compact(selected[0][3]))]
    lines.extend("- {}".format(compact(item[3])) for item in selected[1:5])
    return "\n".join(lines)


def _record_batches(
    notices: List[Dict[str, Any]],
    max_characters: int = 5000,
) -> List[List[Dict[str, Any]]]:
    """Keep prompts small enough for the local model's 4K context window."""
    batches: List[List[Dict[str, Any]]] = []
    current: List[Dict[str, Any]] = []
    current_size = 0
    for notice in notices:
        size = len(json.dumps(notice, ensure_ascii=False))
        if current and current_size + size > max_characters:
            batches.append(current)
            current = []
            current_size = 0
        current.append(notice)
        current_size += size
    if current:
        batches.append(current)
    return batches


def _generate_answer(
    model: Any,
    question: str,
    notices: List[Dict[str, Any]],
    max_tokens: int,
) -> str:
    payload = {
        "question": question.strip(),
        "notices": [
            {
                "timestamp": notice.get("timestamp"),
                "sender": notice.get("sender"),
                "content": notice.get("text", ""),
                "metadata": notice.get("metadata", {}),
            }
            for notice in notices
        ],
    }
    conversation = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": json.dumps(payload, ensure_ascii=False, indent=2)},
    ]
    output = model.create_chat_completion(
        messages=conversation,
        max_tokens=max_tokens,
        temperature=0.0,
    )
    answer = output.get("choices", [{}])[0].get("message", {}).get("content", "")
    return answer.strip() if isinstance(answer, str) else ""


def _answer_homework_deadline_question(
    question: str,
    notices: List[Dict[str, Any]],
) -> Optional[str]:
    deadline = _relative_homework_deadline(question)
    if not deadline:
        return None
    _, relative_label = deadline
    matching = [
        notice
        for notice in notices
        if notice.get("metadata", {}).get("deadline_relation") == relative_label
    ]
    if not matching:
        if relative_label == "overdue":
            return "Direct answer: No overdue homework assignments were found in the synced records."
        return "Direct answer: No homework assignments due {} were found in the synced records.".format(
            relative_label
        )

    count = len(matching)
    if relative_label == "overdue":
        answer = "Direct answer: You have {} overdue homework assignment{}.".format(
            count,
            "" if count == 1 else "s",
        )
    else:
        answer = "Direct answer: You have {} homework assignment{} due {}.".format(
            count,
            "" if count == 1 else "s",
            relative_label,
        )
    lines = [answer]
    for notice in matching:
        metadata = notice.get("metadata", {})
        subject = str(metadata.get("subject") or "Homework")
        title = str(metadata.get("title") or notice.get("text") or "Assignment")
        due_date = str(metadata.get("due_date") or "")
        line = "- {}: {}".format(subject, title)
        if due_date:
            if relative_label == "overdue":
                line += " (overdue; due {})".format(due_date)
            else:
                line += " (due {})".format(due_date)
        lines.append(line)
    return "\n".join(lines)


def _load_model() -> Any:
    """Download and load the quantized Qwen model locally once."""
    global _MODEL
    if _MODEL is not None:
        return _MODEL

    try:
        from huggingface_hub import hf_hub_download
        from llama_cpp import Llama
    except ImportError as error:
        raise RuntimeError(
            "Install the local assistant dependencies with "
            "`python -m pip install -r student_notice_assistant/requirements.txt`."
        ) from error

    model_path = hf_hub_download(repo_id=MODEL_REPO, filename=MODEL_FILE)

    _MODEL = Llama(
        model_path=model_path,
        n_ctx=4096,
        n_threads=max(1, min(8, os.cpu_count() or 2)),
        n_batch=256,
        chat_format="chatml",
        verbose=False,
    )
    return _MODEL


def answer_question(question: str, notices: List[Dict[str, Any]]) -> str:
    """Answer from retrieved notices only; model weights run on this device."""
    if not question.strip():
        raise ValueError("Question must not be empty.")

    deadline_answer = _answer_homework_deadline_question(question, notices)
    if deadline_answer:
        return deadline_answer
    if not notices:
        return NO_MATCH_ANSWER

    model = _load_model()
    if is_broad_summary_request(question):
        current_notices = notices
        while True:
            batches = _record_batches(current_notices)
            if len(batches) == 1:
                answer = _generate_answer(model, question, batches[0], max_tokens=240)
                break
            summaries = [
                _generate_answer(model, question, batch, max_tokens=120)
                for batch in batches
            ]
            current_notices = [
                {"text": summary, "metadata": {"kind": "intermediate summary"}}
                for summary in summaries
                if summary
            ]
            if not current_notices:
                answer = ""
                break
    else:
        answer = _generate_answer(model, question, notices, max_tokens=240)

    if (
        notices
        and is_broad_summary_request(question)
        and answer.strip().lower().strip("'\". ") == NO_MATCH_ANSWER.lower()
    ):
        return _fallback_broad_summary(notices)
    return answer or NO_MATCH_ANSWER

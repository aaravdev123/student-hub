"""Parse school-message exports, chunk records, and persist local embeddings."""

import hashlib
import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

EMBEDDING_MODEL = "sentence-transformers/all-MiniLM-L6-v2"
TEXT_FIELDS = ("text", "content", "message", "body", "notice", "description")
SENDER_FIELDS = ("sender", "author", "teacher", "from")
TIME_FIELDS = ("timestamp", "datetime", "posted_at", "postedAt", "date", "time")

_BRACKETED_CHAT_LINE = re.compile(
    r"^\[(?P<timestamp>[^\]]+)\]\s*(?P<sender>[^:]+):\s*(?P<text>.*)$"
)
_DASH_CHAT_LINE = re.compile(
    r"^(?P<timestamp>\d{1,4}[/-]\d{1,2}[/-]\d{2,4},?\s+\d{1,2}:\d{2}(?:\s*[AP]M)?)"
    r"\s+-\s+(?P<sender>[^:]+):\s*(?P<text>.*)$",
    re.IGNORECASE,
)
_SENDER_CHAT_LINE = re.compile(r"^(?P<sender>[^:\n]{1,60}):\s*(?P<text>\S.*)$")


def _is_emoji_codepoint(character: str) -> bool:
    """Return whether a character belongs to common emoji or emoji-joiner ranges."""
    codepoint = ord(character)
    return (
        0x1F000 <= codepoint <= 0x1FAFF
        or 0x2600 <= codepoint <= 0x27BF
        or 0x2300 <= codepoint <= 0x23FF
        or 0x2B00 <= codepoint <= 0x2BFF
        or 0x1F1E6 <= codepoint <= 0x1F1FF
        or 0x1F3FB <= codepoint <= 0x1F3FF
        or codepoint in (0x200D, 0x20E3, 0xFE0E, 0xFE0F)
    )


def is_emoji_only(text: str) -> bool:
    """Detect pure emoji reactions without discarding ordinary punctuation or words."""
    visible = [character for character in text if not character.isspace()]
    return bool(visible) and all(_is_emoji_codepoint(character) for character in visible)


def clean_text(text: str) -> str:
    """Remove blank and emoji-only lines while retaining meaningful line breaks."""
    lines = []
    for line in text.splitlines():
        cleaned = line.strip()
        if cleaned and not is_emoji_only(cleaned):
            lines.append(cleaned)
    return "\n".join(lines)


def _first_string(item: Dict[str, Any], keys: Sequence[str]) -> Optional[str]:
    for key in keys:
        value = item.get(key)
        if value is not None and str(value).strip():
            return str(value).strip()
    return None


def _record_from_mapping(item: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    text = _first_string(item, TEXT_FIELDS)
    title = _first_string(item, ("title", "subject", "heading"))
    if title and text and title.lower() not in text.lower():
        text = "{}: {}".format(title, text)
    elif title and not text:
        text = title
    if not text:
        return None

    text = clean_text(text)
    if not text:
        return None

    metadata = {
        str(key): value
        for key, value in item.items()
        if key not in TEXT_FIELDS
        and key not in SENDER_FIELDS
        and key not in TIME_FIELDS
        and key not in ("id",)
        and isinstance(value, (str, int, float, bool))
    }
    return {
        "id": str(item.get("id", "")),
        "text": text,
        "sender": _first_string(item, SENDER_FIELDS),
        "timestamp": _first_string(item, TIME_FIELDS),
        "metadata": metadata,
    }


def _json_records(value: Any) -> List[Dict[str, Any]]:
    """Extract records from common arrays and wrapped JSON export shapes."""
    if isinstance(value, list):
        records = []
        for entry in value:
            if isinstance(entry, dict):
                record = _record_from_mapping(entry)
                if record:
                    records.append(record)
                else:
                    records.extend(_json_records(entry))
            elif isinstance(entry, str):
                records.extend(parse_text_export(entry))
        return records

    if isinstance(value, dict):
        for key in ("messages", "notices", "announcements", "items", "records", "data"):
            nested = value.get(key)
            if isinstance(nested, (list, dict)):
                records = _json_records(nested)
                if records:
                    return records
        record = _record_from_mapping(value)
        if record:
            return [record]
        records = []
        for nested in value.values():
            if isinstance(nested, (list, dict)):
                records.extend(_json_records(nested))
        return records
    if isinstance(value, str):
        return parse_text_export(value)
    return []


def _chat_fields(line: str) -> Optional[Dict[str, str]]:
    match = _BRACKETED_CHAT_LINE.match(line) or _DASH_CHAT_LINE.match(line)
    if not match:
        if line.lower().startswith(("http://", "https://")):
            return None
        match = _SENDER_CHAT_LINE.match(line)
        if not match:
            return None
    return {
        "timestamp": (match.groupdict().get("timestamp") or "").strip(),
        "sender": match.group("sender").strip(),
        "text": match.group("text").strip(),
    }


def parse_text_export(raw_text: str) -> List[Dict[str, Any]]:
    """Parse plain text and common WhatsApp-style chat exports."""
    records: List[Dict[str, Any]] = []
    current: Optional[Dict[str, Any]] = None

    def flush() -> None:
        nonlocal current
        if current is None:
            return
        current["text"] = clean_text(str(current.get("text", "")))
        if current["text"]:
            records.append(current)
        current = None

    for raw_line in raw_text.splitlines():
        line = raw_line.strip()
        if not line:
            flush()
            continue
        if is_emoji_only(line):
            continue

        chat_fields = _chat_fields(line)
        if chat_fields:
            flush()
            current = {
                "id": "",
                "text": chat_fields["text"],
                "sender": chat_fields["sender"],
                "timestamp": chat_fields["timestamp"],
                "metadata": {},
            }
        elif current is None:
            current = {
                "id": "",
                "text": line,
                "sender": None,
                "timestamp": None,
                "metadata": {},
            }
        else:
            current["text"] = "{}\n{}".format(current["text"], line)

    flush()
    return records


def load_notice_file(path: Path) -> Tuple[List[Dict[str, Any]], str]:
    """Load a UTF-8 text or JSON export and return records plus a content hash."""
    resolved = path.expanduser().resolve()
    raw_bytes = resolved.read_bytes()
    raw_text = raw_bytes.decode("utf-8-sig")
    if resolved.suffix.lower() == ".json":
        records = _json_records(json.loads(raw_text))
    elif resolved.suffix.lower() == ".txt":
        records = parse_text_export(raw_text)
    else:
        raise ValueError("Choose a .txt or .json file.")
    if not records:
        raise ValueError("No readable notices or messages were found in that file.")
    return records, hashlib.sha256(raw_bytes).hexdigest()


def chunk_records(
    records: Sequence[Dict[str, Any]],
    max_characters: int = 1200,
) -> List[Dict[str, Any]]:
    """Split long notices into searchable chunks while copying their metadata."""
    if max_characters < 100:
        raise ValueError("max_characters must be at least 100.")

    chunks: List[Dict[str, Any]] = []
    for record_index, record in enumerate(records):
        text = clean_text(str(record.get("text", "")))
        if not text:
            continue
        words = text.split()
        parts: List[str] = []
        current_words: List[str] = []
        current_length = 0
        for word in words:
            if len(word) > max_characters:
                if current_words:
                    parts.append(" ".join(current_words))
                    current_words = []
                    current_length = 0
                parts.extend(
                    word[offset : offset + max_characters]
                    for offset in range(0, len(word), max_characters)
                )
                continue
            extra_length = len(word) + (1 if current_words else 0)
            if current_words and current_length + extra_length > max_characters:
                parts.append(" ".join(current_words))
                current_words = []
                current_length = 0
            current_words.append(word)
            current_length += len(word) + (1 if len(current_words) > 1 else 0)
        if current_words:
            parts.append(" ".join(current_words))

        base_id = str(record.get("id") or "record-{}".format(record_index + 1))
        for chunk_index, part in enumerate(parts):
            chunk = dict(record)
            chunk["id"] = "{}#{}".format(base_id, chunk_index + 1)
            chunk["parent_id"] = base_id
            chunk["chunk_index"] = chunk_index
            chunk["text"] = part
            chunks.append(chunk)
    return chunks


def index_matches_source(index_path: Path, source_hash: str) -> bool:
    """Return whether an existing local index was built from the same source."""
    if not index_path.is_file():
        return False
    try:
        import numpy as np
    except ImportError as error:
        raise RuntimeError(
            "Install the local assistant dependencies with "
            "`python -m pip install -r student_notice_assistant/requirements.txt`."
        ) from error

    try:
        with np.load(str(index_path), allow_pickle=False) as archive:
            metadata = json.loads(str(archive["metadata"].item()))
        return (
            metadata.get("source_sha256") == source_hash
            and metadata.get("model_name") == EMBEDDING_MODEL
        )
    except (OSError, KeyError, ValueError):
        return False


def ingest_records(
    records: Sequence[Dict[str, Any]],
    index_path: Path,
    source_hash: Optional[str] = None,
    model_name: str = EMBEDDING_MODEL,
    max_characters: int = 1200,
) -> int:
    """Embed and atomically save records, metadata, and source fingerprint."""
    chunks = chunk_records(records, max_characters=max_characters)
    if not chunks:
        raise ValueError("No non-empty records are available to index.")

    try:
        import numpy as np
        from sentence_transformers import SentenceTransformer
    except ImportError as error:
        raise RuntimeError(
            "Install the local assistant dependencies with "
            "`python -m pip install -r student_notice_assistant/requirements.txt`."
        ) from error

    encoder = SentenceTransformer(model_name)
    texts = []
    for record in chunks:
        searchable = []
        if record.get("timestamp"):
            searchable.append("Date: {}".format(record["timestamp"]))
        if record.get("sender"):
            searchable.append("Sender: {}".format(record["sender"]))
        metadata = record.get("metadata", {})
        if isinstance(metadata, dict):
            for key in ("subject", "category", "title"):
                value = metadata.get(key)
                if value:
                    searchable.append("{}: {}".format(key.title(), value))
        searchable.append(str(record["text"]))
        texts.append("\n".join(searchable))

    embeddings = encoder.encode(
        texts,
        convert_to_numpy=True,
        normalize_embeddings=True,
        show_progress_bar=False,
    )
    index_metadata = {
        "model_name": model_name,
        "source_sha256": source_hash,
        "records": chunks,
    }

    index_path = index_path.expanduser().resolve()
    index_path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = index_path.with_name(index_path.name + ".tmp")
    try:
        with temporary_path.open("wb") as output:
            np.savez_compressed(
                output,
                embeddings=np.asarray(embeddings, dtype=np.float32),
                metadata=np.asarray(json.dumps(index_metadata, ensure_ascii=False)),
            )
        os.replace(str(temporary_path), str(index_path))
    finally:
        if temporary_path.exists():
            temporary_path.unlink()
    return len(chunks)

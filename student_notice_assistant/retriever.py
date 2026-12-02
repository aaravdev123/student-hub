"""Local cosine-similarity retrieval over the persisted notice index."""

import json
import math
import re
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from .ingest import EMBEDDING_MODEL


def is_broad_summary_request(question: str) -> bool:
    """Identify requests to summarize the full message/notice collection."""
    asks_for_summary = re.search(
        r"\b(?:summari[sz]e|summary|recap|overview|brief)\b",
        question,
        re.IGNORECASE,
    )
    asks_for_everything = re.search(
        r"\b(?:all|every)\b.{0,100}\b(?:msgs?|messages?|notices?|announcements?|records?)\b",
        question,
        re.IGNORECASE,
    )
    return bool(asks_for_summary and asks_for_everything)


def _summary_sender_tokens(question: str) -> List[str]:
    """Extract a teacher name from common targeted all-message summary wording."""
    patterns = (
        r"\ball\s+(?:of\s+)?(?:the\s+)?(.+?)\s+(?:msgs?|messages?)\b",
        r"\b(?:msgs?|messages?)\s+(?:from|by)\s+(.+?)(?:[?.!,]|$)",
    )
    honorifics = {
        "all", "every", "the", "of", "my", "teacher", "teachers",
        "message", "messages", "msg", "msgs", "mam", "maam", "madam",
        "sir", "mr", "mrs", "ms", "miss", "dr",
    }
    for pattern in patterns:
        match = re.search(pattern, question, re.IGNORECASE)
        if not match:
            continue
        words = re.findall(r"[a-z0-9]+", match.group(1).lower().replace("'", ""))
        tokens = [word for word in words if word not in honorifics]
        if tokens:
            return tokens
    return []


def _relative_homework_deadline(
    question: str,
    today: Optional[date] = None,
) -> Optional[tuple[date, str]]:
    """Resolve explicit homework questions about overdue work, today, or tomorrow."""
    if not re.search(r"\b(?:homework|assignments?)\b", question, re.IGNORECASE):
        return None
    reference = today or date.today()
    if re.search(r"\boverdue\b", question, re.IGNORECASE):
        return reference, "overdue"
    if re.search(r"\btomorrow\b", question, re.IGNORECASE):
        return reference + timedelta(days=1), "tomorrow"
    if re.search(r"\btoday\b", question, re.IGNORECASE):
        return reference, "today"
    return None


def cosine_similarity(left: Sequence[float], right: Sequence[float]) -> float:
    """Compute cosine similarity for two vectors without requiring a specific array type."""
    if len(left) != len(right) or len(left) == 0:
        return 0.0
    dot_product = sum(float(a) * float(b) for a, b in zip(left, right))
    left_norm = math.sqrt(sum(float(value) ** 2 for value in left))
    right_norm = math.sqrt(sum(float(value) ** 2 for value in right))
    if left_norm == 0.0 or right_norm == 0.0:
        return 0.0
    return dot_product / (left_norm * right_norm)


class NoticeRetriever:
    """Load a local vector index and return only sufficiently relevant records."""

    def __init__(
        self,
        index_path: Path,
        threshold: float = 0.35,
        top_k: int = 5,
        model_name: str = EMBEDDING_MODEL,
        encoder: Optional[Any] = None,
    ) -> None:
        if not -1.0 <= threshold <= 1.0:
            raise ValueError("threshold must be between -1 and 1.")
        if top_k < 1:
            raise ValueError("top_k must be at least 1.")

        self.index_path = index_path.expanduser().resolve()
        self.threshold = threshold
        self.top_k = top_k
        self.model_name = model_name
        self._encoder = encoder
        self._embeddings, self._records = self._load_index()

    def _load_index(self) -> Any:
        try:
            import numpy as np
        except ImportError as error:
            raise RuntimeError(
                "Install the local assistant dependencies with "
                "`python -m pip install -r student_notice_assistant/requirements.txt`."
            ) from error

        if not self.index_path.is_file():
            raise FileNotFoundError("Notice index not found: {}".format(self.index_path))
        with np.load(str(self.index_path), allow_pickle=False) as archive:
            embeddings = np.asarray(archive["embeddings"], dtype=np.float32)
            metadata = json.loads(str(archive["metadata"].item()))

        records = metadata.get("records")
        if not isinstance(records, list) or not records:
            raise ValueError("The notice index does not contain any records.")
        if embeddings.ndim != 2 or embeddings.shape[0] != len(records):
            raise ValueError("The notice index has inconsistent embedding and metadata counts.")
        if metadata.get("model_name") != self.model_name:
            raise ValueError(
                "The index uses a different embedding model; re-ingest the source file."
            )
        return embeddings, records

    def _get_encoder(self) -> Any:
        if self._encoder is None:
            try:
                from sentence_transformers import SentenceTransformer
            except ImportError as error:
                raise RuntimeError(
                    "Install the local assistant dependencies with "
                    "`python -m pip install -r student_notice_assistant/requirements.txt`."
                ) from error
            self._encoder = SentenceTransformer(self.model_name)
        return self._encoder

    def retrieve(self, question: str) -> List[Dict[str, Any]]:
        """Return the highest-scoring notices at or above the relevance threshold."""
        if not question.strip():
            return []
        if is_broad_summary_request(question):
            sender_tokens = _summary_sender_tokens(question)
            if sender_tokens:
                matching = []
                for record in self._records:
                    metadata = record.get("metadata")
                    if not isinstance(metadata, dict) or metadata.get("kind") != "teacher message":
                        continue
                    sender = re.findall(
                        r"[a-z0-9]+",
                        str(record.get("sender") or "").lower().replace("'", ""),
                    )
                    if set(sender_tokens).issubset(sender):
                        matching.append(dict(record))
                return matching
            return [dict(record) for record in self._records]

        deadline = _relative_homework_deadline(question)
        if deadline:
            target_date, relative_label = deadline
            matches = []
            for record in self._records:
                metadata = record.get("metadata")
                if not isinstance(metadata, dict) or metadata.get("kind") != "homework":
                    continue
                status = str(metadata.get("status") or "").casefold()
                if status in ("completed", "submitted"):
                    continue
                try:
                    due_date = date.fromisoformat(str(metadata.get("due_date", ""))[:10])
                except ValueError:
                    continue
                if (
                    due_date >= target_date
                    if relative_label == "overdue"
                    else due_date != target_date
                ):
                    continue
                match = dict(record)
                match["metadata"] = dict(metadata, deadline_relation=relative_label)
                match["similarity"] = 1.0
                matches.append(match)
            return matches[: self.top_k]

        query_embedding = self._get_encoder().encode(
            [question],
            convert_to_numpy=True,
            normalize_embeddings=True,
            show_progress_bar=False,
        )[0]
        scored = []
        for index, record in enumerate(self._records):
            score = cosine_similarity(query_embedding, self._embeddings[index])
            if score >= self.threshold:
                match = dict(record)
                match["similarity"] = float(score)
                scored.append(match)
        scored.sort(key=lambda item: item["similarity"], reverse=True)
        return scored[: self.top_k]

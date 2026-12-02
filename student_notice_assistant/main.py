"""Interactive CLI for local school-notice ingestion and question answering."""

import hashlib
from pathlib import Path
from typing import List

from .condenser import NO_MATCH_ANSWER, answer_question
from .ingest import (
    index_matches_source,
    ingest_records,
    load_notice_file,
    parse_text_export,
)
from .retriever import NoticeRetriever

INDEX_PATH = Path.home() / ".student_hub_notice_assistant" / "notice_index.npz"


def _read_pasted_messages() -> str:
    print("Paste messages below. Enter END on its own line when finished:")
    lines: List[str] = []
    while True:
        try:
            line = input()
        except EOFError:
            break
        if line.strip().upper() == "END":
            break
        lines.append(line)
    return "\n".join(lines)


def _ingest_pasted_messages() -> bool:
    raw_text = _read_pasted_messages()
    records = parse_text_export(raw_text)
    if not records:
        print("No readable notices or messages were found.")
        return False
    source_hash = hashlib.sha256(raw_text.encode("utf-8")).hexdigest()
    try:
        count = ingest_records(records, INDEX_PATH, source_hash=source_hash)
    except (OSError, RuntimeError, ValueError) as error:
        print("Could not index those messages: {}".format(error))
        return False
    print("Indexed {} notice/message chunk(s) locally.".format(count))
    return True


def _ingest_file() -> bool:
    raw_path = input("Path to a .txt or .json file: ").strip().strip('"')
    if not raw_path:
        print("No file path provided.")
        return False
    try:
        records, source_hash = load_notice_file(Path(raw_path))
        if index_matches_source(INDEX_PATH, source_hash):
            print("This file is already indexed; reusing its saved embeddings.")
            return True
        count = ingest_records(records, INDEX_PATH, source_hash=source_hash)
        print("Indexed {} notice/message chunk(s) locally.".format(count))
        return True
    except (OSError, RuntimeError, ValueError) as error:
        print("Could not load that source: {}".format(error))
        return False


def _select_source() -> bool:
    while True:
        print("\n1) Load a .txt/.json file")
        print("2) Paste raw messages")
        print("3) Use the existing local index")
        print("4) Exit")
        choice = input("Choose an option: ").strip()
        if choice == "1":
            if _ingest_file():
                return True
        elif choice == "2":
            if _ingest_pasted_messages():
                return True
        elif choice == "3":
            if INDEX_PATH.is_file():
                return True
            print("No saved index exists yet.")
        elif choice == "4":
            return False
        else:
            print("Choose 1, 2, 3, or 4.")


def main() -> None:
    """Load or create the index, then answer multiple questions in a loop."""
    print("Student Notice Assistant (local-only)")
    print("School messages and questions are not sent to an inference API.")
    if not _select_source():
        return

    try:
        retriever = NoticeRetriever(INDEX_PATH)
    except (FileNotFoundError, OSError, RuntimeError, ValueError) as error:
        print("Could not open the local index: {}".format(error))
        return

    print("\nAsk questions about the indexed notices. Enter /exit to quit.")
    while True:
        try:
            question = input("\nYou: ").strip()
        except EOFError:
            break
        if question.lower() in ("/exit", "exit", "quit"):
            break
        if not question:
            continue

        try:
            matches = retriever.retrieve(question)
            if not matches:
                print("Assistant: {}".format(NO_MATCH_ANSWER))
                continue
            print("Assistant: {}".format(answer_question(question, matches)))
        except (OSError, RuntimeError, ValueError) as error:
            print("Assistant error: {}".format(error))


if __name__ == "__main__":
    main()

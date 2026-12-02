import unittest
import json
import tempfile
from pathlib import Path

from student_notice_assistant.ingest import (
    chunk_records,
    clean_text,
    is_emoji_only,
    load_notice_file,
    parse_text_export,
)


class IngestTests(unittest.TestCase):
    def test_removes_blank_and_pure_emoji_lines_but_keeps_message_text(self):
        cleaned = clean_text("Due tomorrow\n\n🎉👍\nBring your notebook")
        self.assertEqual(cleaned, "Due tomorrow\nBring your notebook")
        self.assertTrue(is_emoji_only("🎉👍"))
        self.assertFalse(is_emoji_only("Bring a 🎉 chart"))

    def test_parses_sender_and_timestamp_from_chat_export(self):
        records = parse_text_export(
            "[12/1/26, 9:12 PM] Teacher: Bring your notebook.\n"
            "[12/1/26, 9:13 PM] Student: 👍\n"
            "[12/1/26, 9:14 PM] Teacher: Submit it tomorrow."
        )
        self.assertEqual(len(records), 2)
        self.assertEqual(records[0]["sender"], "Teacher")
        self.assertEqual(records[0]["timestamp"], "12/1/26, 9:12 PM")
        self.assertEqual(records[1]["text"], "Submit it tomorrow.")

    def test_parses_sender_without_timestamp_and_json_metadata(self):
        text_records = parse_text_export("Teacher: Bring your notebook.")
        self.assertEqual(text_records[0]["sender"], "Teacher")

        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "notices.json"
            source.write_text(json.dumps({
                "messages": [{
                    "sender": "Teacher",
                    "timestamp": "2026-12-01T10:00:00",
                    "subject": "Science",
                    "content": "Bring a model.",
                }],
            }), encoding="utf-8")
            records, source_hash = load_notice_file(source)
        self.assertEqual(records[0]["sender"], "Teacher")
        self.assertEqual(records[0]["timestamp"], "2026-12-01T10:00:00")
        self.assertEqual(records[0]["metadata"]["subject"], "Science")
        self.assertEqual(len(source_hash), 64)

    def test_chunks_long_records_and_preserves_metadata(self):
        record = {
            "id": "notice-1",
            "text": " ".join(["instruction"] * 30),
            "sender": "Teacher",
            "timestamp": "2026-12-01",
            "metadata": {"subject": "Science"},
        }
        chunks = chunk_records([record], max_characters=100)
        self.assertGreater(len(chunks), 1)
        self.assertEqual(chunks[0]["sender"], "Teacher")
        self.assertEqual(chunks[0]["metadata"]["subject"], "Science")
        self.assertEqual(chunks[0]["parent_id"], "notice-1")


if __name__ == "__main__":
    unittest.main()

import unittest
import json
import tempfile
from datetime import date
from pathlib import Path
from unittest.mock import patch

import numpy as np

from student_notice_assistant.ingest import EMBEDDING_MODEL
from student_notice_assistant.retriever import (
    NoticeRetriever,
    _relative_homework_deadline,
    cosine_similarity,
    is_broad_summary_request,
)
import student_notice_assistant.condenser as condenser
from student_notice_assistant.condenser import _fallback_broad_summary, _record_batches


class SimilarityTests(unittest.TestCase):
    def test_cosine_similarity_handles_normal_and_zero_vectors(self):
        self.assertAlmostEqual(cosine_similarity([1.0, 0.0], [1.0, 0.0]), 1.0)
        self.assertAlmostEqual(cosine_similarity([1.0, 0.0], [0.0, 1.0]), 0.0)
        self.assertEqual(cosine_similarity([0.0, 0.0], [1.0, 0.0]), 0.0)
        self.assertEqual(cosine_similarity([1.0], [1.0, 2.0]), 0.0)

    def test_detects_broad_summary_requests(self):
        self.assertTrue(is_broad_summary_request("SUMMARISE ALL MSGS IN 5 LINES"))
        self.assertTrue(is_broad_summary_request("Give me an overview of all the notices"))
        self.assertFalse(is_broad_summary_request("Summarise the maths homework message"))

    def test_resolves_today_and_tomorrow_homework_deadline_questions(self):
        today = date(2026, 12, 1)

        self.assertEqual(
            _relative_homework_deadline("What homework do I have tomorrow?", today),
            (date(2026, 12, 2), "tomorrow"),
        )
        self.assertEqual(
            _relative_homework_deadline("Which assignments are due today?", today),
            (today, "today"),
        )
        self.assertEqual(
            _relative_homework_deadline("Which assignments are overdue?", today),
            (today, "overdue"),
        )
        self.assertIsNone(_relative_homework_deadline("What do I have tomorrow?", today))

    def test_retrieves_due_tomorrow_homework_without_semantic_embedding(self):
        class EncoderMustNotRun:
            def encode(self, *args, **kwargs):
                raise AssertionError(
                    "Structured deadline lookup should not encode the query: {}".format(
                        (args, kwargs)
                    )
                )

        records = [
            {
                "id": "tomorrow-homework",
                "text": "Mathematics: Exercise 2A",
                "metadata": {
                    "kind": "homework",
                    "subject": "Mathematics",
                    "title": "Exercise 2A",
                    "due_date": "2026-12-02",
                    "status": "pending",
                },
            },
            {
                "id": "completed-homework",
                "text": "Science: Worksheet",
                "metadata": {
                    "kind": "homework",
                    "subject": "Science",
                    "title": "Worksheet",
                    "due_date": "2026-12-02",
                    "status": "completed",
                },
            },
            {
                "id": "other-date",
                "text": "English: Reading",
                "metadata": {
                    "kind": "homework",
                    "subject": "English",
                    "title": "Reading",
                    "due_date": "2026-12-03",
                    "status": "pending",
                },
            },
        ]
        with tempfile.TemporaryDirectory() as directory:
            index_path = Path(directory) / "index.npz"
            np.savez_compressed(
                str(index_path),
                embeddings=np.zeros((len(records), 2), dtype=np.float32),
                metadata=np.asarray(json.dumps({
                    "model_name": EMBEDDING_MODEL,
                    "records": records,
                })),
            )
            retriever = NoticeRetriever(
                index_path,
                encoder=EncoderMustNotRun(),
            )

            with patch(
                "student_notice_assistant.retriever._relative_homework_deadline",
                return_value=(date(2026, 12, 2), "tomorrow"),
            ):
                matches = retriever.retrieve("What homework do I have tomorrow?")

        self.assertEqual([record["id"] for record in matches], ["tomorrow-homework"])
        self.assertEqual(matches[0]["metadata"]["deadline_relation"], "tomorrow")

    def test_retrieves_only_uncompleted_overdue_assignments(self):
        records = [
            {
                "id": "overdue-homework",
                "text": "Mathematics: Exercise 1A",
                "metadata": {
                    "kind": "homework",
                    "subject": "Mathematics",
                    "title": "Exercise 1A",
                    "due_date": "2026-11-30",
                    "status": "pending",
                },
            },
            {
                "id": "completed-overdue-homework",
                "text": "Science: Worksheet",
                "metadata": {
                    "kind": "homework",
                    "subject": "Science",
                    "title": "Worksheet",
                    "due_date": "2026-11-29",
                    "status": "completed",
                },
            },
            {
                "id": "not-overdue",
                "text": "English: Reading",
                "metadata": {
                    "kind": "homework",
                    "subject": "English",
                    "title": "Reading",
                    "due_date": "2026-12-02",
                    "status": "pending",
                },
            },
        ]
        with tempfile.TemporaryDirectory() as directory:
            index_path = Path(directory) / "index.npz"
            np.savez_compressed(
                str(index_path),
                embeddings=np.zeros((len(records), 2), dtype=np.float32),
                metadata=np.asarray(json.dumps({
                    "model_name": EMBEDDING_MODEL,
                    "records": records,
                })),
            )
            retriever = NoticeRetriever(index_path, encoder=object())

            with patch(
                "student_notice_assistant.retriever._relative_homework_deadline",
                return_value=(date(2026, 12, 1), "overdue"),
            ):
                matches = retriever.retrieve("Which assignments are overdue?")

        self.assertEqual([record["id"] for record in matches], ["overdue-homework"])
        self.assertEqual(matches[0]["metadata"]["deadline_relation"], "overdue")

    def test_broad_summary_fallback_uses_source_sentences_and_skips_greetings(self):
        answer = _fallback_broad_summary([
            {"text": "Dear parents, SEA Mathematics is on 07/12/2026. Regards, Teacher"},
            {"text": "Bring your geometry notebook tomorrow."},
            {"text": "Thanks."},
        ])

        self.assertIn("SEA Mathematics is on 07/12/2026.", answer)
        self.assertIn("Bring your geometry notebook tomorrow.", answer)
        self.assertNotIn("Dear parents", answer)
        self.assertNotIn("Thanks.", answer)
        self.assertLessEqual(len(answer.splitlines()), 5)

    def test_condenser_uses_local_chat_model_response(self):
        class FakeModel:
            def create_chat_completion(self, **kwargs):
                self.messages = kwargs["messages"]
                return {"choices": [{"message": {"content": "Direct answer: Bring a model."}}]}

        model = FakeModel()
        previous_model = condenser._MODEL
        condenser._MODEL = model
        try:
            answer = condenser.answer_question(
                "What do I need to bring?",
                [{"text": "Bring a model.", "sender": "Teacher"}],
            )
        finally:
            condenser._MODEL = previous_model

        self.assertEqual(answer, "Direct answer: Bring a model.")
        self.assertIn("ONLY using the provided", model.messages[0]["content"])

    def test_tomorrow_homework_answer_uses_assignment_fields_without_loading_model(self):
        previous_model = condenser._MODEL
        condenser._MODEL = None
        try:
            answer = condenser.answer_question(
                "What homework do I have tomorrow?",
                [{
                    "text": "Mathematics: Exercise 2A",
                    "metadata": {
                        "kind": "homework",
                        "subject": "Mathematics",
                        "title": "Exercise 2A",
                        "due_date": "2026-12-02",
                        "deadline_relation": "tomorrow",
                    },
                }],
            )
        finally:
            condenser._MODEL = previous_model

        self.assertIn("1 homework assignment due tomorrow", answer)
        self.assertIn("Mathematics: Exercise 2A (due 2026-12-02)", answer)
        self.assertIsNone(condenser._MODEL)

    def test_overdue_homework_answer_uses_assignment_fields_without_loading_model(self):
        previous_model = condenser._MODEL
        condenser._MODEL = None
        try:
            answer = condenser.answer_question(
                "Which assignments are overdue?",
                [{
                    "text": "Mathematics: Exercise 1A",
                    "metadata": {
                        "kind": "homework",
                        "subject": "Mathematics",
                        "title": "Exercise 1A",
                        "due_date": "2026-11-30",
                        "deadline_relation": "overdue",
                    },
                }],
            )
            self.assertIsNone(condenser._MODEL)
        finally:
            condenser._MODEL = previous_model

        self.assertIn("1 overdue homework assignment", answer)
        self.assertIn("Mathematics: Exercise 1A (overdue; due 2026-11-30)", answer)

    def test_overdue_homework_answer_explains_when_no_saved_task_matches(self):
        answer = condenser.answer_question(
            "Which assignments are overdue?",
            [],
        )

        self.assertIn(
            "No overdue homework assignments were found in the synced records.",
            answer,
        )

    def test_long_broad_summary_is_reduced_in_small_model_context_batches(self):
        class FakeModel:
            def __init__(self):
                self.calls = 0

            def create_chat_completion(self, **kwargs):
                self.calls += 1
                return {"choices": [{"message": {"content": "Summary {}.".format(self.calls)}}]}

        model = FakeModel()
        previous_model = condenser._MODEL
        condenser._MODEL = model
        notices = [{"text": "School notice detail " * 60} for _ in range(12)]
        try:
            answer = condenser.answer_question(
                "Summarise all messages in 5 lines",
                notices,
            )
        finally:
            condenser._MODEL = previous_model

        self.assertIn("Summary", answer)
        self.assertGreater(model.calls, 2)
        self.assertGreater(len(_record_batches(notices)), 1)

    def test_cosine_similarity_does_not_use_array_truthiness(self):
        class ArrayLike(list):
            def __bool__(self):
                raise ValueError("Array truth value is ambiguous")

        self.assertAlmostEqual(
            cosine_similarity(ArrayLike([1.0, 0.0]), ArrayLike([1.0, 0.0])),
            1.0,
        )


if __name__ == "__main__":
    unittest.main()

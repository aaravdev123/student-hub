import unittest
from datetime import date, timedelta
from unittest.mock import patch

from student_notice_assistant import api
from student_notice_assistant.api import StudentHubAnswerRequest, build_records


class StudentHubApiTests(unittest.TestCase):
    def test_build_records_includes_academic_records_but_excludes_student_replies(self):
        request = StudentHubAnswerRequest(
            question="What do I need to finish?",
            assignments=[{
                "id": "hw-1",
                "subject": "Mathematics",
                "title": "Exercise 2A",
                "description": "Complete questions 4 and 5.",
                "dueDate": "2026-12-03",
                "status": "pending",
                "materials": ["Math notebook"],
                "originalUrl": "https://school.example/assignment",
            }],
            messages=[
                {
                    "id": "teacher-1",
                    "teacher": "Pooja Sahni",
                    "sender": "Pooja Sahni",
                    "subject": "Mathematics",
                    "content": "Bring your geometry notebook.",
                    "readState": "unread",
                    "originalUrl": "https://school.example/message",
                },
                {
                    "id": "student-1",
                    "teacher": "Pooja Sahni",
                    "sender": "Student",
                    "content": "Thanks.",
                },
            ],
            announcements=[{
                "id": "notice-1",
                "title": "School exhibition",
                "content": "The exhibition is on Friday.",
            }],
        )

        records = build_records(request)

        self.assertEqual(len(records), 3)
        self.assertIn("2026-12-03", records[0]["text"])
        self.assertEqual(records[0]["metadata"]["title"], "Exercise 2A")
        self.assertEqual(records[0]["metadata"]["original_url"], "https://school.example/assignment")
        self.assertEqual(records[1]["sender"], "Pooja Sahni")
        self.assertEqual(records[1]["metadata"]["original_url"], "https://school.example/message")
        self.assertEqual(records[1]["metadata"]["read_state"], "unread")
        self.assertEqual(records[2]["metadata"]["kind"], "announcement")
        self.assertNotIn("Thanks.", " ".join(record["text"] for record in records))

    def test_api_answers_overdue_question_from_current_records_without_vector_index(self):
        due_date = (date.today() - timedelta(days=1)).isoformat()
        request = StudentHubAnswerRequest(
            question="Which assignments are overdue?",
            assignments=[{
                "id": "hw-1",
                "subject": "Mathematics",
                "title": "Exercise 2A",
                "dueDate": due_date,
                "status": "pending",
            }],
        )
        query_spec = {
            "intent": "homework",
            "time_range": "overdue",
            "status": "pending",
            "subject": None,
            "teacher": None,
            "category": None,
            "read_state": None,
            "keywords": [],
            "response_style": "list",
            "clarification": None,
        }

        with patch.object(api, "parse_query", return_value=query_spec):
            result = api.answer(request)

        self.assertIn("Mathematics: Exercise 2A", result["answer"])
        self.assertIn(due_date, result["answer"])
        self.assertEqual(result["available_records"], 1)
        self.assertEqual(result["matched_records"], 1)
        self.assertEqual(result["record_counts"]["homework"], 1)
        self.assertEqual(result["query_spec"], query_spec)

    def test_api_passes_conversation_context_and_available_names_to_parser(self):
        request = StudentHubAnswerRequest(
            question="What about Physics?",
            conversation_context=[{
                "question": "Show Mathematics homework",
                "query_spec": {
                    "intent": "homework",
                    "time_range": "all",
                    "status": "pending",
                    "subject": "Mathematics",
                    "teacher": None,
                    "category": None,
                    "read_state": None,
                    "keywords": [],
                    "response_style": "list",
                    "clarification": None,
                },
            }],
            assignments=[{
                "subject": "Physics",
                "title": "Motion worksheet",
                "dueDate": "2026-12-03",
                "status": "pending",
            }],
        )
        query_spec = {
            "intent": "homework",
            "time_range": "all",
            "status": "pending",
            "subject": "Physics",
            "teacher": None,
            "category": None,
            "read_state": None,
            "keywords": [],
            "response_style": "list",
            "clarification": None,
        }

        with patch.object(api, "parse_query", return_value=query_spec) as parse:
            result = api.answer(request)

        self.assertIn("Physics: Motion worksheet", result["answer"])
        parse.assert_called_once()
        self.assertEqual(parse.call_args.kwargs["conversation_context"], request.conversation_context)
        self.assertEqual(parse.call_args.kwargs["available_subjects"], ["Physics"])

    def test_api_end_to_end_common_questions_use_actual_student_hub_records(self):
        yesterday = (date.today() - timedelta(days=1)).isoformat()
        tomorrow = (date.today() + timedelta(days=1)).isoformat()
        base_request = {
            "assignments": [
                {
                    "id": "math-overdue",
                    "subject": "Mathematics",
                    "title": "Exercise 1A",
                    "dueDate": yesterday,
                    "status": "pending",
                },
                {
                    "id": "physics-overdue",
                    "subject": "Physics",
                    "title": "Motion worksheet",
                    "dueDate": yesterday,
                    "status": "pending",
                },
                {
                    "id": "math-tomorrow",
                    "subject": "Mathematics",
                    "title": "Exercise 2A",
                    "dueDate": tomorrow,
                    "status": "pending",
                },
            ],
            "messages": [
                {
                    "id": "pooja-message",
                    "teacher": "Pooja Sahni",
                    "sender": "Pooja Sahni",
                    "subject": "Mathematics",
                    "content": "Bring your geometry notebook.",
                    "postedAt": "2026-12-01",
                },
                {
                    "id": "anu-message",
                    "teacher": "Anu Nair",
                    "sender": "Anu Nair",
                    "subject": "Science",
                    "content": "The test is next week.",
                    "postedAt": "2026-12-01",
                },
            ],
        }

        with patch(
            "student_notice_assistant.condenser._load_model",
            side_effect=AssertionError("Common questions should not load a model."),
        ):
            overdue = api.answer(StudentHubAnswerRequest(
                question="Which assignments are overdue?",
                **base_request,
            ))
            follow_up = api.answer(StudentHubAnswerRequest(
                question="What about Physics?",
                conversation_context=[{
                    "question": "Which assignments are overdue?",
                    "query_spec": overdue["query_spec"],
                }],
                **base_request,
            ))
            teacher_summary = api.answer(StudentHubAnswerRequest(
                question="Summarise all Pooja Mam msgs",
                **base_request,
            ))

        self.assertIn("Mathematics: Exercise 1A", overdue["answer"])
        self.assertNotIn("Exercise 2A", overdue["answer"])
        self.assertIn("Physics: Motion worksheet", follow_up["answer"])
        self.assertNotIn("Mathematics: Exercise 1A", follow_up["answer"])
        self.assertIn("Pooja Sahni", teacher_summary["answer"])
        self.assertIn("Bring your geometry notebook.", teacher_summary["answer"])
        self.assertNotIn("Anu Nair", teacher_summary["answer"])


if __name__ == "__main__":
    unittest.main()

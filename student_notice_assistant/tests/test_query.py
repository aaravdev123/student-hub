import json
import unittest
from datetime import date
from unittest.mock import patch

from student_notice_assistant.query import (
    QUERY_SCHEMA,
    QueryParseError,
    _query_grammar,
    execute_query,
    parse_query,
    validate_query_spec,
)


def query_spec(**overrides):
    spec = {
        "intent": "homework",
        "time_range": "all",
        "status": "pending",
        "subject": None,
        "teacher": None,
        "category": None,
        "read_state": None,
        "keywords": [],
        "response_style": "list",
        "clarification": None,
    }
    spec.update(overrides)
    return spec


class QueryValidationTests(unittest.TestCase):
    def test_strict_schema_rejects_unknown_fields_and_invalid_values(self):
        unknown_field = query_spec(unrecognized="write an essay")
        with self.assertRaises(QueryParseError):
            validate_query_spec(unknown_field)

        invalid_intent = query_spec(intent="write_essay")
        with self.assertRaises(QueryParseError):
            validate_query_spec(invalid_intent)

        invalid_clarification = query_spec(intent="clarify")
        with self.assertRaises(QueryParseError):
            validate_query_spec(invalid_clarification)

    def test_schema_compiles_to_constrained_json_grammar(self):
        grammar = _query_grammar()

        self.assertIsNotNone(grammar)
        self.assertFalse(QUERY_SCHEMA["additionalProperties"])

    def test_parser_passes_followup_filters_into_local_model_prompt(self):
        class FakeModel:
            def create_chat_completion(self, **kwargs):
                self.request = kwargs
                return {"choices": [{"message": {"content": json.dumps(query_spec(
                    subject="Physics",
                ))}}]}

        model = FakeModel()
        context = [{
            "question": "Show Mathematics homework",
            "query_spec": query_spec(subject="Mathematics"),
        }]

        parsed = parse_query(
            "What should I focus on, considering Physics?",
            conversation_context=context,
            available_subjects=["Physics"],
            model=model,
        )

        user_prompt = json.loads(model.request["messages"][1]["content"])
        self.assertEqual(parsed["subject"], "Physics")
        self.assertIsNotNone(model.request["grammar"])
        self.assertEqual(user_prompt["previous_turns"][0]["query_spec"]["subject"], "Mathematics")
        self.assertEqual(user_prompt["available_subjects"], ["Physics"])

    def test_parser_rejects_malformed_or_extra_model_output(self):
        class FakeModel:
            def create_chat_completion(self, **kwargs):
                self.request = kwargs
                return {"choices": [{"message": {"content": json.dumps(
                    query_spec(extra="ignored")
                )}}]}

        model = FakeModel()
        with self.assertRaises(QueryParseError):
            parse_query("Can you help me organize my day?", model=model)
        self.assertIsNotNone(model.request["grammar"])

    def test_main_student_questions_use_local_rules_without_loading_the_model(self):
        examples = [
            (
                "What homework do I have tomorrow?",
                {"intent": "homework", "time_range": "tomorrow", "status": "pending"},
            ),
            (
                "What do I need to complete today?",
                {"intent": "homework", "time_range": "today", "status": "pending"},
            ),
            (
                "Which assignments are overdue?",
                {"intent": "homework", "time_range": "overdue", "status": "pending"},
            ),
            (
                "Show Mathematics homework",
                {"intent": "homework", "subject": "Mathematics"},
            ),
            (
                "Show Maths homework",
                {"intent": "homework", "subject": "Mathematics"},
            ),
            (
                "What hw do I have tomorrow?",
                {"intent": "homework", "time_range": "tomorrow", "status": "pending"},
            ),
            (
                "Show my ws",
                {"intent": "homework", "keywords": ["worksheet"]},
            ),
            (
                "Summarise all Pooja Mam msgs",
                {
                    "intent": "teacher_messages",
                    "teacher": "Pooja Sahni",
                    "response_style": "summary",
                },
            ),
            (
                "Summarise my unread teacher messages",
                {"intent": "teacher_messages", "read_state": "unread"},
            ),
            (
                "What study materials have been uploaded?",
                {"intent": "teacher_messages", "category": "Study material"},
            ),
            (
                "What projects have been assigned?",
                {"intent": "projects"},
            ),
            (
                "When is my next class?",
                {"intent": "school_schedule"},
            ),
            (
                "Did I pass?",
                {"intent": "report_card"},
            ),
            (
                "Write me an essay about space",
                {"intent": "unsupported"},
            ),
        ]

        for question, expected in examples:
            with self.subTest(question=question):
                with patch(
                    "student_notice_assistant.condenser._load_model",
                    side_effect=AssertionError("Common questions should not load a model."),
                ):
                    result = parse_query(
                        question,
                        available_subjects=["Mathematics", "Physics"],
                        available_teachers=["Pooja Sahni", "Anu Nair"],
                    )
                for field, value in expected.items():
                    self.assertEqual(result[field], value)

    def test_requested_subject_abbreviations_match_saved_subject_names(self):
        examples = [
            ("Math", "Mathematics"),
            ("Maths", "Mathematics"),
            ("Calc", "Calculus"),
            ("Stats", "Statistics"),
            ("Bio", "Biology"),
            ("Chem", "Chemistry"),
            ("Orgo", "Organic Chemistry"),
            ("Phys", "Physics"),
            ("CS", "Computer Science"),
            ("CompSci", "Computer Science"),
            ("DSA", "Data Structures & Algorithms"),
            ("DBMS", "Database Management Systems"),
            ("OS", "Operating Systems"),
            ("AI / ML", "Artificial Intelligence / Machine Learning"),
            ("Eng", "English"),
            ("Lit", "Literature"),
            ("Hist", "History"),
            ("Geo", "Geography"),
            ("SST", "Social Studies"),
            ("Psych", "Psychology"),
            ("Soc", "Sociology"),
            ("Socio", "Sociology"),
            ("PolSci", "Political Science"),
            ("PoliSci", "Political Science"),
            ("Econ", "Economics"),
            ("Acct", "Accounting"),
            ("Acc", "Accounting"),
            ("Mgmt", "Management"),
            ("EVS", "Environmental Studies"),
            ("PE", "Physical Education"),
            ("PT", "Physical Education"),
            ("Engg", "Engineering"),
            ("Mech", "Mechanical Engineering"),
            ("ECE", "Electronics & Communication Engineering"),
            ("CSE", "Computer Science & Engineering"),
        ]

        for alias, subject in examples:
            with self.subTest(alias=alias):
                result = parse_query(
                    "Show {} homework".format(alias),
                    available_subjects=[subject],
                )
                self.assertEqual(result["intent"], "homework")
                self.assertEqual(result["subject"], subject)

    def test_subject_abbreviation_asks_when_saved_subjects_are_ambiguous(self):
        result = parse_query(
            "Show AI homework",
            available_subjects=["Artificial Intelligence", "Machine Learning"],
        )

        self.assertEqual(result["intent"], "clarify")
        self.assertIn("Which subject do you mean", result["clarification"])

    def test_worksheet_keyword_filters_homework_records(self):
        result = execute_query(
            query_spec(keywords=["worksheet"]),
            [
                {
                    "id": "worksheet",
                    "text": "Mathematics: Fractions worksheet",
                    "metadata": {
                        "kind": "homework",
                        "subject": "Mathematics",
                        "title": "Fractions worksheet",
                        "due_date": "2026-12-03",
                        "status": "pending",
                    },
                },
                {
                    "id": "exercise",
                    "text": "Mathematics: Exercise 2A",
                    "metadata": {
                        "kind": "homework",
                        "subject": "Mathematics",
                        "title": "Exercise 2A",
                        "due_date": "2026-12-03",
                        "status": "pending",
                        "original_url": "https://school.example/assignment",
                    },
                },
            ],
        )

        self.assertEqual(result["matched_records"], 1)
        self.assertIn("Fractions worksheet", result["answer"])
        self.assertNotIn("Exercise 2A", result["answer"])

    def test_followup_replaces_subject_and_preserves_prior_intent_and_filters(self):
        previous = query_spec(
            intent="homework",
            time_range="overdue",
            status="pending",
            subject="Mathematics",
        )

        result = parse_query(
            "What about Physics?",
            conversation_context=[{
                "question": "Which Mathematics assignments are overdue?",
                "query_spec": previous,
            }],
            available_subjects=["Physics"],
        )

        self.assertEqual(result["intent"], "homework")
        self.assertEqual(result["time_range"], "overdue")
        self.assertEqual(result["status"], "pending")
        self.assertEqual(result["subject"], "Physics")


class DeterministicQueryTests(unittest.TestCase):
    def test_teacher_message_response_removes_greeting_and_sign_off(self):
        result = execute_query(
            query_spec(intent="teacher_messages", status=None),
            [{
                "text": "Dear students,\nBring your notebook.\nWith regards,\nAnu S Nair",
                "sender": "Anu S Nair",
                "timestamp": "2026-12-01",
                "metadata": {
                    "kind": "teacher message",
                    "subject": "Mathematics",
                    "category": "General",
                },
            }],
            today=date(2026, 12, 1),
        )

        message = result["answer"].split("\n  ", 1)[1]
        self.assertEqual(message, "Bring your notebook.")
        self.assertNotIn("Dear students", message)
        self.assertNotIn("With regards", message)

    def test_combined_message_and_notice_response_removes_openings_and_closings(self):
        query = parse_query("Show my teacher messages and notices")
        records = [
            {
                "text": "Hello parents,\nBring your notebook.\nKind regards,\nPooja Sahni",
                "sender": "Pooja Sahni",
                "timestamp": "2026-12-01",
                "metadata": {
                    "kind": "teacher message",
                    "subject": "Mathematics",
                    "category": "General",
                },
            },
            {
                "text": "Dear students,\nClasses begin at 8:30 a.m.\nThank you for your consideration.\nSchool Office",
                "timestamp": "2026-12-01",
                "metadata": {"kind": "announcement"},
            },
        ]

        result = execute_query(query, records, today=date(2026, 12, 1))

        self.assertIn("Bring your notebook.", result["answer"])
        self.assertIn("Classes begin at 8:30 a.m.", result["answer"])
        for courtesy_text in (
            "Hello parents",
            "Kind regards",
            "Dear students",
            "Thank you for your consideration",
            "School Office",
        ):
            self.assertNotIn(courtesy_text, result["answer"])

    def test_messages_and_notices_are_separate_and_each_record_is_spaced(self):
        query = parse_query("Show my teacher messages and notices")
        records = [
            {
                "text": "Please review the fractions guide.",
                "sender": "Pooja Sahni",
                "timestamp": "2026-12-01",
                "metadata": {
                    "kind": "teacher message",
                    "subject": "Mathematics",
                    "category": "General",
                },
            },
            {
                "text": "Bring your geometry notebook.",
                "sender": "Anu Nair",
                "timestamp": "2026-11-30",
                "metadata": {
                    "kind": "teacher message",
                    "subject": "Mathematics",
                    "category": "General",
                },
            },
            {
                "text": "School will be closed on Friday.",
                "timestamp": "2026-12-01",
                "metadata": {"kind": "announcement"},
            },
            {
                "text": "Annual day begins at 5 PM.",
                "timestamp": "2026-11-29",
                "metadata": {"kind": "announcement"},
            },
        ]

        result = execute_query(query, records, today=date(2026, 12, 1))
        messages_section, notices_section = result["answer"].split(
            "\n\nNotices:\n", 1
        )

        self.assertEqual(query["intent"], "messages_and_notices")
        self.assertEqual(result["matched_records"], 4)
        self.assertTrue(messages_section.startswith("Messages:\n"))
        self.assertIn("Please review the fractions guide.", messages_section)
        self.assertIn("Bring your geometry notebook.", messages_section)
        self.assertNotIn("School will be closed", messages_section)
        self.assertEqual(messages_section.count("\n\n- "), 1)
        self.assertIn("School will be closed on Friday.", notices_section)
        self.assertIn("Annual day begins at 5 PM.", notices_section)
        self.assertEqual(notices_section.count("\n\n- "), 1)

    def test_homework_response_does_not_repeat_the_title_or_instruction(self):
        title = "Exercise 1A Q4 and 5 All parts Exercise 1B Q1 All parts"
        instruction = (
            "For all the above questions, write numbers given in the question "
            "before writing their answers."
        )
        description = "Mathematics : {} {}".format(title, instruction)
        result = execute_query(
            query_spec(),
            [
                {
                    "id": "stale-title",
                    "text": "Mathematics: {} {}".format(title, instruction),
                    "metadata": {
                        "kind": "homework",
                        "subject": "Mathematics",
                        "title": "{} {}...".format(title, instruction)[:120],
                        "due_date": "2026-06-03",
                        "status": "pending",
                        "description": description,
                        "instructions": description,
                    },
                },
                {
                    "id": "clean-title",
                    "text": "Mathematics: {} {}".format(title, instruction),
                    "metadata": {
                        "kind": "homework",
                        "subject": "Mathematics",
                        "title": title,
                        "due_date": "2026-06-03",
                        "status": "pending",
                        "description": description,
                        "instructions": description,
                    },
                },
            ],
            today=date(2026, 6, 1),
        )

        self.assertEqual(result["matched_records"], 1)
        self.assertEqual(result["answer"].count(title), 1)
        self.assertEqual(result["answer"].count(instruction), 1)

    def test_homework_and_notices_are_returned_in_separate_sections(self):
        query = parse_query("Show my homework and notices")
        records = [
            {
                "text": "Mathematics: Exercise 2A",
                "metadata": {
                    "kind": "homework",
                    "subject": "Mathematics",
                    "title": "Exercise 2A",
                    "due_date": "2026-12-03",
                    "status": "pending",
                },
            },
            {
                "text": "School will be closed on Friday.",
                "metadata": {
                    "kind": "announcement",
                    "title": "School closure",
                },
            },
        ]

        result = execute_query(query, records, today=date(2026, 12, 1))
        homework_section, notices_section = result["answer"].split("Notices:\n", 1)

        self.assertEqual(query["intent"], "homework_and_notices")
        self.assertEqual(result["matched_records"], 2)
        self.assertIn("Exercise 2A", homework_section)
        self.assertNotIn("School closure", homework_section)
        self.assertIn("\n\nNotices:\n", result["answer"])
        self.assertIn("School will be closed on Friday.", notices_section)
        self.assertNotIn("Matching", result["answer"])
        self.assertNotIn("Original:", result["answer"])
        self.assertNotIn("https://school.example/assignment", result["answer"])

        count_result = execute_query(
            dict(query, response_style="count"),
            records,
            today=date(2026, 12, 1),
        )
        self.assertIn("Homework: 1 assignment found.", count_result["answer"])
        self.assertIn("Notices: 1 notice found.", count_result["answer"])
        self.assertNotIn("Matching", count_result["answer"])

    def test_overdue_filter_uses_due_date_and_excludes_completed(self):
        records = [
            {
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

        result = execute_query(
            query_spec(time_range="overdue", status="completed"),
            records,
            today=date(2026, 12, 1),
        )

        self.assertEqual(result["matched_records"], 1)
        self.assertIn("Mathematics: Exercise 1A", result["answer"])
        self.assertNotIn("Science", result["answer"])
        self.assertNotIn("English", result["answer"])

    def test_upcoming_filter_resolves_relative_dates_and_sorts_nearest_first(self):
        records = [
            {
                "text": "Later assignment",
                "metadata": {
                    "kind": "homework",
                    "subject": "Science",
                    "title": "Later assignment",
                    "due_date": "2026-12-05",
                    "status": "pending",
                },
            },
            {
                "text": "Tomorrow assignment",
                "metadata": {
                    "kind": "homework",
                    "subject": "Math",
                    "title": "Tomorrow assignment",
                    "due_date": "2026-12-02",
                    "status": "pending",
                },
            },
            {
                "text": "Past assignment",
                "metadata": {
                    "kind": "homework",
                    "subject": "English",
                    "title": "Past assignment",
                    "due_date": "2026-11-30",
                    "status": "pending",
                },
            },
            {
                "text": "Completed assignment",
                "metadata": {
                    "kind": "homework",
                    "subject": "Art",
                    "title": "Completed assignment",
                    "due_date": "2026-12-03",
                    "status": "completed",
                },
            },
        ]

        result = execute_query(
            query_spec(time_range="upcoming"),
            records,
            today=date(2026, 12, 1),
        )

        self.assertEqual(result["matched_records"], 2)
        self.assertLess(
            result["answer"].index("Tomorrow assignment"),
            result["answer"].index("Later assignment"),
        )
        self.assertNotIn("Past assignment", result["answer"])
        self.assertNotIn("Completed assignment", result["answer"])

    def test_honorific_teacher_query_matches_messages_and_shows_source_excerpt(self):
        records = [
            {
                "text": "Bring your notebook.",
                "sender": "Pooja Sahni",
                "timestamp": "2026-11-30",
                "metadata": {
                    "kind": "teacher message",
                    "subject": "Mathematics",
                    "category": "Homework",
                },
            },
            {
                "text": "The project is due Friday.",
                "sender": "Anu Nair",
                "timestamp": "2026-11-29",
                "metadata": {
                    "kind": "teacher message",
                    "subject": "Science",
                    "category": "Project",
                },
            },
        ]

        result = execute_query(
            query_spec(
                intent="teacher_messages",
                time_range="all",
                status=None,
                teacher="Pooja Mam",
                response_style="summary",
            ),
            records,
            today=date(2026, 12, 1),
        )

        self.assertEqual(result["matched_records"], 1)
        self.assertIn("Pooja Sahni", result["answer"])
        self.assertIn("Bring your notebook.", result["answer"])
        self.assertNotIn("Anu Nair", result["answer"])

    def test_unread_query_explains_when_portal_does_not_expose_read_state(self):
        result = execute_query(
            query_spec(
                intent="teacher_messages",
                read_state="unread",
            ),
            [{
                "text": "Bring your notebook.",
                "sender": "Pooja Sahni",
                "metadata": {"kind": "teacher message"},
            }],
        )

        self.assertIn("does not expose a reliable read/unread state", result["answer"])

    def test_unread_query_filters_only_records_with_verified_unread_state(self):
        result = execute_query(
            query_spec(
                intent="teacher_messages",
                read_state="unread",
            ),
            [
                {
                    "text": "Bring your notebook.",
                    "sender": "Pooja Sahni",
                    "metadata": {"kind": "teacher message", "read_state": "unread"},
                },
                {
                    "text": "Test is next week.",
                    "sender": "Anu Nair",
                    "metadata": {"kind": "teacher message", "read_state": "read"},
                },
            ],
        )

        self.assertEqual(result["matched_records"], 1)
        self.assertIn("Bring your notebook.", result["answer"])
        self.assertNotIn("Test is next week.", result["answer"])

    def test_project_query_returns_only_project_records_across_sources(self):
        result = execute_query(
            query_spec(intent="projects", status=None),
            [
                {
                    "text": "Project on harvest festivals.",
                    "sender": "Teacher",
                    "metadata": {
                        "kind": "teacher message",
                        "category": "Project",
                        "subject": "Social Science",
                    },
                },
                {
                    "text": "Complete exercise 2A.",
                    "metadata": {
                        "kind": "homework",
                        "subject": "Mathematics",
                        "title": "Exercise 2A",
                        "due_date": "2026-12-03",
                        "status": "pending",
                    },
                },
            ],
        )

        self.assertEqual(result["matched_records"], 1)
        self.assertIn("Project on harvest festivals", result["answer"])
        self.assertNotIn("Exercise 2A", result["answer"])

    def test_important_instructions_query_filters_to_actionable_source_records(self):
        result = execute_query(
            query_spec(intent="important_instructions"),
            [
                {
                    "text": "Bring chart paper and include the festival names.",
                    "metadata": {
                        "kind": "homework",
                        "subject": "Geography",
                        "title": "Harvest festivals",
                        "due_date": "2026-12-03",
                        "status": "pending",
                        "materials": ["Chart paper"],
                        "instructions": "Include the festival names.",
                    },
                },
                {
                    "text": "The library is open.",
                    "metadata": {"kind": "announcement", "title": "Library"},
                },
            ],
        )

        self.assertEqual(result["matched_records"], 1)
        self.assertIn("Bring chart paper", result["answer"])
        self.assertNotIn("library", result["answer"].casefold())

    def test_ambiguous_teacher_name_asks_which_person(self):
        records = [
            {"sender": "Pooja Sahni", "metadata": {"kind": "teacher message"}},
            {"sender": "Pooja Sharma", "metadata": {"kind": "teacher message"}},
        ]

        result = execute_query(
            query_spec(intent="teacher_messages", teacher="Pooja"),
            records,
        )

        self.assertIn("Which teacher do you mean", result["answer"])
        self.assertEqual(result["matched_records"], 0)

    def test_unsupported_and_unavailable_data_intents_are_not_guessed(self):
        essay = execute_query(
            query_spec(intent="unsupported"),
            [],
        )
        class_schedule = execute_query(
            query_spec(intent="school_schedule"),
            [],
        )
        report_card = execute_query(
            query_spec(intent="report_card"),
            [],
        )
        current_term = execute_query(
            query_spec(intent="homework", time_range="current_term"),
            [],
        )

        self.assertIn("I can help with homework", essay["answer"])
        self.assertIn("Class timetable information isn't available", class_schedule["answer"])
        self.assertIn("Report card results aren't available", report_card["answer"])
        self.assertIn("I don't have your term dates", current_term["answer"])

    def test_no_matches_explain_the_empty_result(self):
        result = execute_query(
            query_spec(time_range="overdue"),
            [{
                "text": "Math exercise",
                "metadata": {
                    "kind": "homework",
                    "subject": "Mathematics",
                    "title": "Exercise",
                    "due_date": "2026-12-02",
                    "status": "pending",
                },
            }],
            today=date(2026, 12, 1),
        )

        self.assertIn("No overdue homework found", result["answer"])


if __name__ == "__main__":
    unittest.main()

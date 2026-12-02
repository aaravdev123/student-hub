# Student Hub

Student Hub is a local-first desktop browser extension for organizing School Canvas homework, teacher messages, notices, and calendar entries. Records stay in the browser profile; there are no student accounts, remote database, or cloud AI requests.

Dark mode is the default for new and existing profiles until a student explicitly chooses a theme in Settings. The dark palette uses brighter body text and larger notice, message, and homework descriptions for readability.

## Distribute the desktop extension

```sh
npm install
npm run package:extension
```

This creates `student-hub-extension.zip` and copies the guide to the root of the site build, with the ZIP beside it for download. It also prepares a `docs/` copy for branch-based Pages deployment. The extension is not published in the Chrome Web Store.

The GitHub Actions workflow publishes `dist/` to GitHub Pages whenever changes are pushed to `main`. In the repository settings, open **Pages** and set the publishing source to **GitHub Actions**. The project site is `https://aaravdev123.github.io/student-hub/`.

This is a desktop extension for Chrome and Chromium-based browsers. Most phone browsers do not support Chrome extensions, so this direction does not provide a phone app. An authorized School Canvas API or a separate mobile integration would be needed for that.

For local development/testing only, `npm run dev` continues to open the Student Hub app:

```sh
npm run build
```

To install from the downloaded ZIP in Chrome or Microsoft Edge:

1. Extract the downloaded ZIP to a folder.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
3. Turn on **Developer mode**, choose **Load unpacked**, and select the extracted folder containing `manifest.json`.
4. Sign in to School Canvas normally in the same browser.
5. Open Student Hub from the browser’s extensions menu and select **Update now**.

The extension uses an inactive temporary tab to visit the observed homework, messaging, announcement, notice, Academic Calendar, and Attendance Report pages, then reads rendered page content. Calendar rows from the portal's currently displayed month are added as school events; the month-navigation links are not followed. Attendance `PR` and `AB` marks become Present/Absent calendar entries for the April-March academic year containing the sync date; Sundays and unmarked days are ignored. It skips unrelated routes such as the new-message composition page and follows pagination only within supported academic pages. It schedules a sync every six hours by default; the interval can be changed in Settings. Sync requires the browser to be running and a valid School Canvas session in the same browser profile. The extension does not read passwords, cookies, or authentication tokens.

The extension stores captures and app data in extension-local storage. A standalone web preview uses separate browser-local storage and cannot access School Canvas; it is for development only. Automatic-on-open sync is available in the extension page.

## Other browsers and phones

Safari distribution requires a Safari Web Extension wrapper and a signed app; that has not been built. Most phone browsers do not support this extension.

## Data and extraction limitations

- Student Hub starts with empty homework, message, and announcement lists. Existing locally saved sample records are filtered out when the app loads.
- The signed-in School Canvas home page shows the student name in its welcome heading. Student Hub reads that visible name for the dashboard greeting and stores it with the other local captures.
- A shared School Canvas snapshot revealed homework cards as `.an-title` date headers followed by `.an-con` entries. The extension uses those rendered DOM classes on `/User/Student/HomeWork` to capture subject, full visible description, posted date, due date, and visible attachment links. Extraction must still be checked in Chrome against the live signed-in page.
- A second snapshot revealed messaging cards as `.ec-tab-menu` containers with teacher/message text in `.profile-div .ec-tab-topic` and timestamps in `.ec-tab-topic1`. The extension extracts visible teacher, message, and posted time; the markup did not establish a subject field or reliable unread state, so those remain unknown.
- A teacher-specific conversation snapshot revealed the `TwcMessageDetails?StaffId=...` route. The extension extracts the visible message cards there and follows matching detail URLs exposed by message-page anchors or forms.
- An Academic Calendar snapshot revealed `/User/Student/AcademicCalendar` with dated rows in `#myDataTable`; the extension extracts non-empty events from the currently displayed month and refreshes that capture on subsequent syncs. Events are labeled as exams, projects, holidays, vacations, or announcements based on their visible titles. Calendar-only events remain separate from AI context and the three-line study brief.
- Student Hub extracts subjects from message headers, identifies any attached name as the teacher (without a teacher-name allowlist), and builds a cross-message identity map to group later subjectless messages. Recognized header subjects include academic subjects plus Faculty, Theatre, Counseling/Counselling, and related activities; explicit subject fields are accepted even when they are not in that list. Messages from student senders in a teacher-specific conversation are associated through its `StaffId` reference and interleaved chronologically; unrelated names with no subject association remain in Student messages. Student replies are omitted from dashboard highlights, study materials, calendar events, and AI answers. Name and subject labels use distinct colors.
- Attendance marks captured from School Canvas appear in the calendar as P/A date markers and dated Present/Absent entries. Select a marked date to see its status; there is no separate Attendance page or summary.
- Notice Board detail pages render notices in `section.bn`, with the title in `<b>`, body text in paragraphs, and a `Posted On` timestamp. The extension follows `Read More` links to `NoticeDetails?NoticeId=...`, preserves only that detail identifier, and extracts each notice from its detail page. Every sync scans at most the first ten linked notices in portal order. Notice details are deduplicated by `NoticeId`.
- Homework routes are discovered from visible School Canvas links; supplied message, announcement, and notice-board routes are also checked.
- Study-material notifications are identified from teacher messages. E-Content file listings are not yet extracted.
- Attendance marks are shown in the calendar; detailed attendance summaries and report-card content are not collected. The report-card section remains empty until an authorized integration is validated.
- Read/unread state is not inferred.
- Reminders use browser notifications while Student Hub is open; they are not guaranteed when the app or browser is closed.
- **HubQuery** uses a local Qwen model only to translate flexible English questions into a strict query schema. Python applies validated filters to actual saved records and formats the answer; the model does not generate facts. Common questions use deterministic rules without loading the model.
- Start the local service with `npm run assistant:api`; it listens on `127.0.0.1:8765`. Install the dependencies with `python3 -m venv .venv` and `.venv/bin/python -m pip install -r student_notice_assistant/requirements.txt`. Keep the service running while using HubQuery. The quantized model (about 491 MB) downloads on the first flexible question. Questions and records go only to this local service, not to cloud AI.
- If the extension says “Failed to fetch,” open a terminal in the project folder, start `npm run assistant:api`, then select **Check connection** in AI Assistant. The standalone notice-assistant CLI remains a separate workflow.
- The dashboard's three-line study brief is recalculated from saved/synced records after each sync. It prioritizes the nearest upcoming exam, SEA, SA1/SA2, or Review found in homework or teacher messages, then lists the next pending assignments; it does not invent dates.

## Checks

```sh
npm test
npm run build
npm run package:extension
```
# student-hub
# student-hub
# student-hub
# student-hub

# Timings, groups, calendar, exams and the assistant

For college and department administrators, and for whoever sets up the server.

## Timings and rules

College administrator, **Timings**. Set the first period, the number and length of periods, the breaks, how long each day runs, and which years have a longer day. The picture on the right shows the resulting week.

Rules on the same page: periods of one subject per day, the usual length of a lab, a teacher's longest day and longest stretch without a break, and how many seats a room needs.

- Every department, the editor, print-outs and calendars follow these settings.
- Published timetables do not change. After saving, the page names the classes that no longer fit, so you can edit or create them again.
- **Standard week** goes back to 8 periods of 45 minutes, 9:00 to 4:30, Monday to Saturday noon.

One teacher's limits are under **Faculty → Available times**. Click a period to switch between available, rather not and not available. "Not available" is always respected; "rather not" is avoided when possible.

## Lab batches and combined classes

Department administrator, **Groups**.

| Kind | What happens |
|---|---|
| Lab batches | One class is split into 2 to 6 batches that rotate round several labs at the same time |
| Combined class | Several classes sit in one room with one teacher |

A group is placed before the ordinary classes and moves as one in the editor. If the college has no rooms for it, you are told when you save it.

The shared timetable shows every batch of a class, each labelled Batch 1, Batch 2 and so on.

## Holiday calendar

College administrator, **Calendar**. Add holidays, exam days and events; **Add national holidays** fills in India's three fixed ones.

On holidays and exam days there are no classes. **Cover** asks for nobody, and subscribed calendars leave those dates out. Events are shown, and classes go on.

## Exams

Department administrator, **Exams → Plan exams**. Choose the dates, sessions and classes. The planner sets the day of each paper, the rooms, who sits where and who supervises.

- Holidays are skipped and, if you keep that option, no class has two exams in a day.
- All classes that take a paper take it at the same time.
- Duties are shared evenly. Teachers on approved leave are not used, nor are those who have a class then.
- Move a paper to another day with the list beside it. Rooms and supervisors are planned again.
- **Publish** shows the exams on the shared link and the duties in each teacher's portal. **Print** gives the timetable, the seating and the duty lists.

Rooms and teachers are checked against every department's published classes and published exams. Exams that another department has not published yet are not known, so publish before the next department plans.

## Assistant

Department administrator, **Assistant**. The buttons at the top answer common questions at once, without AI. You can also write a question in your own words and language:

- "Why can't CSE-A have Maths on Monday morning?"
- "What happens if Lab 2 is closed on Fridays?"
- "Move Friday's last class somewhere better."

It reads the same data and uses the same checks as the rest of the app. When it suggests a change it shows a card, and **nothing changes until you press Apply**. The change is then checked again. A moved class goes into a draft, which you publish yourself.

Each question is answered in the cheapest of three ways, shown in small text under the answer:

| Under the answer | What happened | Requests to Groq |
|---|---|---|
| Answered without AI | A common question ("rooms free on Thu P6 with 60 seats", "timetable of CSE-A on Monday", "who is absent today", "who teaches most", "any clashes") was recognised by its words, and the app answered it. | 0 |
| AI chose what to look up | The AI only picked the check and its inputs. The reply is the app's own result, so every fact in it comes from the app. | 1 |
| AI explained | The question asks why, compares, picks one fact out of a longer result, or is in another language (Hindi or Telugu, also in English letters). The AI then reads the results and writes the answer. | 2 to 3 |

Limits: 60 written questions to the AI per person and day; answers without AI do not count. When the AI writes the answer itself it can be wrong, so check important answers on the page it links to.

**What is sent to Groq:** the question, and the names of teachers, classes, subjects and rooms that it looks up. **What is not:** emails, phone numbers and reasons for leave.

## Setting up the server

Do this in order.

1. Run [`scripts/027_timings_groups_calendar_exams.sql`](../scripts/027_timings_groups_calendar_exams.sql) in the Supabase SQL editor, after 026. It adds tables and columns and deletes no data. If anything fails, nothing is changed.
2. Deploy both edge functions, `generate-base-timetable` and `optimize-timetable`.
3. Deploy the app, and deploy `ilp-solver` again.
4. For written questions to the assistant, create a key at [console.groq.com](https://console.groq.com/keys) and set it as `GROQ_API_KEY` where the app is hosted (Vercel → Settings → Environment Variables). On your own computer, put it in `.env.local`. Without the key, the buttons still work.

The assistant uses the open model `openai/gpt-oss-120b` on Groq, through Groq's OpenAI-compatible chat API. When that model's limit is reached, `openai/gpt-oss-20b` answers instead. The app itself runs the conversation, because a person has to approve each change. The three levels are in `lib/assistant/match.ts` (recognising common questions, and deciding which questions need explaining) and `lib/assistant/chat.ts`. Setting `ASSISTANT_MODE=loop` switches back to the plain loop, where the AI always writes the answer; this is only for comparison.

Groq's free plan allows about 8,000 tokens a minute and 100 requests a day for each model. Choosing a tool is capped at 1,000 tokens with low reasoning; explaining at 3,000 with medium reasoning. Groq now and then rejects a tool call the model produced itself ("Failed to parse tool call arguments"); the assistant then asks again, at most twice. When both models are over that minute's limit and Groq says to retry within 25 seconds, the assistant waits, at most twice, and shows "Waiting a few seconds for the AI service". For daily use by several departments, a paid Groq plan is safer.

**Comparison, 21 December 2026.** The same 20 questions were asked of the test department on the live database, once with the plain loop and once with the three levels: 8 everyday lookups, 4 about moving classes, a repair, a proof, 4 that need an explanation, one prepared change, one in Hindi written in English letters, a greeting and an unrelated question.

| | Plain loop | Three levels |
|---|---|---|
| Answered without AI | 0 | 8 |
| AI chose what to look up | — | 7 |
| AI explained | 20 | 5 |
| Requests to Groq, all 20 questions | 40 | 25 (17 planned; the rest were Groq's own retries and fallbacks) |
| Median time to answer | 2.8 s | 2.3 s |
| Correct answers | 15 of 20 | 20 of 20 |

The plain loop's mistakes: it named one of two teachers with the most periods; it answered an English question in Hindi; it added a teacher and room clash that does not exist; it said who teaches OOP Lab wrongly (partly because the timetable tool did not yet say which batch teacher teaches which lab, fixed since for both); and it answered an unrelated question. Three of the twenty three-level answers are from a rerun after the last two fixes (looking up more instead of guessing, and a retried Groq error).

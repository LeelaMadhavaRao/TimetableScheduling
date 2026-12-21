# Editing, cover and sharing

For department administrators who make the timetable, and for whoever sets up the server.

## From a spreadsheet to a published timetable

The department home page shows these steps, ticks off what is done and highlights the next one.

1. **Import.** Upload one Excel or CSV sheet, or paste the cells. One row = one subject of one class, with its teacher. The page shows what would be created or changed, and lists wrong rows by row number. Nothing is written until every row is right. Importing the same sheet again changes nothing.
2. **Create.** Choose the classes and press **Create timetable**.
3. **Edit.** Adjust it (below).
4. **Publish and share.** Teachers see it in their portal. Students open a link.

Teachers and rooms are imported once by the college administrator.

## Editing

Open **Edit** and choose a timetable. Show it by class, teacher, room or whole day.

| To do this | Do this |
|---|---|
| Move a class | Drag it, or click it and then click a green cell |
| Swap two classes | Click one, then **Swap** on the other |
| Let the system choose | Click a class and pick one of the **Best places** |
| See why a cell is blocked | Point at it |
| Change the room or teacher | Click the class and use the lists on the right |
| Keep a class where it is | **Lock here**, or `L` |
| Remove a class for now | **Take off**, or `Delete`. It waits under **To place** |
| Place everything that is waiting | **Place all**. Locked classes never move |
| Undo, redo | `Ctrl+Z`, `Ctrl+Y` |

Cells are green when free, and amber when the move also swaps or shifts another class. A move that would double-book anyone, use a room that is too small or break a teacher's availability is not offered.

Changes save by themselves. Editing a published timetable starts a draft, so teachers see nothing until you publish. If someone else changed the same draft, you are asked to reload instead of overwriting their work. **Earlier published versions** can be restored from the Edit page.

## When a teacher is away

**Cover** handles one date; the weekly timetable does not change.

1. Mark the teacher as away, or approve their request. Teachers ask for leave in their own portal.
2. Accept the suggested teacher for each class, or press **Cover all with best choice**. Only teachers who are free and would teach at most 6 periods that day are suggested.
3. Email the teachers, or copy the list into a message.

For a long absence, **Checks → Repair** changes the weekly timetable with as few moves as possible.

## Sharing

On **View**: print one page per class, download Excel, PDF or a calendar file, or press **Share** for a link. The link shows the published timetable only, needs no sign-in and can be switched off. From it, anyone can subscribe in Google, Apple or Outlook calendars, and later changes follow when that calendar next refreshes.

## Setting up the server

1. Run [`scripts/025_editor_cover_sharing.sql`](../scripts/025_editor_cover_sharing.sql) in the Supabase SQL editor, after script 021. It adds three tables and one column, and replaces the publish function. It deletes nothing.
2. Set `SUPABASE_SERVICE_ROLE_KEY` where the app is hosted. Signing in and every change made through the app server need it. Never expose it to the browser.
3. Run [`scripts/026_lock_down_access.sql`](../scripts/026_lock_down_access.sql) at the same time as you deploy the app. It closes the database to everyone without a valid session and signs everybody out once. The old app version does not work with it.
4. Deploy the app, and deploy `ilp-solver`, which has a new `/complete` endpoint. Without it, **Place all** still works with a simpler method that cannot prove the fewest moves.
5. Set the `EMAIL_*` variables if cover emails are wanted.

Until step 1 is done, importing, creating, editing and exporting work. Cover, leave, share links and restoring old versions do not.

Timings, groups, holidays, exams and the assistant need one more script: see [document 15](./15-timings-groups-calendar-exams-assistant.md).

Tests: `npm test` in `my-app`, and `python -m unittest test_assurance` in `ilp-solver`.

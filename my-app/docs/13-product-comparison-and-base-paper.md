# Product comparison, base paper and contribution

Prepared December 2026 for the project guides.

## Summary

Existing products generate clash-free timetables well. They are weaker on three questions an institution asks afterwards: why a timetable will not fit, what an absence will break, and how little has to change to repair it. This project now answers all three, and states when an answer is mathematically proven.

On 240 simulated disruptions, the new repair kept every class in 239. The project's earlier rescheduler did so in 198.

## What existing products offer

Based on the vendors' own public pages, read in December 2026. "Not stated" means we did not find it on the pages we read; it may still exist.

| Capability | TimetableMaster | UniTime | Untis | This project |
|---|---|---|---|---|
| Automatic generation | Yes | Yes | Yes | Yes |
| Teacher cover | Yes, ranked suggestions | Not stated | Yes | Yes, weighed against moving the class |
| Reason a timetable will not fit | Yes, names the blocking rule | Conflict counts per class | Not stated | Smallest set of conflicting rules, plus a tested fix |
| Few changes after publishing | Manual edits stay locked | Yes, as a search goal | Fixed lessons stay | Yes, with proof that the cost is minimal |
| Absence stress test before publishing | Not stated | Not stated | Not stated | Yes |
| Published fairness measure | Workload balancing, no formula | Not stated | Not stated | Yes, Jain's index with its formula |

Everyday features, against TimetableMaster only, which is the product the guides named:

| Capability | TimetableMaster | This project |
|---|---|---|
| Spreadsheet import | Yes, CSV and Excel | Yes, with a preview, row-by-row errors and safe re-import |
| Drag-and-drop editing | Yes, in every view | Yes, by class, teacher, room or day |
| Why a move is blocked, shown on the cell | Not stated | Yes, with ranked better places |
| Undo and redo | Not stated | Yes |
| Placing the remaining classes around locked ones | Manual edits stay locked | Yes, with proof of the fewest moves when the solver finishes |
| Version history | Yes | Yes, replaced published versions can be restored |
| Leave approval and cover | Yes, in the Pro plan | Yes |
| Share link, PDF, Excel, print | Yes | Yes |
| Calendar | Google and Outlook sync | Subscription link for any calendar app |
| Phone use | iOS and Android apps | Website that works on phones and can be added to the home screen |
| Own timings, breaks and rules | Yes | Yes |
| Electives with student choice and a personal timetable | Yes, in the Max plan | No |
| Lab batches that rotate at the same time | Not stated | Yes |
| Classes taught together | Yes | Yes |
| Holidays and events | Yes | Yes, and cover and phone calendars follow them |
| Exam timetable with seating and invigilators | Not stated | Yes |
| AI assistant | Yes | Yes. It can test a disruption and prepare a move, which is checked by the same rules and waits for approval |

Two points to be ready for in a review:

- TimetableMaster is still ahead on native mobile apps, alternating weeks, travel time between buildings, leave balances, exports to school systems and years of use by real schools. Our claim is better decisions and evidence at the moment of editing, not a longer feature list. "Easier to use" is not yet measured; step 3 below would measure it.
- Minimal change is not a new idea. UniTime already searches for it. Our claim is the proof, its speed, and combining it with diagnosis and stress testing.

aSc Timetables and FET are not in the table. aSc's help pages could not be opened directly; search extracts show that it lists the constraints it had to relax. The FET pages we read did not cover these capabilities.

## Recommended base paper

**B. Alharbi, "MPP-ITC2019: A Benchmark Dataset for the Minimal Perturbation Problem in University Timetabling," *Applied Sciences*, 16(23), 11877, 30 November 2026.** [doi.org/10.3390/app162311877](https://doi.org/10.3390/app162311877)

It studies how to repair a published timetable with few changes, which is the problem this project solves. It provides 6,484 public test cases. These points are from our reading of the paper and should be checked against the PDF before they are cited:

| What the paper reports | What this project adds |
|---|---|
| CP-SAT, untuned, recovered 57.4% of cases | A two-step CP-SAT method: a small model gives a lower bound, then rooms are assigned |
| Adding explanation methods is future work | Minimal conflict sets with a tested cheapest fix |
| Repair starts after a disruption | A stress test that finds weak points before publishing |

Our results and the paper's 57.4% come from different test cases and **must not be compared directly**.

Supporting papers from 2025 and 2026:

- H. S. Ryadi, R. Saptono and M. F. Nadhif, "Evaluating Disruption Recovery across Pareto-Representative Solutions in Multi-Objective University Course Timetabling," *Journal of Computing Theories and Applications*, 4(1), August 2026. [doi.org/10.62411/jcta.17110](https://doi.org/10.62411/jcta.17110). Uses NSGA-II, as this project does, with greedy recovery. At about 91% room use, greedy recovery directly rescheduled only about a third of affected meetings.
- F. Meier, T. Stidsen, C. Thielen and A. Wiese, "A Multi-Objective Approach to Curriculum-Based Course Timetabling with Continuity Across Semesters," [arXiv:2606.21176](https://arxiv.org/abs/2606.21176), June 2026 (preprint).
- S. L. Vasileiou and W. Yeoh, "TRACE-cs: A Hybrid Logic–LLM System for Explainable Course Scheduling," [arXiv:2409.03671](https://arxiv.org/abs/2409.03671), version 3, September 2025. Uses minimal conflict sets to explain student degree plans, not room timetables.

The existing draft in `paper/` uses a survey by Chen et al. as its base study. It can stay as background reading.

## What was added

Four checks are on the new **Checks** page for department administrators. Editing, import, cover and sharing are described in [document 14](./14-editing-cover-and-sharing.md); timings, groups, holidays, exams and the assistant in [document 15](./15-timings-groups-calendar-exams-assistant.md).

1. **Will it fit?** Checks sections before generation. If no timetable exists, it lists a minimal set of conflicting rules: remove any one and that conflict disappears. It then finds the cheapest change and tests it on a full timetable.
2. **Stress test.** Simulates one-day absences or room closures, busiest first, and lists those that would cost a class.
3. **Repair.** Handles several absences and closures together. It first loses as few periods as possible, then minimises disruption: 10 per moved period, 8 per substitute, 3 per room change.
4. **Fairness.** Adds up each teacher's idle periods, late classes and extra days on campus, then reports Jain's index (1 = perfectly even). It measures fairness; it does not yet optimise it.

### How repair is proven minimal

1. A small model places classes in time and counts rooms instead of assigning them. This is easier than the real problem, so its best cost is a lower bound.
2. Rooms are assigned to that placement. If the total cost equals the bound, no cheaper repair can exist.
3. If not, lab blocks get explicit rooms. As a last resort, one model assigns every room. A result that is still unproven is labelled that way.

## Results

Each instance had 120 one-day disruptions: 60 teacher absences and 60 room closures. Both methods were scored by the same independent checker, with substitutes switched off.

| | 20 sections: earlier | 20 sections: new | 100 sections: earlier | 100 sections: new |
|---|---:|---:|---:|---:|
| Fully repaired | 112/120 | **120/120** | 86/120 | **119/120** |
| Periods lost in total | 24 | **0** | 75 | **2** |
| Proven minimal | none | 120/120 | none | 119/120 |
| Median time, teacher absence | 5 ms | 1.5 s | 8 ms | 1.2 s |
| Median time, room closure | 6 ms | 1.6 s | 7 ms | 1.3 s |

- Where both methods repaired everything, the new one was never worse. It was strictly cheaper in 15 of 112 cases (20 sections) and 4 of 86 (100 sections).
- It moves slightly more periods on average overall, because it places classes the earlier method drops.
- The unproven case is third-year Mechanical, whose published timetable was already short of periods. It reached the 20-second limit and lost 2 periods; the earlier method lost 6.
- A stress test of 60 absences took about 25 seconds on the development laptop.

Full tables: [20 sections](../experiments/results/repair-srkr.md), [100 sections](../experiments/results/repair-large.md). Rerun with `npm run experiment:repair`.

## Limits

- Both instances are generated, not real college records. Real data from the college would strengthen the paper most.
- The public MPP-ITC2019 cases have not been run. They need an adapter, because ITC-2019 uses week patterns and student enrolments that this system does not model.
- Only one-day, single disruptions were benchmarked.
- Costs of 10, 8 and 3 are our choice. Timetable staff should confirm them.
- The results above were measured on the standard week without batches or combined classes. Those make the problem harder and have not been benchmarked.
- The assistant was tested with scripted answers, not yet with real questions from timetable staff.
- A substitute must already teach the same subject in the same timetable.

## Suggested next steps

1. Run the method on a subset of MPP-ITC2019. This is what makes the result comparable with the base paper.
2. Test on one real semester of college data.
3. Ask five to ten timetable staff to do the same tasks here and in TimetableMaster (import, move a class, cover an absence). Record time, errors and a usability score such as SUS.
4. Make fairness an optimisation objective, not only a measurement.

## Product sources

- TimetableMaster: [features](https://www.timetablemaster.com/features), [pricing](https://www.timetablemaster.com/pricing), [FAQ](https://www.timetablemaster.com/faq)
- UniTime: [course timetabling](https://help.unitime.org/course-timetabling), [solver manual](https://help.unitime.org/manuals/courses-solver)
- Untis: [cover planning](https://webhelp.untis.com/HTML/WebHelp/uk/untis/vp_vorwort.htm), [optimisation](https://webhelp.untis.com/HTML/WebHelp/uk/untis/uu_automatisches_verplanen_optimi.htm), [diagnosis](https://webhelp.untis.com/HTML/WebHelp/uk/untis/uu_diagnose.htm)
- aSc: [relaxation help page](https://help.asctimetables.com/text.php?id=113) (read through search extracts only)

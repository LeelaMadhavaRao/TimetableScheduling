# Review guide: base paper and our paper

How to explain the base paper, what our paper adds, and which techniques it uses. Read it top to bottom once; the diagrams show the flow, and the tables give numbers to quote.

- **Our paper:** *Timetabling Beyond Generation: Diagnosis, Stress Testing and Proven Minimal Repair* (`Timetabling_Beyond_Generation_Research_Paper.pdf`)
- **Base paper:** B. Alharbi, *MPP-ITC2019: A Benchmark Dataset for the Minimal Perturbation Problem in University Timetabling*, Applied Sciences 16(23), 11877, 30 November 2026 (`base-paper/applsci-16-11877.pdf`)

---

## 1. The one-minute version

> Most timetabling research stops when a clash-free timetable exists. But a college lives with that timetable for a whole term: teachers go on leave, rooms close, and several departments share the same teachers.
>
> **The base paper** studies what happens *after* publishing. When something breaks, how do you repair the timetable while changing as little as possible? This is called the **Minimal Perturbation Problem**. It built a public benchmark of 6,484 repair cases and compared five repair methods. One finding: CP-SAT, used the way they used it, repaired only **57.4%** of the cases. It lists explanations for administrators, better CP-SAT repair and exam timetabling as future work.
>
> **Our paper** builds a working system that covers the full life of a timetable: **generate → diagnose → stress-test → repair**. Our CP-SAT repair works differently, and it fully repaired **239 of 240** disruptions with a **proof** that the repair is the smallest possible. It also explains *why* a timetable won't fit, tests *what an absence would break* before publishing, plans exams, and has an AI assistant that doesn't make up facts.

---

## 2. Terms you should know

| Term | Simple meaning |
|---|---|
| **Timetable** | For every class: which day, which period, which room, which teacher. |
| **Hard constraint** | A rule that must never break, for example a teacher cannot be in two rooms at once. |
| **Soft constraint / quality** | Nice-to-have, for example few idle gaps between classes or more classes in the morning. |
| **Feasible** | Breaks no hard rule. |
| **Infeasible** | No timetable can satisfy all the hard rules at the same time. |
| **NP-hard** | No known fast method solves every case exactly; time grows explosively with size. That is why we use solvers and heuristics. |
| **ILP (Integer Linear Programming)** | Writing the problem as yes/no variables and linear rules, then letting a solver find the best answer. |
| **CP-SAT** | Google OR-Tools' constraint solver. It finds feasible or optimal solutions and can **prove** optimality or infeasibility. |
| **Genetic Algorithm (GA)** | Search inspired by evolution: a population of timetables, combined (crossover) and changed (mutation) over generations. |
| **Crossover / mutation** | Crossover mixes two parent timetables; mutation makes small random changes. |
| **NSGA-II** | A GA that optimises several goals at once and keeps the best trade-offs. |
| **Pareto front** | The set of solutions where you cannot improve one goal without making another worse. |
| **Hypervolume** | One number for how good and how spread out a Pareto front is. Higher is better. |
| **Matheuristic / hybrid** | An exact solver and a heuristic working together. Ours: CP-SAT + GA. |
| **Disruption** | Something that breaks a published timetable: a teacher absent, a room closed. |
| **Minimal Perturbation Problem (MPP)** | Repair a broken timetable while changing as few classes as possible. |
| **Perturbation** | A change compared with the published timetable: a moved class, a new room, a substitute. |
| **Lower bound** | A number we can prove no repair can beat. If our repair's cost equals it, our repair is **proven minimal**. |
| **Relaxation** | An easier version of the problem, with some rules loosened. Its best answer is a lower bound. |
| **MUS (Minimal Unsatisfiable Subset)** | The smallest group of rules that cannot all hold together. Remove any one and the rest can be satisfied. It is the "why it won't fit" explanation. |
| **Assumption literal** | A switch attached to a group of rules so the solver can turn that group on or off. |
| **Stress test** | Trying every possible one-day absence *before* publishing, to find weak spots. |
| **Jain's fairness index** | A score from 1/n to 1. 1 means everyone carries an equal burden. |
| **Benchmark** | A shared, public set of test problems so different methods can be compared fairly. |
| **ITC-2019** | The International Timetabling Competition 2019 dataset: 36 real university instances. |

---

## 3. The base paper

### 3.1 What problem it looks at

A timetable gets published, then something changes. Re-generating from scratch gives a completely different timetable, which confuses everyone. So the timetable must be **repaired with minimal changes**: the MPP.

Its complaint about earlier MPP research: everyone tested on their own private data or their own disruptions, so **nobody's results could be compared**.

### 3.2 What it built

```mermaid
flowchart LR
    A[36 ITC-2019 instances<br/>with their best published timetables] --> B[Disruption generator<br/>13 scenarios x 3 severities]
    B --> C{Can it be repaired?<br/>certify with a solver}
    C -- yes --> D[6,484 benchmark cases<br/>each with a known valid repair]
    C -- no proof --> E[1,666 'open' draws<br/>released unlabelled]
    D --> F[Run 5 repair methods<br/>same objective, same work budget]
    F --> G[Compare: success rate,<br/>number of changes, statistics]
```

- **Two families of disruptions:**
  - **Family A, the data changes:** a teacher or room becomes unavailable, enrolment grows, a course is added or cancelled.
  - **Family B, the published timetable itself has errors:** double bookings, violated rules.
- **Repair objective:** soft cost of the timetable + weight × **perturbation distance**. The distance counts changed times, changed rooms, affected students and affected attendee groups.
- **One work budget for all methods**, so the comparison is fair.

### 3.3 Techniques it compares

| Method | Idea in one line |
|---|---|
| Greedy repair | Fix each broken class with the cheapest local option. |
| **CP-SAT on a restricted neighbourhood** | Free only the affected classes plus a few neighbours, then solve exactly. |
| Simulated annealing with kick moves (SA-K) | Random moves, sometimes accepting worse ones; "kicks" move two classes together. |
| **Iterative forward search (IFS)** | Assign classes one by one; if stuck, unassign the conflicting ones (Müller's method). |
| Adaptive large neighbourhood search (ALNS) | Repeatedly destroy part of the timetable and rebuild it, learning which moves work. |

### 3.4 What it found

| Method | Restored feasibility |
|---|---|
| IFS | **99.0%** |
| ALNS | 84.3% |
| SA-K | 81.1% |
| Greedy | 62.5% |
| **CP-SAT** | **57.4%** |

Why CP-SAT did badly:
- **Neighbourhood too small:** when the repair needs to move a class that was *not* affected (the "displacement" cases), CP-SAT simply can't.
- **Model too large:** when the neighbourhood is widened, the model grows past its size limit or uses up the budget.

### 3.5 Its limitations and future work, in its own conclusion

1. CP-SAT was not tuned, and was limited to a capped model.
2. The weights in its distance measure are a convention, not derived.
3. It repairs only one published timetable; colleges plan across semesters.
4. **Future work it names:**
   - CP-SAT as part of a larger repair search.
   - Pareto views of the repair objective.
   - **Exam timetabling.**
   - **Explanation methods that tell administrators and students *why* a repair moved their classes.**

*(Checked against the PDF: the 57.4% is in its abstract and Section 6, and the future-work list is in Section 7, Conclusions.)*

---

## 4. Our paper

### 4.1 The idea: cover the whole life of a timetable

```mermaid
flowchart LR
    S[Set up<br/>timings, teachers,<br/>rooms, plan] --> DG{Diagnose<br/>will it fit?}
    DG -- no --> WHY[Minimal conflict<br/>+ cheapest fix]
    WHY --> S
    DG -- yes --> G[Generate<br/>CP-SAT + GA]
    G --> E[Edit<br/>legal moves only]
    E --> ST[Stress test<br/>every 1-day absence]
    ST --> P[Publish]
    P --> X[Disruption<br/>teacher absent / room closed]
    X --> R[Repair<br/>proven minimal]
    R --> P
```

Three questions our paper answers, which the base paper or existing products don't answer together:

1. **Why will it not fit?** → diagnosis
2. **What will an absence break?** → stress test
3. **How little has to change?** → proven minimal repair

### 4.2 Stage 1: generation (from our earlier work, re-tested)

```mermaid
flowchart TD
    A[Read sections + what other<br/>departments already booked] --> B[CP-SAT solves labs<br/>several times, each forced<br/>to be different]
    B --> C[Greedy fills theory periods<br/>for each lab plan]
    C --> D[Population of feasible timetables]
    D --> E[Section-level crossover<br/>swap a whole section's week<br/>only if it still fits]
    E --> F[Screened mutation<br/>move only to cells known to be free]
    F --> G[NSGA-II ranking on 5 goals]
    G -->|repeat up to 30 generations| E
    G --> H[Offer best 3 timetables<br/>by hypervolume]
    H --> I[Publish under a lock<br/>re-check against latest bookings]
```

| Technique | What it fixes |
|---|---|
| **Diversified CP-SAT seeding** (random weights + "be different" cuts) | The old GA started from copies of one solution, so there was no diversity. |
| **Section-level crossover (SCPX)** | The old crossover created clashes. Now every child is feasible, proven by Proposition 1. |
| **Screened mutation** | The old mutation retried about 9 times per accepted move; now about 1. |
| **NSGA-II + hypervolume** | The old system mixed 5 goals into one score and hid the trade-offs. |
| **Occupancy + room reservation + locked publishing** | Departments plan one after another on shared teachers and rooms without stealing everything or clashing. |

**Five quality goals:** teacher idle gaps, student idle gaps, workload balance, morning preference, lab compactness.

### 4.3 Stage 2: the assurance layer (new in this paper)

#### a) Proven minimal repair: the core contribution

**Cost of a repair:**

```
cost = 10 × (periods moved) + 8 × (periods given a substitute) + 3 × (periods changing room)
       + HUGE × (periods that cannot be placed)
```

So it **never loses a class if it can avoid it**, and only then minimises disruption.

**Why two steps?** A full CP-SAT model needs a variable for every *course × day × period × room × teacher*, which is huge. The base paper's fix was to shrink the *set of classes*, which blocks needed moves. We keep **all classes free** and shrink the model a different way: **postpone the rooms**.

```mermaid
flowchart TD
    A[Published timetable + disruption] --> B[Step 1: Bound model<br/>place classes in TIME only<br/>rooms just COUNTED per period]
    B --> C[Best cost of this easier model<br/>= LOWER BOUND LB]
    C --> D[Step 2: assign real rooms<br/>to that placement]
    D --> E{cost = LB ?}
    E -- yes --> F[PROVEN MINIMAL<br/>no repair can be cheaper]
    E -- no --> G[Tighten: give labs explicit rooms<br/>solve again]
    G --> H{cost = LB ?}
    H -- yes --> F
    H -- no --> I[Last resort: full model<br/>with every room]
    I --> J[Return best repair<br/>labelled proven or not]
    F --> K[Independent rule checker<br/>re-verifies the result]
    J --> K
```

**Why the proof works (Proposition 2), in simple words:**
- The bound model is *easier* than the real problem, because rooms are only counted.
- So nothing in the real problem can cost less than the bound model's best answer.
- If our real repair costs exactly that much, nothing can beat it.

#### b) Diagnosis: why will it not fit?

```mermaid
flowchart TD
    A[Chosen sections] --> B[Build model; attach a switch<br/>to each rule group:<br/>weekly periods, daily limit,<br/>teacher limits, availability,<br/>other departments, rooms]
    B --> C{Solve with all<br/>switches ON}
    C -- feasible --> OK[It fits.<br/>Show tightest resources]
    C -- infeasible --> D[Solver returns a core:<br/>switches that cause it]
    D --> E[Deletion: try removing<br/>each group one by one;<br/>keep it only if needed]
    E --> F[MINIMAL CONFLICT<br/>e.g. 'Dr X only free Mon-Tue'<br/>+ 'CSE-2A needs 6 periods']
    F --> G[Cheapest-fix model:<br/>1 x extra availability<br/>3 x extra room-period<br/>10 x dropped period]
    G --> H[Apply fix to a copy,<br/>confirm with full model]
    H --> I[Show: the conflict + a fix<br/>that is verified to work]
```

Technique names: **assumption literals**, **unsat core**, **deletion-based MUS**, **weighted relaxation**.

#### c) Stress test: what will an absence break?

```mermaid
flowchart LR
    A[Draft or published timetable] --> B[List every teacher-day<br/>busiest first]
    B --> C[For each: run the repair<br/>same model, switch that teacher off]
    C --> D{Result}
    D --> E[Absorbed, no change]
    D --> F[Absorbed by moving classes]
    D --> G[Classes would be LOST<br/>flag it]
    G --> H[Officer adds slack or<br/>arranges cover BEFORE term]
```

The base paper repairs *after* damage. We also find the weak points **before** publishing.

#### d) Fairness

For each teacher: **burden = idle periods + late classes + extra days on campus**.

Jain's index: **J = (sum of burdens)² / (n × sum of burdens²)**. It is 1 when everyone carries the same burden.

### 4.4 The product: features built on top

| Feature | What it does |
|---|---|
| College timings | Periods, breaks and day length are configurable; longer days for some years |
| Excel import | Teachers, rooms, sections, subjects, with a preview before saving |
| Lab batches | A class splits into 2–6 batches rotating labs at the same time |
| Combined classes | Several sections, one teacher, one big room |
| Holiday calendar | No classes or cover on holidays |
| Editor | Shows legal cells, explains blocked cells, offers a "Best" move, undo/redo |
| Cover | Ranks substitutes, weighed against moving the class |
| Exams | Dates, rooms, alternate seating, fair invigilator duties |
| Sharing | Read-only student link, calendar subscription, print/PDF/Excel |
| Assistant | Natural-language questions answered at three levels (below) |

**The three-level assistant** keeps the AI from inventing facts:

```mermaid
flowchart TD
    Q[User question] --> L1{Common question?<br/>pattern match}
    L1 -- yes --> A1[Level 1: app answers<br/>NO AI, 0 requests]
    L1 -- no --> L2[Level 2: AI only CHOOSES<br/>which app check to run]
    L2 --> N{Needs a 'why'<br/>or other language?}
    N -- no --> A2[Show the app's own result<br/>every fact from the app]
    N -- yes --> A3[Level 3: AI explains<br/>using facts the app supplied]
    A2 --> C[Any change = card,<br/>applied only after approval,<br/>re-checked by the rules]
    A3 --> C
```

---

## 5. Base paper vs our paper side by side

| | Base paper (Alharbi 2026) | Our paper |
|---|---|---|
| **Type of contribution** | Benchmark dataset + fair comparison protocol | Working system + new methods + evaluation |
| **Focus** | Repair after a disruption | Whole lifecycle: diagnose, generate, stress-test, repair |
| **Data** | 36 ITC-2019 instances, 6,484 cases | 3 generated instances (20, 10, 100 sections), 240 disruptions |
| **CP-SAT use** | Restricted neighbourhood → 57.4% success | Whole timetable free, rooms postponed → 239/240, proven minimal |
| **Repair cost** | Soft cost + changed times/rooms/students/groups | 10 per moved, 8 per substituted, 3 per re-roomed period; losing a class is the worst outcome |
| **Optimality proof** | Only for the restricted model | For the full problem, via the lower bound |
| **Explanation** | Listed as future work | Minimal conflict + verified cheapest fix |
| **Before disruption** | Not covered | Stress test of every 1-day absence |
| **Exams** | Listed as future work | Exam planner with seating and invigilators |
| **Multiple departments** | Not covered | Occupancy, reservation, locked publishing |
| **Users** | Researchers | College staff (web app) |

**How to say it:** *"The base paper told us where CP-SAT repair fails and what is missing. We designed our repair around that finding and built the missing pieces into a real product."*

---

## 6. Results to quote

**Generation**, 44 paired runs on three instances:
- Hard-rule violations: **0** (old pipeline: violations in 9 runs).
- Feasible offspring: **100%** (old: 76–97%).
- Hypervolume: **+28.8% to +74.2%**.
- Quality Q higher in **all 26** department groups.

**Repair**, 240 one-day disruptions:

| | Earlier method | Our two-step repair |
|---|---|---|
| Fully repaired | 198 / 240 | **239 / 240** |
| Periods lost | 99 | **2** |
| Proven minimal | – | **239 / 240** |
| Median time | 5–8 ms | **1.2–1.6 s** |

**Assistant**, 20 test questions:

| | Plain AI loop | Three levels |
|---|---|---|
| Correct | 15 / 20 | **20 / 20** |
| AI requests | 40 | **25** |
| Median time | 2.8 s | **2.3 s** |

---

## 7. Be honest about limits (reviewers respect this)

- Our test data is **generated**, not real college records.
- We did **not** run our repair on the base paper's MPP-ITC2019 benchmark. ITC-2019 has week patterns and student sectioning that our system does not model. **So our 239/240 and their 57.4% cannot be compared directly**; they are different test sets. This is our top future-work item.
- Diagnosis is checked with unit tests, not a large study.
- The cost weights 10/8/3 are our choice; staff should confirm them.
- The product comparison uses vendors' public pages, not hands-on testing.

---

## 8. Likely questions and short answers

**Q: Why this base paper?**
It is from November 2026, it studies repair after publishing (the part most papers ignore), and its own future work (CP-SAT repair, explanations, exams) is exactly what we built.

**Q: The base paper says CP-SAT gets 57.4%. Why does yours get 239/240?**
They limited CP-SAT to a small neighbourhood, so it couldn't move an unaffected class when needed. We keep every class free and make the model smaller by counting rooms instead of assigning them. But the test sets differ, so we don't claim we beat them; running on their benchmark is our next step.

**Q: What does "proven minimal" mean?**
We compute a lower bound from an easier version of the problem. If our real repair costs exactly that bound, no repair can be cheaper. It held in 239 of 240 cases.

**Q: Your repair moves *more* periods on average. Isn't that worse?**
No. The old method *dropped* classes instead of moving them (99 lost periods). Placing a dropped class often needs another class moved. Where both methods fully repaired, ours was never more costly.

**Q: Why is it slower, 1.5 s vs 5 ms?**
It searches the whole timetable and proves optimality. 1.5 s is still instant for a person.

**Q: What is an MUS, in simple words?**
The smallest list of rules that clash. Remove any one rule and a timetable becomes possible. It tells the officer *exactly* what to change.

**Q: Why combine an exact solver with a GA?**
The solver is great at hard, tightly packed parts (labs); the GA is great at improving many soft goals. Together you get feasibility *and* quality.

**Q: How do you stop the AI from giving wrong answers?**
For most questions the AI never writes facts: either the app answers alone, or the AI only picks which check to run. Changes need human approval and are re-checked.

**Q: What's novel versus TimetableMaster or Untis?**
Their public pages don't describe a minimal conflict explanation, a stress test before publishing, a proof that a repair is minimal, or a published fairness formula. We have all four.

---

## 9. Suggested talk order (5–7 minutes)

1. **Problem (30 s):** timetables break after publishing; regeneration confuses everyone.
2. **Base paper (1 min):** MPP, the benchmark, 5 methods, CP-SAT at 57.4%, its future work.
3. **Our idea (30 s):** the lifecycle diagram in 4.1, and the three questions.
4. **Generation (1 min):** the flowchart in 4.2 and the results.
5. **Repair (1.5 min):** the two-step flowchart and the "why the proof works" lines; Table VI.
6. **Diagnosis and stress test (1 min):** the two flowcharts.
7. **Product demo (1 min):** play the demo video, or show the editor, Checks page and assistant.
8. **Limits and future work (30 s):** section 7.

The two demo videos are in `D:\tt-scratch\video\final\`: the demo, and how the product compares.

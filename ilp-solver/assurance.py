"""
Timetable assurance: what happens before and after a timetable is generated.

  /diagnose    Can these sections be scheduled at all? If not, which smallest set of rules
               conflicts (minimal unsatisfiable subset) and what is the cheapest fix?
  /repair      After one or more disruptions, the repair with the lowest disruption cost over
               the WHOLE timetable, with the solver's optimality proof.
  /complete    Editor helper: place the classes still missing, never touching locked ones and
               moving as few others as possible.
  /resilience  Before publishing: simulate every faculty absence / room closure and report
               which ones the timetable cannot absorb.

Moving a class, changing its room and using a substitute are weighed against each other in a
single linear objective. Repairs are solved in two steps (solve_repair):

  1. BoundModel places classes in time and only counts rooms. It is small, and because it
     relaxes the real problem its optimum is a lower bound on any repair.
  2. Rooms are assigned to that placement. If the total cost equals the bound, the repair is
     proven minimal. Otherwise the bound is tightened by giving lab blocks explicit rooms,
     and as a last resort RepairModel assigns every room inside one model.
"""

from collections import defaultdict
from contextvars import ContextVar
from typing import Dict, List, Literal, Optional
import os
import time

from fastapi import APIRouter
from ortools.sat.python import cp_model
from pydantic import BaseModel, Field

router = APIRouter()

DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
# Same default as app.py: small hosting instances have one or two cores
WORKERS = max(1, int(os.environ.get("SOLVER_WORKERS", min(2, os.cpu_count() or 1))))


# ---------------------------------------------------------------------------
# Input / output
# ---------------------------------------------------------------------------

class Week(BaseModel):
    """The college week and its rules. The defaults are the original fixed calendar."""
    # Last period per day, Monday first (0 = closed), and for the year levels with a longer day
    days: List[int] = [8, 8, 8, 8, 8, 4, 0]
    lateYears: List[int] = [1]
    lateDays: List[int] = [8, 8, 8, 8, 8, 8, 0]
    periods: int = Field(8, ge=1, le=12)
    # Breaks no class may run through: the period before each
    breaks: List[int] = [4]
    subjectPerDay: int = Field(2, ge=1, le=12)
    teacherPerDay: int = Field(0, ge=0, le=12)
    teacherInRow: int = Field(0, ge=0, le=12)
    seats: float = Field(0.85, ge=0.1, le=1)

    @property
    def day_range(self) -> range:
        return range(max((d + 1 for d in range(7) if max(self.days[d], self.lateDays[d]) > 0), default=0))

    def last(self, day: int, year: int) -> int:
        return max(self.days[day], self.lateDays[day]) if year in self.lateYears else self.days[day]


# Set at the start of every request. Each request runs in its own context, so colleges with
# different weeks can be solved at the same time.
WEEK: ContextVar[Week] = ContextVar("week", default=Week())


class ACourse(BaseModel):
    sectionId: str
    sectionName: str
    subjectId: str
    subjectCode: str
    subjectType: Literal["theory", "lab"]
    periodsPerWeek: int = Field(ge=1, le=48)
    facultyId: str
    facultyCode: str
    studentCount: int
    yearLevel: int
    # Periods of one lab session; None = all weekly periods in one go
    blockLength: Optional[int] = None


class ARoom(BaseModel):
    id: str
    name: str
    capacity: int
    roomType: Literal["theory", "lab"]


class AAvailability(BaseModel):
    facultyId: str
    dayOfWeek: int
    startPeriod: int
    endPeriod: int


class ASlot(BaseModel):
    sectionId: str
    subjectId: str
    facultyId: str
    classroomId: str
    day: int
    startPeriod: int
    endPeriod: int


class Problem(BaseModel):
    courses: List[ACourse] = Field(min_length=1)
    rooms: List[ARoom] = Field(min_length=1)
    # A faculty member without any row is available all week
    availability: List[AAvailability] = []
    # id -> [[day, period], ...] already committed by other departments
    busyFaculty: Dict[str, List[List[int]]] = {}
    busyRooms: Dict[str, List[List[int]]] = {}
    # Filled in by /complete for classes locked in place: section id -> cells in use, and
    # "section|subject" -> periods already taught per day
    busySections: Dict[str, List[List[int]]] = {}
    dayLoad: Dict[str, Dict[int, int]] = {}
    week: Week = Week()
    # Teachers whose own daily limit differs from the college's
    teacherMax: Dict[str, int] = {}


class Disruption(BaseModel):
    type: Literal["faculty", "room"]
    id: str
    days: List[int] = []  # empty = whole week


class CostWeights(BaseModel):
    """Disruption cost of one period; unplaced periods always cost more than any repair"""
    time: int = Field(10, ge=1, le=100)
    substitute: int = Field(8, ge=0, le=100)
    room: int = Field(3, ge=0, le=100)


class RepairRequest(Problem):
    currentSlots: List[ASlot] = Field(min_length=1)
    disruptions: List[Disruption] = Field(min_length=1)
    allowSubstitutes: bool = False
    weights: CostWeights = CostWeights()
    timeLimit: float = Field(20.0, gt=0, le=60)


class CompleteRequest(Problem):
    currentSlots: List[ASlot] = []
    lockedSlots: List[ASlot] = []
    weights: CostWeights = CostWeights()
    timeLimit: float = Field(20.0, gt=0, le=60)


class ResilienceRequest(Problem):
    currentSlots: List[ASlot] = Field(min_length=1)
    kind: Literal["faculty", "room"] = "faculty"
    allowSubstitutes: bool = False
    weights: CostWeights = CostWeights()
    maxScenarios: int = Field(60, ge=1, le=400)
    timeBudget: float = Field(60.0, gt=0, le=600)


class DiagnoseRequest(Problem):
    timeBudget: float = Field(45.0, gt=0, le=120)


# ---------------------------------------------------------------------------
# Shared helpers
# ---------------------------------------------------------------------------

def spans_lunch(start: int, length: int) -> bool:
    return any(start <= b < start + length - 1 for b in WEEK.get().breaks)


def block_length(c: ACourse) -> int:
    """Labs are one unbroken block; theory is placed period by period"""
    if c.subjectType != "lab":
        return 1
    n = c.blockLength
    return n if n and n < c.periodsPerWeek and c.periodsPerWeek % n == 0 else c.periodsPerWeek


def calendar_starts(c: ACourse):
    length = block_length(c)
    week = WEEK.get()
    for d in week.day_range:
        last = week.last(d, c.yearLevel)
        for s in range(1, last - length + 2):
            if not spans_lunch(s, length):
                yield d, s


def seats_needed(c: ACourse) -> int:
    return int(c.studentCount * WEEK.get().seats)


def room_fits(c: ACourse, r: ARoom) -> bool:
    return r.roomType == c.subjectType and r.capacity >= seats_needed(c)


def availability_map(p: Problem) -> Dict[str, set]:
    out: Dict[str, set] = {}
    for a in p.availability:
        out.setdefault(a.facultyId, set()).update((a.dayOfWeek, q) for q in range(a.startPeriod, a.endPeriod + 1))
    return out


def cells(d: int, s: int, length: int):
    return [(d, q) for q in range(s, s + length)]


def busy_sets(m: Dict[str, List[List[int]]]) -> Dict[str, set]:
    return {k: {(d, q) for d, q in v} for k, v in m.items()}


def new_solver(limit: float) -> cp_model.CpSolver:
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = max(0.05, limit)
    solver.parameters.num_search_workers = WORKERS
    solver.parameters.random_seed = 7
    return solver


def day_limit(p: "Problem", c: ACourse, d: int) -> int:
    """Most sessions of a course on one day"""
    load = p.dayLoad.get(f"{c.sectionId}|{c.subjectId}", {}).get(d, 0)
    if c.subjectType == "lab":
        return 0 if load else 1
    return max(0, WEEK.get().subjectPerDay - load)


def limit_teachers(m, p: "Problem", faculty_at, busy_f, enforce=None) -> None:
    """Teaching periods a day and in a row; `enforce` makes each teacher's limits optional"""
    week = WEEK.get()
    for f in sorted({f for f, _, _ in faculty_at}):
        per_day = p.teacherMax.get(f) or week.teacherPerDay
        windows = [(1, week.periods, per_day)] if per_day else []
        if week.teacherInRow:
            n = week.teacherInRow
            windows += [(q, q + n, n) for q in range(1, week.periods - n + 1) if not any(q <= b < q + n for b in week.breaks)]
        for d in week.day_range:
            for first, last, most in windows:
                vs = [v for q in range(first, last + 1) for v in faculty_at.get((f, d, q), ())]
                left = max(0, most - sum((d, q) in busy_f.get(f, ()) for q in range(first, last + 1)))
                if len(vs) > left:
                    con = m.Add(sum(vs) <= left)
                    if enforce:
                        con.OnlyEnforceIf(enforce(f))


def describe_cells(cs) -> str:
    """[(0,1),(0,2),(2,5)] -> 'Monday P1-P2, Wednesday P5'"""
    by_day = defaultdict(list)
    for d, q in sorted(set(cs)):
        by_day[d].append(q)
    parts = []
    for d, qs in by_day.items():
        runs, start = [], qs[0]
        for a, b in zip(qs, qs[1:] + [None]):
            if b != a + 1:
                runs.append(f"P{start}" if start == a else f"P{start}-P{a}")
                start = b
        parts.append(f"{DAY_NAMES[d]} {', '.join(runs)}")
    return ", ".join(parts)


def blocks_of(c: ACourse) -> int:
    return c.periodsPerWeek // block_length(c)


def loss_weight(p: Problem, w: CostWeights) -> int:
    """Cost of one lost period: more than every possible repair of the timetable together"""
    return max(w.time, w.room + w.substitute) * sum(c.periodsPerWeek for c in p.courses) + 1


def original_placement(p: Problem, slots: List[ASlot]) -> List[Dict[tuple, tuple]]:
    """Per course: (day, start) -> (room, teacher); theory is split into single periods"""
    index = {(c.sectionId, c.subjectId): i for i, c in enumerate(p.courses)}
    out: List[Dict[tuple, tuple]] = [dict() for _ in p.courses]
    for s in slots:
        i = index.get((s.sectionId, s.subjectId))
        if i is None:
            continue
        starts = [s.startPeriod] if p.courses[i].subjectType == "lab" else range(s.startPeriod, s.endPeriod + 1)
        for q in starts:
            out[i][s.day, q] = (s.classroomId, s.facultyId)
    return out


def placement_cost(p: Problem, original, w: CostWeights, i: int, d: int, s: int, r: str, f: str) -> int:
    orig = original[i].get((d, s))
    if orig is None:
        cost = w.time
    else:
        cost = (w.room if r != orig[0] else 0) + (w.substitute if f != orig[1] else 0)
    return cost * block_length(p.courses[i])


def subject_teachers(p: Problem):
    teaches = defaultdict(set)
    for c in p.courses:
        teaches[c.subjectId].add(c.facultyId)
    return teaches


# ---------------------------------------------------------------------------
# Step 1: time model with counted rooms (lower bound)
# ---------------------------------------------------------------------------

class BoundModel:
    """
    t[c, day, start, faculty] = 1 if course c is taught then; home[c, day, start] = 1 if it also
    keeps its original room. Classes needing q seats can use any free room with >= q seats;
    those sets are nested, so one count per seat threshold is exact for single periods and a
    relaxation for lab blocks, which must keep one room for several periods. With
    lab_rooms=True labs get explicit rooms instead (tighter, larger).

    off[kind, id, day] are literals that switch a teacher or room off for a day, so one model
    serves every disruption scenario.
    """

    def __init__(self, p: Problem, original, w: CostWeights, substitutes: bool, lab_rooms: bool = False):
        self.m = m = cp_model.CpModel()
        avail = availability_map(p)
        busy_f, busy_r, busy_s = busy_sets(p.busyFaculty), busy_sets(p.busyRooms), busy_sets(p.busySections)
        rooms = {r.id: r for r in p.rooms}
        teaches = subject_teachers(p)
        self.off: Dict[tuple, cp_model.IntVar] = {}
        off = lambda *k: self.off[k] if k in self.off else self.off.setdefault(k, m.NewBoolVar(""))

        self.t, terms = {}, []
        self.section_at, self.faculty_at = defaultdict(list), defaultdict(list)
        pool_at, per_course, per_day = defaultdict(list), defaultdict(list), defaultdict(list)
        room_at = defaultdict(list)
        for i, c in enumerate(p.courses):
            length = block_length(c)
            explicit = lab_rooms and c.subjectType == "lab"
            for d, s in calendar_starts(c):
                cs = cells(d, s, length)
                if any(cell in busy_s.get(c.sectionId, ()) for cell in cs):
                    continue
                orig = original[i].get((d, s))
                teachers = [orig[1] if orig else c.facultyId]
                # Substitutes cover a class where it stands; a moved class keeps its own teacher
                if substitutes and orig:
                    teachers += sorted(teaches[c.subjectId] - {orig[1]})
                here = []
                for f in teachers:
                    if any((f in avail and cell not in avail[f]) or cell in busy_f.get(f, ()) for cell in cs):
                        continue
                    v = m.NewBoolVar("")
                    self.t[i, d, s, f] = v
                    here.append(v)
                    if orig is None:
                        terms.append(w.time * length * v)
                    elif f != orig[1]:
                        terms.append(w.substitute * length * v)
                    for cell in cs:
                        self.faculty_at[f, *cell].append(v)
                if not here:
                    continue
                per_course[i] += here
                per_day[i, d] += here
                for cell in cs:
                    self.section_at[c.sectionId, *cell] += here
                    if not explicit:
                        pool_at[c.subjectType, *cell].append((seats_needed(c), here))
                if orig:
                    terms.append(w.room * length * sum(here))
                if explicit:
                    options = {r.id: m.NewBoolVar("") for r in p.rooms
                               if room_fits(c, r) and not any(cell in busy_r.get(r.id, ()) for cell in cs)}
                    m.Add(sum(options.values()) == sum(here))
                    for r, v in options.items():
                        for cell in cs:
                            room_at[r, *cell].append(v)
                    if orig and orig[0] in options:
                        terms.append(-w.room * length * options[orig[0]])
                elif orig:
                    r = rooms.get(orig[0])
                    if r and room_fits(c, r) and not any(cell in busy_r.get(r.id, ()) for cell in cs):
                        k = m.NewBoolVar("")
                        m.Add(k <= sum(here))
                        m.AddImplication(off("room", r.id, d), k.Not())
                        terms.append(-w.room * length * k)

        loss = loss_weight(p, w)
        for i, c in enumerate(p.courses):
            u = m.NewIntVar(0, blocks_of(c), "")
            m.Add(sum(per_course[i]) + u == blocks_of(c))
            terms.append(loss * block_length(c) * u)
        for (i, d), vs in per_day.items():
            if len(vs) > day_limit(p, p.courses[i], d):
                m.Add(sum(vs) <= day_limit(p, p.courses[i], d))
        for vs in self.section_at.values():
            m.AddAtMostOne(vs)
        for (f, d, _), vs in self.faculty_at.items():
            m.AddAtMostOne(vs + [off("faculty", f, d)])
        limit_teachers(m, p, self.faculty_at, busy_f)
        for (r, d, _), vs in room_at.items():
            m.AddAtMostOne(vs + [off("room", r, d)])
        for (kind, d, q), items in pool_at.items():
            free = [r for r in p.rooms if r.roomType == kind and (d, q) not in busy_r.get(r.id, ())]
            last = None
            for need in sorted({n for n, _ in items}):
                fitting = [r for r in free if r.capacity >= need]
                if len(fitting) == last:
                    continue  # the previous threshold covers more classes with the same rooms
                last = len(fitting)
                vs = [v for n, group in items if n >= need for v in group]
                m.Add(sum(vs) + sum(off("room", r.id, d) for r in fitting) <= len(fitting))
        self.objective = sum(terms)
        m.Minimize(self.objective)
        for (i, d, s, f), v in self.t.items():
            m.AddHint(v, 1 if original[i].get((d, s), (None, None))[1] == f else 0)

    def literals(self, disruptions) -> list:
        return [self.off[x.type, x.id, d] for x in disruptions for d in (x.days or WEEK.get().day_range) if (x.type, x.id, d) in self.off]

    def placement(self, solver) -> List[tuple]:
        return [k for k, v in self.t.items() if solver.Value(v)]


def assign_rooms(p: Problem, original, w: CostWeights, placed: List[tuple], disruptions, limit: float = 5.0,
                 drop: bool = False) -> Optional[List[tuple]]:
    """
    Cheapest rooms for classes already fixed in time, or None if they do not all fit.
    With drop=True classes that do not fit are left out instead.
    """
    busy_r = busy_sets(p.busyRooms)
    closed = {(x.id, d) for x in disruptions if x.type == "room" for d in (x.days or WEEK.get().day_range)}
    m = cp_model.CpModel()
    x, at, terms = {}, defaultdict(list), []
    for (i, d, s, f) in placed:
        c = p.courses[i]
        cs = cells(d, s, block_length(c))
        options = [r.id for r in p.rooms if room_fits(c, r) and (r.id, d) not in closed and not any(cell in busy_r.get(r.id, ()) for cell in cs)]
        if not options:
            if drop:
                continue
            return None
        for r in options:
            v = x[i, d, s, r, f] = m.NewBoolVar("")
            for cell in cs:
                at[r, *cell].append(v)
        here = [x[i, d, s, r, f] for r in options]
        if drop:
            m.AddAtMostOne(here)
            terms.append(loss_weight(p, w) * block_length(c) * (1 - sum(here)))
        else:
            m.AddExactlyOne(here)
    for vs in at.values():
        m.AddAtMostOne(vs)
    m.Minimize(sum(terms) + sum(placement_cost(p, original, w, *k) * v for k, v in x.items()))
    solver = new_solver(limit)
    if solver.Solve(m) not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return None
    return [k for k, v in x.items() if solver.Value(v)]


def total_cost(p: Problem, original, w: CostWeights, chosen: List[tuple]) -> int:
    placed = sum(block_length(p.courses[k[0]]) for k in chosen)
    lost = sum(c.periodsPerWeek for c in p.courses) - placed
    return sum(placement_cost(p, original, w, *k) for k in chosen) + loss_weight(p, w) * lost


# ---------------------------------------------------------------------------
# Exact repair model
# ---------------------------------------------------------------------------

class RepairModel:
    """x[c, day, start, room, faculty] = 1 if course c is taught there (exact, but larger)"""

    def __init__(self, p: Problem, original, w: CostWeights, substitutes: bool, disruptions=()):
        self.m = m = cp_model.CpModel()
        avail = availability_map(p)
        busy_f, busy_r, busy_s = busy_sets(p.busyFaculty), busy_sets(p.busyRooms), busy_sets(p.busySections)
        off = {(x.type, x.id, d) for x in disruptions for d in (x.days or WEEK.get().day_range)}
        teaches = subject_teachers(p)
        self.x: Dict[tuple, cp_model.IntVar] = {}
        at, per_course, per_day = defaultdict(list), defaultdict(list), defaultdict(list)
        for i, c in enumerate(p.courses):
            length = block_length(c)
            fitting = [r for r in p.rooms if room_fits(c, r)]
            for d, s in calendar_starts(c):
                cs = cells(d, s, length)
                if any(cell in busy_s.get(c.sectionId, ()) for cell in cs):
                    continue
                orig = original[i].get((d, s))
                teachers = [orig[1] if orig else c.facultyId]
                if substitutes and orig:
                    teachers += sorted(teaches[c.subjectId] - {orig[1]})
                for f in teachers:
                    if ("faculty", f, d) in off or any((f in avail and cell not in avail[f]) or cell in busy_f.get(f, ()) for cell in cs):
                        continue
                    for r in fitting:
                        if ("room", r.id, d) in off or any(cell in busy_r.get(r.id, ()) for cell in cs):
                            continue
                        v = self.x[i, d, s, r.id, f] = m.NewBoolVar("")
                        per_course[i].append(v)
                        per_day[i, d].append(v)
                        for cell in cs:
                            at["section", c.sectionId, *cell].append(v)
                            at["faculty", f, *cell].append(v)
                            at["room", r.id, *cell].append(v)
        self.unplaced = {}
        for i, c in enumerate(p.courses):
            u = self.unplaced[i] = m.NewIntVar(0, blocks_of(c), "")
            m.Add(sum(per_course[i]) + u == blocks_of(c))
        for (i, d), vs in per_day.items():
            if len(vs) > day_limit(p, p.courses[i], d):
                m.Add(sum(vs) <= day_limit(p, p.courses[i], d))
        for vs in at.values():
            m.AddAtMostOne(vs)
        limit_teachers(m, p, {k[1:]: vs for k, vs in at.items() if k[0] == "faculty"}, busy_f)
        self.objective = sum(placement_cost(p, original, w, *k) * v for k, v in self.x.items()) + sum(
            loss_weight(p, w) * block_length(p.courses[i]) * u for i, u in self.unplaced.items())
        m.Minimize(self.objective)

    def hint(self, chosen):
        chosen = set(chosen)
        self.m.ClearHints()
        for k, v in self.x.items():
            self.m.AddHint(v, 1 if k in chosen else 0)


def outcome(p: Problem, original, w: CostWeights, selected: List[tuple]) -> dict:
    """Readable description of a repaired timetable"""
    slots, changes, kept, lost = [], [], 0, 0
    chosen = defaultdict(list)
    for (i, d, s, r, f) in selected:
        chosen[i].append((d, s, r, f))
    place = lambda d, s, r, f: {"day": d, "startPeriod": s, "roomId": r, "facultyId": f}
    for i, c in enumerate(p.courses):
        length, orig = block_length(c), original[i]
        taken = {(d, s) for d, s, _, _ in chosen[i]}
        vacated = sorted(k for k in orig if k not in taken)
        label = {"sectionName": c.sectionName, "subjectCode": c.subjectCode, "periods": length}
        for d, s, r, f in sorted(chosen[i]):
            slots.append(ASlot(sectionId=c.sectionId, subjectId=c.subjectId, facultyId=f, classroomId=r,
                               day=d, startPeriod=s, endPeriod=s + length - 1))
            o = orig.get((d, s))
            if o == (r, f):
                kept += length
            elif o:
                changes.append({**label, "kind": "substitute" if f != o[1] else "room", "from": place(d, s, *o), "to": place(d, s, r, f)})
            else:
                src = vacated.pop(0) if vacated else None
                changes.append({**label, "kind": "time", "from": src and place(*src, *orig[src]), "to": place(d, s, r, f)})
        short = blocks_of(c) - len(chosen[i])
        lost += short * length
        for src in vacated[:short]:
            changes.append({**label, "kind": "lost", "from": place(*src, *orig[src]), "to": None})
    count = lambda k: sum(x["periods"] for x in changes if x["kind"] == k)
    return {"slots": slots, "changes": changes, "periodsKept": kept, "periodsMoved": count("time"),
            "periodsSubstituted": count("substitute"), "periodsRoomChanged": count("room"), "periodsLost": lost,
            "disruptionCost": sum(placement_cost(p, original, w, *k) for k in selected)}


def solve_repair(p: Problem, original, w: CostWeights, substitutes: bool, disruptions, limit: float,
                 bound_model: Optional[BoundModel] = None, refine: bool = False):
    """Returns (placements or None, proven minimal, lower bound, method)"""
    deadline = time.time() + limit
    left = lambda: max(0.1, deadline - time.time())
    cost_of = lambda chosen: total_cost(p, original, w, chosen)
    best, bound = None, 0
    for lab_rooms in (False, True):
        bm = bound_model if bound_model and not lab_rooms else BoundModel(p, original, w, substitutes, lab_rooms)
        bm.m.ClearAssumptions()
        bm.m.AddAssumptions(bm.literals(disruptions))
        solver = new_solver(left() * 0.5)
        status = solver.Solve(bm.m)
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            continue
        optimal = status == cp_model.OPTIMAL
        bound = max(bound, round(solver.ObjectiveValue()) if optimal else solver.BestObjectiveBound())
        placed = bm.placement(solver)
        # Dropping classes without a room always leaves a usable, if not minimal, repair
        found = assign_rooms(p, original, w, placed, disruptions, left() * 0.5) or assign_rooms(
            p, original, w, placed, disruptions, max(1.0, left() * 0.5), drop=True)
        if found is not None and (best is None or cost_of(found) < cost_of(best)):
            best = found
        if best is not None and cost_of(best) <= bound + 1e-6:
            if refine and optimal:
                best = refine_quality(bm, cost_of(best), placed, p, original, w, disruptions) or best
            return best, True, bound, "tight bound" if lab_rooms else "bound"

    rm = RepairModel(p, original, w, substitutes, disruptions)
    if best is not None:
        rm.hint(best)
    rm.m.Add(rm.objective >= int(bound))
    exact = new_solver(left())
    status = exact.Solve(rm.m)
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        bound = max(bound, exact.BestObjectiveBound())
        found = [k for k, v in rm.x.items() if exact.Value(v)]
        if best is None or cost_of(found) <= cost_of(best):
            best = found
    return best, best is not None and cost_of(best) <= bound + 1e-6, bound, "exact"


def verify(p: Problem, slots: List[ASlot], disruptions: List[Disruption]) -> List[str]:
    """Re-checks a result against the rules without using the solver model"""
    problems = []
    avail, busy_f, busy_r, busy_s = availability_map(p), busy_sets(p.busyFaculty), busy_sets(p.busyRooms), busy_sets(p.busySections)
    rooms = {r.id: r for r in p.rooms}
    course = {(c.sectionId, c.subjectId): c for c in p.courses}
    off = {(x.type, x.id, d) for x in disruptions for d in (x.days or WEEK.get().day_range)}
    used, per_day, placed = set(), defaultdict(int), defaultdict(int)
    for s in slots:
        c, r = course[s.sectionId, s.subjectId], rooms[s.classroomId]
        name = f"{c.subjectCode} {c.sectionName} {DAY_NAMES[s.day]} P{s.startPeriod}"
        length = s.endPeriod - s.startPeriod + 1
        placed[s.sectionId, s.subjectId] += length
        if (s.day, s.startPeriod) not in set(calendar_starts(c)) or length != block_length(c):
            problems.append(f"{name}: breaks the calendar or lab-block rule")
        if not room_fits(c, r):
            problems.append(f"{name}: room {r.name} does not fit")
        if ("faculty", s.facultyId, s.day) in off or ("room", s.classroomId, s.day) in off:
            problems.append(f"{name}: uses an unavailable teacher or room")
        per_day[s.sectionId, s.subjectId, s.day] += 1 if c.subjectType == "lab" else length
        for cell in cells(s.day, s.startPeriod, length):
            for who in (("s", s.sectionId), ("f", s.facultyId), ("r", s.classroomId)):
                if (who, cell) in used:
                    problems.append(f"{name}: double booking")
                used.add((who, cell))
            if cell in busy_s.get(s.sectionId, ()):
                problems.append(f"{name}: overlaps a locked class")
            if cell in busy_f.get(s.facultyId, ()) or cell in busy_r.get(s.classroomId, ()):
                problems.append(f"{name}: clashes with another department")
            if s.facultyId in avail and cell not in avail[s.facultyId]:
                problems.append(f"{name}: outside the teacher's availability")
    problems += ["daily subject limit broken" for (sec, sub, d), n in per_day.items() if n > day_limit(p, course[sec, sub], d)]
    week = WEEK.get()
    for f in {s.facultyId for s in slots}:
        per_day = p.teacherMax.get(f) or week.teacherPerDay
        for d in week.day_range:
            total = run = 0
            for q in range(1, week.periods + 1):
                run = 0 if q - 1 in week.breaks else run
                teaching = (("f", f), (d, q)) in used or (d, q) in busy_f.get(f, ())
                total, run = (total + 1, run + 1) if teaching else (total, 0)
                if week.teacherInRow and run > week.teacherInRow:
                    problems.append("a teacher has too many periods in a row")
            if per_day and total > per_day:
                problems.append("a teacher has too many periods in a day")
    problems += ["too many periods placed" for k, n in placed.items() if n > course[k].periodsPerWeek]
    return problems


def refine_quality(bm: BoundModel, cost: int, placed, p, original, w, disruptions, limit: float = 1.5) -> Optional[List[tuple]]:
    """Among repairs of the same minimal cost, prefer fewer idle gaps and fewer afternoon classes"""
    m = bm.m
    m.Add(bm.objective <= cost)
    spans = []
    periods = WEEK.get().periods
    morning = min(WEEK.get().breaks, default=(periods + 1) // 2)
    for table in (bm.section_at, bm.faculty_at):
        groups = defaultdict(list)
        for (who, d, q), vs in table.items():
            groups[who, d].append((q, vs))
        for day_cells in groups.values():
            lo, hi = m.NewIntVar(1, periods + 1, ""), m.NewIntVar(0, periods + 1, "")
            m.Add(hi >= lo - 1)
            for q, vs in day_cells:
                m.Add(lo <= q + (periods + 1) * (1 - sum(vs)))
                m.Add(hi >= q * sum(vs))
            spans.append(hi - lo + 1)
    m.Minimize(4 * sum(spans) + sum(v for (i, d, s, f), v in bm.t.items() if s > morning))
    m.ClearHints()
    keep = set(placed)
    for k, v in bm.t.items():
        m.AddHint(v, 1 if k in keep else 0)
    solver = new_solver(limit)
    if solver.Solve(m) not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return None
    chosen = assign_rooms(p, original, w, bm.placement(solver), disruptions)
    # Accept only if the proven minimal cost is unchanged once rooms are assigned
    return chosen if chosen is not None and total_cost(p, original, w, chosen) == cost else None


@router.post("/repair")
def repair(req: RepairRequest):
    WEEK.set(req.week)
    started = time.time()
    original = original_placement(req, req.currentSlots)
    chosen, proven, bound, method = solve_repair(req, original, req.weights, req.allowSubstitutes, req.disruptions, req.timeLimit, refine=True)
    elapsed = lambda: int((time.time() - started) * 1000)
    if chosen is None:
        return {"success": False, "message": "No repair found within the time limit", "solveTimeMs": elapsed()}
    result = outcome(req, original, req.weights, chosen)
    problems = verify(req, result["slots"], req.disruptions)
    return {"success": not problems, "provenMinimal": proven, "method": method, "lowerBound": bound,
            "totalCost": total_cost(req, original, req.weights, chosen), "verificationProblems": problems, **result,
            "periodsTotal": sum(c.periodsPerWeek for c in req.courses), "solveTimeMs": elapsed()}


def without_locked(req: CompleteRequest) -> Problem:
    """The remaining problem once locked classes are treated as time already taken"""
    taken = defaultdict(int)
    busy = {k: defaultdict(list, {i: list(v) for i, v in getattr(req, k).items()}) for k in ("busyFaculty", "busyRooms", "busySections")}
    load: Dict[str, Dict[int, int]] = defaultdict(lambda: defaultdict(int))
    for s in req.lockedSlots:
        length = s.endPeriod - s.startPeriod + 1
        taken[s.sectionId, s.subjectId] += length
        load[f"{s.sectionId}|{s.subjectId}"][s.day] += length
        for d, q in cells(s.day, s.startPeriod, length):
            busy["busyFaculty"][s.facultyId].append([d, q])
            busy["busyRooms"][s.classroomId].append([d, q])
            busy["busySections"][s.sectionId].append([d, q])
    courses = []
    for c in req.courses:
        left = c.periodsPerWeek - taken[c.sectionId, c.subjectId]
        if left > 0 and left % block_length(c) == 0:
            courses.append(c.model_copy(update={"periodsPerWeek": left, "blockLength": block_length(c) if c.subjectType == "lab" else None}))
    return Problem.model_construct(courses=courses, rooms=req.rooms, availability=req.availability, week=req.week, teacherMax=req.teacherMax,
                                   dayLoad={k: dict(v) for k, v in load.items()}, **{k: dict(v) for k, v in busy.items()})


@router.post("/complete")
def complete(req: CompleteRequest):
    """
    Places every missing class with the fewest changes. Classes in currentSlots may move,
    classes in lockedSlots may not. The proof covers the problem with the locks in force.
    """
    WEEK.set(req.week)
    started = time.time()
    elapsed = lambda: int((time.time() - started) * 1000)
    p = without_locked(req)
    if not p.courses:
        return {"success": True, "slots": [], "changes": [], "periodsLost": 0, "periodsMoved": 0, "provenMinimal": True, "solveTimeMs": elapsed()}
    original = original_placement(p, req.currentSlots)
    chosen, proven, _, _ = solve_repair(p, original, req.weights, False, [], req.timeLimit)
    if chosen is None:
        return {"success": False, "message": "No arrangement found within the time limit", "solveTimeMs": elapsed()}
    result = outcome(p, original, req.weights, chosen)
    # Missing classes have no earlier place; outcome() reports them as time changes from None
    result["periodsPlaced"] = sum(x["periods"] for x in result["changes"] if x["kind"] == "time" and x["from"] is None)
    result["periodsMoved"] -= result["periodsPlaced"]
    problems = verify(p, result["slots"], [])
    return {"success": not problems, "provenMinimal": proven, "verificationProblems": problems, **result, "solveTimeMs": elapsed()}


@router.post("/resilience")
def resilience(req: ResilienceRequest):
    WEEK.set(req.week)
    started = time.time()
    original = original_placement(req, req.currentSlots)
    bm = BoundModel(req, original, req.weights, req.allowSubstitutes)
    load = defaultdict(int)
    for s in req.currentSlots:
        load[s.facultyId if req.kind == "faculty" else s.classroomId, s.day] += s.endPeriod - s.startPeriod + 1

    # Periods already missing are not the fault of a scenario
    base, proven, _, _ = solve_repair(req, original, req.weights, req.allowSubstitutes, [], min(20.0, req.timeBudget), bm)
    if base is None or not proven:
        return {"success": False, "message": "The current timetable could not be checked within the time budget"}
    baseline = outcome(req, original, req.weights, base)

    ordered = sorted(load.items(), key=lambda kv: (-kv[1], kv[0]))
    scenarios = []
    for (who, d), periods in ordered[: req.maxScenarios]:
        item = {"id": who, "day": d, "periodsAffected": periods, "outcome": "unknown"}
        scenarios.append(item)
        remaining = req.timeBudget - (time.time() - started)
        if remaining <= 0.2:
            continue
        chosen, proven, _, _ = solve_repair(req, original, req.weights, req.allowSubstitutes,
                                            [Disruption(type=req.kind, id=who, days=[d])], min(8.0, remaining), bm)
        if chosen is None:
            continue
        o = outcome(req, original, req.weights, chosen)
        lost = max(0, o["periodsLost"] - baseline["periodsLost"])
        # A loss only counts as fact when it is proven unavoidable
        item.update(outcome="absorbed" if lost == 0 else "fails" if proven else "unknown", proven=proven, periodsLost=lost,
                    periodsMoved=o["periodsMoved"], periodsSubstituted=o["periodsSubstituted"], periodsRoomChanged=o["periodsRoomChanged"])
    decided = [s for s in scenarios if s["outcome"] != "unknown"]
    absorbed = [s for s in decided if s["outcome"] == "absorbed"]
    return {"success": True, "kind": req.kind, "scenarios": scenarios,
            "scenariosPossible": len(ordered), "scenariosTested": len(decided),
            "resilienceScore": len(absorbed) / len(decided) if decided else None,
            "meanPeriodsMoved": sum(s["periodsMoved"] for s in absorbed) / len(absorbed) if absorbed else None,
            "baselinePeriodsMissing": baseline["periodsLost"], "baselineNeedsRepair": bool(baseline["changes"]),
            "solveTimeMs": int((time.time() - started) * 1000)}


# ---------------------------------------------------------------------------
# Diagnosis
# ---------------------------------------------------------------------------

class TimeModel:
    """
    Time-only model: rooms are counted instead of assigned. A class needing q seats can use
    any free room with >= q seats, so those sets are nested and counting per threshold is
    exact for single periods and a relaxation for lab blocks. Infeasible here therefore means
    truly infeasible; feasible here is confirmed afterwards with rooms assigned.
    """

    def __init__(self, p: Problem, relaxed: bool):
        self.p = p
        self.m = m = cp_model.CpModel()
        self.avail = availability_map(p)
        busy_f, busy_r, busy_s = busy_sets(p.busyFaculty), busy_sets(p.busyRooms), busy_sets(p.busySections)
        self.groups: Dict[tuple, cp_model.IntVar] = {}
        self.y = {}
        self.outside = {}
        section_at, faculty_at, per_day, per_course = (defaultdict(list) for _ in range(4))
        pool_at = defaultdict(list)

        for i, c in enumerate(p.courses):
            length = block_length(c)
            for d, s in calendar_starts(c):
                cs = cells(d, s, length)
                if any(cell in busy_s.get(c.sectionId, ()) for cell in cs):
                    continue
                if any(cell in busy_f.get(c.facultyId, ()) for cell in cs):
                    if relaxed:
                        continue
                    v = m.NewBoolVar("")
                    m.AddImplication(self.group("committed", c.facultyId), v.Not())
                else:
                    v = m.NewBoolVar("")
                self.y[i, d, s] = v
                outside = [cell for cell in cs if c.facultyId in self.avail and cell not in self.avail[c.facultyId]]
                if outside:
                    self.outside[i, d, s] = outside
                    if not relaxed:
                        m.AddImplication(self.group("availability", c.facultyId), v.Not())
                per_course[i].append(v)
                per_day[i, d].append(v)
                for cell in cs:
                    section_at[c.sectionId, *cell].append(v)
                    faculty_at[c.facultyId, *cell].append(v)
                    pool_at[c.subjectType, *cell].append((seats_needed(c), v))

        self.unplaced = {}
        for i, c in enumerate(p.courses):
            blocks = blocks_of(c)
            if relaxed:
                self.unplaced[i] = m.NewIntVar(0, blocks, "")
                m.Add(sum(per_course[i]) + self.unplaced[i] == blocks)
            else:
                m.Add(sum(per_course[i]) >= blocks).OnlyEnforceIf(self.group("demand", i))
        for (i, d), vs in per_day.items():
            if len(vs) > day_limit(p, p.courses[i], d):
                con = m.Add(sum(vs) <= day_limit(p, p.courses[i], d))
                if not relaxed:
                    con.OnlyEnforceIf(self.group("daily", "all"))
        for table in (section_at, faculty_at):
            for vs in table.values():
                m.AddAtMostOne(vs)
        limit_teachers(m, p, faculty_at, busy_f, None if relaxed else lambda f: self.group("limit", f))

        self.extra_rooms = {}
        for (kind, d, q), items in pool_at.items():
            free = [r.capacity for r in p.rooms if r.roomType == kind and (d, q) not in busy_r.get(r.id, ())]
            if relaxed:
                self.extra_rooms[kind, d, q] = m.NewIntVar(0, len(items), "")
            last = None
            for need in sorted({n for n, _ in items}):
                count = sum(1 for cap in free if cap >= need)
                if count == last:
                    continue  # the previous (lower) threshold covers a superset of classes
                last = count
                vs = [v for n, v in items if n >= need]
                if len(vs) <= count:
                    continue
                if relaxed:
                    m.Add(sum(vs) <= count + self.extra_rooms[kind, d, q])
                else:
                    m.Add(sum(vs) <= count).OnlyEnforceIf(self.group("rooms", kind))

    def group(self, kind, who):
        if (kind, who) not in self.groups:
            self.groups[kind, who] = self.m.NewBoolVar("")
        return self.groups[kind, who]

    def solve(self, active, limit):
        """Returns (status, core) with only the given rule groups enforced"""
        self.m.ClearAssumptions()
        self.m.AddAssumptions([self.groups[g] for g in active])
        solver = new_solver(limit)
        status = solver.Solve(self.m)
        core = None
        if status == cp_model.INFEASIBLE:
            by_index = {self.groups[g].Index(): g for g in active}
            core = [by_index[i] for i in solver.SufficientAssumptionsForInfeasibility() if i in by_index]
        return status, core


def minimal_conflict(tm: TimeModel, deadline: float):
    """Deletion-based MUS. Returns (status, groups, provenMinimal)."""
    status, core = tm.solve(list(tm.groups), max(1.0, (deadline - time.time()) / 2))
    if status != cp_model.INFEASIBLE:
        return status, None, False
    core = core or list(tm.groups)
    # Try to drop demands first: the shorter the list of classes, the easier it is to read
    order = {"demand": 0, "daily": 1, "limit": 2, "committed": 3, "rooms": 4, "availability": 5}
    pending = sorted(core, key=lambda g: (order[g[0]], str(g[1])))
    needed, proven = [], True
    while pending:
        g, rest = pending[0], pending[1:]
        left = deadline - time.time()
        if left <= 0.1:
            return status, needed + pending, False
        st, smaller = tm.solve(needed + rest, min(5.0, left))
        if st == cp_model.INFEASIBLE:
            keep = set(smaller) if smaller else set(rest)
            pending = [x for x in rest if x in keep]
        else:
            if st == cp_model.UNKNOWN:
                proven = False
            needed.append(g)
            pending = rest
    return status, needed, proven


def describe_group(p: Problem, g) -> dict:
    kind, who = g
    if kind == "demand":
        c = p.courses[who]
        text = f"{c.sectionName} needs {c.periodsPerWeek} period(s) of {c.subjectCode} with {c.facultyCode}"
        return {"rule": "Weekly periods", "text": text, "subjectCode": c.subjectCode, "sectionName": c.sectionName}
    if kind == "daily":
        return {"rule": "Daily limit", "text": f"At most {WEEK.get().subjectPerDay} period(s) of one theory subject per day, and one session of a lab"}
    if kind == "rooms":
        n = sum(1 for r in p.rooms if r.roomType == who)
        return {"rule": "Rooms", "text": f"Only {n} {who} room(s), minus periods booked by other departments and rooms too small for a class"}
    code = next(c.facultyCode for c in p.courses if c.facultyId == who)
    if kind == "limit":
        week = WEEK.get()
        per_day = p.teacherMax.get(who) or week.teacherPerDay
        parts = ([f"{per_day} periods a day"] if per_day else []) + ([f"{week.teacherInRow} in a row"] if week.teacherInRow else [])
        return {"rule": "Teacher limits", "text": f"{code} may teach at most {' and '.join(parts)}", "facultyId": who}
    if kind == "availability":
        cs = availability_map(p)[who]
        return {"rule": "Faculty availability", "text": f"{code} is only available {describe_cells(cs)}" if cs else f"{code} is not available", "facultyId": who}
    return {"rule": "Other departments", "text": f"{code} already teaches {describe_cells(busy_sets(p.busyFaculty)[who])} for other departments", "facultyId": who}


def confirm(p: Problem, limit: float) -> Optional[bool]:
    """True/False if a full timetable with rooms exists / provably does not; None if undecided"""
    w = CostWeights()
    chosen, proven, _, _ = solve_repair(p, original_placement(p, []), w, False, [], limit)
    if chosen is None:
        return None
    if sum(block_length(p.courses[k[0]]) for k in chosen) == sum(c.periodsPerWeek for c in p.courses):
        return True
    return False if proven else None


def cheapest_fix(p: Problem, limit: float) -> Optional[dict]:
    """
    Smallest change to the inputs that makes a timetable possible: teacher periods outside
    declared availability (cost 1), extra room-periods (cost 3), dropped periods (cost 10).
    The fix is applied to a copy of the problem and confirmed with rooms assigned.
    """
    started = time.time()
    tm = TimeModel(p, relaxed=True)
    tm.m.Minimize(
        sum(len(o) * tm.y[k] for k, o in tm.outside.items())
        + sum(3 * e for e in tm.extra_rooms.values())
        + sum(10 * block_length(p.courses[i]) * u for i, u in tm.unplaced.items()))
    solver = new_solver(limit * 0.6)
    status = solver.Solve(tm.m)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return None

    fixed = p.model_copy(deep=True)
    actions = []
    extend = defaultdict(set)
    for k, outside in tm.outside.items():
        if solver.Value(tm.y[k]):
            extend[p.courses[k[0]].facultyId].update(outside)
    for f, cs in extend.items():
        code = next(c.facultyCode for c in p.courses if c.facultyId == f)
        actions.append({"type": "availability", "facultyId": f, "periods": len(cs), "text": f"Make {code} available {describe_cells(cs)}"})
        fixed.availability += [AAvailability(facultyId=f, dayOfWeek=d, startPeriod=q, endPeriod=q) for d, q in cs]
    for kind in ("theory", "lab"):
        need = {(d, q): solver.Value(v) for (k, d, q), v in tm.extra_rooms.items() if k == kind and solver.Value(v)}
        if not need:
            continue
        seats = max(seats_needed(c) for c in p.courses if c.subjectType == kind)
        actions.append({"type": "rooms", "roomType": kind, "periods": sum(need.values()),
                        "text": f"Provide {max(need.values())} more {kind} room(s) ({seats}+ seats) on {describe_cells(need)}"})
        for n in range(max(need.values())):
            rid = f"__extra_{kind}_{n}"
            fixed.rooms.append(ARoom(id=rid, name=rid, capacity=seats, roomType=kind))
            fixed.busyRooms[rid] = [[d, q] for d in WEEK.get().day_range for q in range(1, WEEK.get().periods + 1) if need.get((d, q), 0) <= n]
    for i, u in tm.unplaced.items():
        n = solver.Value(u)
        if n:
            c = p.courses[i]
            lost = n * block_length(c)
            actions.append({"type": "reduce", "periods": lost, "text": f"Drop or reassign {lost} period(s) of {c.subjectCode} for {c.sectionName}"})
            if n == blocks_of(c):
                fixed.courses = [x for x in fixed.courses if (x.sectionId, x.subjectId) != (c.sectionId, c.subjectId)]
            else:
                for x in fixed.courses:
                    if (x.sectionId, x.subjectId) == (c.sectionId, c.subjectId):
                        x.periodsPerWeek -= lost
    if not actions:
        return None
    ok = confirm(fixed, max(1.0, limit - (time.time() - started))) if fixed.courses else True
    return {"actions": actions, "cost": int(solver.ObjectiveValue()), "provenCheapest": status == cp_model.OPTIMAL, "verified": ok is True}


def bottlenecks(p: Problem) -> List[dict]:
    """Teachers and room pools by how much of their usable time is needed"""
    avail, busy = availability_map(p), busy_sets(p.busyFaculty)
    grid = {(d, q) for d in WEEK.get().day_range for q in range(1, WEEK.get().periods + 1)}
    need, code = defaultdict(int), {}
    for c in p.courses:
        need[c.facultyId] += c.periodsPerWeek
        code[c.facultyId] = c.facultyCode
    rows = [{"kind": "faculty", "name": code[f], "needed": n, "available": len((avail.get(f, grid) & grid) - busy.get(f, set()))}
            for f, n in need.items()]
    for kind in ("theory", "lab"):
        rooms = [r for r in p.rooms if r.roomType == kind]
        n = sum(c.periodsPerWeek for c in p.courses if c.subjectType == kind)
        if n:
            free = sum(len(grid - {tuple(x) for x in p.busyRooms.get(r.id, [])}) for r in rooms)
            rows.append({"kind": "rooms", "name": f"{kind} rooms", "needed": n, "available": free})
    for r in rows:
        r["load"] = r["needed"] / r["available"] if r["available"] else None
    return sorted(rows, key=lambda r: -(r["load"] if r["load"] is not None else 1e9))[:8]


@router.post("/diagnose")
def diagnose(req: DiagnoseRequest):
    WEEK.set(req.week)
    started = time.time()
    deadline = started + req.timeBudget
    done = lambda **kw: {"success": True, "bottlenecks": bottlenecks(req), "conflict": [], "conflictMinimal": False, "fix": None,
                         **kw, "solveTimeMs": int((time.time() - started) * 1000)}

    # A class no room can hold needs no search
    homeless = [c for c in req.courses if not any(room_fits(c, r) for r in req.rooms)]
    if homeless:
        c = homeless[0]
        return done(verdict="infeasible", conflictMinimal=True, conflict=[
            {"rule": "Rooms", "text": f"No {c.subjectType} room seats {seats_needed(c)} students, which {c.subjectCode} for {c.sectionName} needs"}],
            fix={"actions": [{"type": "rooms", "text": f"Add a {c.subjectType} room with at least {seats_needed(x)} seats for {x.subjectCode} ({x.sectionName})"} for x in homeless],
                 "provenCheapest": False, "verified": False})

    tm = TimeModel(req, relaxed=False)
    status, groups, proven = minimal_conflict(tm, started + req.timeBudget * 0.5)
    left = max(2.0, deadline - time.time())
    if groups is not None:
        order = ["demand", "availability", "limit", "committed", "rooms", "daily"]
        groups = sorted(groups, key=lambda g: (order.index(g[0]), str(g[1])))
        return done(verdict="infeasible", conflict=[describe_group(req, g) for g in groups], conflictMinimal=proven,
                    fix=cheapest_fix(req, left))
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        ok = confirm(req, left)
        if ok is False:
            return done(verdict="infeasible", conflict=[{"rule": "Rooms", "text": "Every class fits by time, but no assignment of rooms works for all lab blocks at once"}])
        return done(verdict="feasible" if ok else "undecided")
    return done(verdict="undecided")

"""python -m unittest test_assurance   (from ilp-solver/)"""

import itertools
import random
import unittest

import assurance as a


def course(sec, sub, fac, periods=1, kind="theory", students=60, year=2):
    return dict(sectionId=sec, sectionName=sec, subjectId=sub, subjectCode=sub, subjectType=kind, periodsPerWeek=periods,
                facultyId=fac, facultyCode=fac, studentCount=students, yearLevel=year)


def room(i, kind="theory", cap=60):
    return dict(id=i, name=i, capacity=cap, roomType=kind)


def avail(f, d, s, e):
    return dict(facultyId=f, dayOfWeek=d, startPeriod=s, endPeriod=e)


def slot(c, r, d, s, e=None):
    return dict(sectionId=c["sectionId"], subjectId=c["subjectId"], facultyId=c["facultyId"], classroomId=r, day=d, startPeriod=s, endPeriod=e or s)


class Diagnose(unittest.TestCase):
    def run_(self, **kw):
        return a.diagnose(a.DiagnoseRequest(**kw))

    def test_feasible_is_confirmed(self):
        r = self.run_(courses=[course("A", "M", "F1", 4), course("A", "L", "F2", 3, "lab")], rooms=[room("R"), room("L", "lab")])
        self.assertEqual(r["verdict"], "feasible")

    def test_conflict_names_only_the_rules_involved(self):
        # F1 has 2 usable periods for 3 periods of teaching; F2 is irrelevant
        r = self.run_(courses=[course("A", "M", "F1", 2), course("B", "M", "F1", 1), course("B", "P", "F2", 4)],
                      rooms=[room("R"), room("S")], availability=[avail("F1", 0, 1, 2)])
        self.assertEqual(r["verdict"], "infeasible")
        self.assertTrue(r["conflictMinimal"])
        self.assertEqual(sorted(c["rule"] for c in r["conflict"]), ["Faculty availability", "Weekly periods", "Weekly periods"])
        self.assertTrue(r["fix"]["verified"] and r["fix"]["provenCheapest"])
        self.assertEqual(r["fix"]["cost"], 1)

    def test_room_shortage_fix(self):
        # Two labs at the only time both teachers have, one lab room
        r = self.run_(courses=[course("A", "L1", "F1", 3, "lab"), course("B", "L2", "F2", 3, "lab")], rooms=[room("L", "lab")],
                      availability=[avail("F1", 0, 1, 3), avail("F2", 0, 1, 3)])
        self.assertEqual(r["verdict"], "infeasible")
        self.assertIn("Rooms", [c["rule"] for c in r["conflict"]])
        self.assertTrue(r["fix"]["verified"])

    def test_class_too_big_for_every_room(self):
        r = self.run_(courses=[course("A", "M", "F1", students=200)], rooms=[room("R")])
        self.assertEqual((r["verdict"], r["conflictMinimal"]), ("infeasible", True))

    def test_every_reported_rule_is_needed(self):
        cs = [course("A", "M", "F1", 3), course("B", "M", "F1", 3), course("C", "N", "F3", 2)]
        p = a.DiagnoseRequest(courses=cs, rooms=[room("R"), room("S")], availability=[avail("F1", 0, 1, 4), avail("F1", 1, 1, 1)])
        tm = a.TimeModel(p, relaxed=False)
        status, groups, proven = a.minimal_conflict(tm, a.time.time() + 30)
        self.assertTrue(proven)
        self.assertEqual(tm.solve(groups, 10)[0], a.cp_model.INFEASIBLE)
        for g in groups:
            self.assertNotEqual(tm.solve([x for x in groups if x != g], 10)[0], a.cp_model.INFEASIBLE)


class Repair(unittest.TestCase):
    def test_substitute_beats_moving(self):
        cs = [course("A", "M", "F1"), course("B", "M", "F2")]
        req = dict(courses=cs, rooms=[room("R")], currentSlots=[slot(cs[0], "R", 0, 1), slot(cs[1], "R", 1, 1)],
                   disruptions=[dict(type="faculty", id="F1", days=[0])])
        moved = a.repair(a.RepairRequest(**req))
        covered = a.repair(a.RepairRequest(**req, allowSubstitutes=True))
        self.assertEqual((moved["periodsMoved"], moved["disruptionCost"]), (1, 10))
        self.assertEqual((covered["periodsSubstituted"], covered["disruptionCost"]), (1, 8))
        self.assertTrue(covered["success"] and covered["provenMinimal"])

    def test_unrepairable_period_is_reported_lost(self):
        cs = [course("A", "M", "F1")]
        r = a.repair(a.RepairRequest(courses=cs, rooms=[room("R")], availability=[avail("F1", 0, 1, 8)],
                                     currentSlots=[slot(cs[0], "R", 0, 1)], disruptions=[dict(type="faculty", id="F1", days=[0])]))
        self.assertEqual((r["periodsLost"], r["changes"][0]["kind"]), (1, "lost"))

    def test_minimum_matches_exhaustive_search(self):
        """Every assignment of 4 single periods to 6 cells x 2 rooms is enumerated independently"""
        rng = random.Random(3)
        checked = 0
        grid = [(d, q) for d in (0, 1) for q in (1, 2, 3)]
        av = [avail(f, d, 1, 3) for f in ("F1", "F2", "F3") for d in (0, 1)]
        for _ in range(12):
            cs = [course(rng.choice("AB"), f"S{i}", rng.choice(["F1", "F2", "F3"])) for i in range(4)]
            places = list(itertools.product(grid, ("R", "T")))

            def valid(pl, off):
                seen = set()
                for c, (cell, r) in zip(cs, pl):
                    if (c["facultyId"], cell[0]) == off:
                        return False
                    for who in (c["sectionId"], c["facultyId"], r):
                        if (who, cell) in seen:
                            return False
                        seen.add((who, cell))
                return True

            start = next((pl for pl in (tuple(rng.choice(places) for _ in cs) for _ in range(5000)) if valid(pl, None)), None)
            if start is None:
                continue
            off = (cs[0]["facultyId"], start[0][0][0])
            cost = lambda pl: sum(10 if n[0] != o[0] else 3 * (n[1] != o[1]) for n, o in zip(pl, start))
            best = min((cost(pl) for pl in itertools.product(places, repeat=4) if valid(pl, off)), default=None)
            r = a.repair(a.RepairRequest(courses=cs, rooms=[room("R"), room("T")], availability=av,
                                         currentSlots=[slot(c, rm, *cell) for c, (cell, rm) in zip(cs, start)],
                                         disruptions=[dict(type="faculty", id=off[0], days=[off[1]])]))
            self.assertTrue(r["provenMinimal"] and r["success"])
            if best is None:
                self.assertGreater(r["periodsLost"], 0)
            else:
                self.assertEqual((r["periodsLost"], r["disruptionCost"]), (0, best))
                checked += 1
        self.assertGreater(checked, 5)


class RoomContinuity(unittest.TestCase):
    """Two lab rooms free at different hours: enough rooms by count, none for a whole block"""

    def setUp(self):
        self.lab = course("A", "L", "F1", 3, "lab")
        free = {"X": {(0, 1), (0, 2)}, "Y": {(0, 3)}, "Z": {(1, 1), (1, 2), (1, 3)}}
        self.p = dict(courses=[self.lab], rooms=[room(r, "lab") for r in free],
                      busyRooms={r: [[d, q] for d in range(6) for q in range(1, 9) if (d, q) not in ok] for r, ok in free.items()})

    def test_lost_block_is_proven_when_counts_mislead(self):
        r = a.repair(a.RepairRequest(**self.p, currentSlots=[slot(self.lab, "Z", 1, 1, 3)], disruptions=[dict(type="room", id="Z", days=[1])]))
        self.assertTrue(r["success"] and r["provenMinimal"])
        self.assertEqual((r["periodsLost"], r["method"]), (3, "tight bound"))

    def test_diagnosis_sees_it_too(self):
        self.p["busyRooms"]["Z"] = [[d, q] for d in range(6) for q in range(1, 9)]
        self.assertEqual(a.diagnose(a.DiagnoseRequest(**self.p))["verdict"], "infeasible")


class Resilience(unittest.TestCase):
    def test_single_point_of_failure(self):
        cs = [course("A", "M", "F1"), course("A", "N", "F2")]
        r = a.resilience(a.ResilienceRequest(courses=cs, rooms=[room("R")], availability=[avail("F1", 0, 1, 8)],
                                             currentSlots=[slot(cs[0], "R", 0, 1), slot(cs[1], "R", 0, 2)]))
        by = {s["id"]: s["outcome"] for s in r["scenarios"]}
        self.assertEqual(by, {"F1": "fails", "F2": "absorbed"})
        self.assertEqual(r["resilienceScore"], 0.5)


class OwnWeek(unittest.TestCase):
    """A college with 5 days of 6 periods, lunch after P3 and its own limits"""
    WEEK = dict(days=[6, 6, 6, 6, 6, 0, 0], lateYears=[], lateDays=[6, 6, 6, 6, 6, 0, 0], periods=6, breaks=[3], subjectPerDay=1, teacherPerDay=3, teacherInRow=2, seats=1)

    def test_grid_and_limits_hold(self):
        cs = [course(s, "M", "F1", 5) for s in "ABC"] + [{**course("A", "L", "F2", 4, "lab"), "blockLength": 2}]
        r = a.complete(a.CompleteRequest(courses=cs, rooms=[room("R"), room("L", "lab")], week=self.WEEK, timeLimit=20))
        self.assertTrue(r["success"], r)
        self.assertEqual(r["periodsLost"], 0)
        labs = [s for s in r["slots"] if s.subjectId == "L"]
        self.assertEqual((len(labs), len({s.day for s in labs})), (2, 2))
        for d in range(5):
            at = sorted(s.startPeriod for s in r["slots"] if s.facultyId == "F1" and s.day == d)
            self.assertEqual(len(at), 3)
            self.assertNotIn(at, ([1, 2, 3], [4, 5, 6]))

    def test_diagnosis_names_the_teacher_limit(self):
        cs = [course(s, "M", "F1", 5) for s in "ABCD"]
        r = a.diagnose(a.DiagnoseRequest(courses=cs, rooms=[room("R"), room("S")], week=self.WEEK))
        self.assertEqual(r["verdict"], "infeasible")
        self.assertIn("Teacher limits", [c["rule"] for c in r["conflict"]])

    def test_linked_class_time_is_respected(self):
        busy = {"A": [[d, q] for d in range(5) for q in range(1, 7) if (d, q) != (4, 6)]}
        r = a.complete(a.CompleteRequest(courses=[course("A", "M", "F1", 1)], rooms=[room("R")], week=self.WEEK, busySections=busy))
        self.assertEqual([(s.day, s.startPeriod) for s in r["slots"]], [(4, 6)])

    def test_a_closed_day_is_never_used(self):
        r = a.repair(a.RepairRequest(courses=[course("A", "M", "F1", 1)], rooms=[room("R")], week=self.WEEK,
                                     currentSlots=[slot(course("A", "M", "F1"), "R", 0, 1)], disruptions=[dict(type="faculty", id="F1", days=[0, 1, 2, 3, 4])]))
        self.assertEqual(r["periodsLost"], 1)


class Complete(unittest.TestCase):
    def run_(self, **kw):
        return a.complete(a.CompleteRequest(**kw))

    def test_places_missing_without_moving_locked(self):
        # F1 is only free P1-P2 on Monday. A is locked at P1, so B must take P2 and C must give it up
        cs = [course("A", "M", "F1"), course("B", "M", "F1"), course("B", "N", "F2")]
        r = self.run_(courses=cs, rooms=[room("R"), room("S")], availability=[avail("F1", 0, 1, 2)],
                      lockedSlots=[slot(cs[0], "R", 0, 1)], currentSlots=[slot(cs[2], "S", 0, 2)])
        self.assertTrue(r["success"] and r["provenMinimal"], r)
        at = {(s.sectionId, s.subjectId): (s.day, s.startPeriod) for s in r["slots"]}
        self.assertEqual(at["B", "M"], (0, 2))
        self.assertNotIn(("A", "M"), at)
        self.assertEqual((r["periodsPlaced"], r["periodsMoved"], r["periodsLost"]), (1, 1, 0))

    def test_locked_periods_count_towards_daily_limit(self):
        c = course("A", "M", "F1", 3)
        r = self.run_(courses=[c], rooms=[room("R")], availability=[avail("F1", 0, 1, 8)],
                      lockedSlots=[slot(c, "R", 0, 1), slot(c, "R", 0, 2)])
        self.assertEqual((r["success"], r["periodsLost"]), (True, 1))

    def test_locked_section_time_is_respected(self):
        cs = [course("A", "M", "F1"), course("A", "N", "F2")]
        r = self.run_(courses=cs, rooms=[room("R"), room("S")], availability=[avail("F2", 0, 1, 1)], lockedSlots=[slot(cs[0], "R", 0, 1)])
        self.assertEqual(r["periodsLost"], 1)

    def test_everything_locked(self):
        c = course("A", "L", "F1", 3, "lab")
        r = self.run_(courses=[c], rooms=[room("R", "lab")], lockedSlots=[slot(c, "R", 0, 1, 3)])
        self.assertEqual((r["success"], r["slots"]), (True, []))


if __name__ == "__main__":
    unittest.main()

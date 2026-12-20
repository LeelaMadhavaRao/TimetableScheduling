# Minimal-change repair: incremental rescheduler vs exact CP-SAT - SRKR sample college (20 sections, 5 theory + 3 labs each)

120 disruptions, at most 20 per department and type, drawn with a fixed seed. Teacher cover is switched off in both methods. Scores are computed from the returned slots by `constraints.ts`.

| Disruption | Cases | Metric | Incremental | Exact |
|---|---:|---|---:|---:|
| teacher, 1 day | 60 | Fully repaired | 55/60 | 60/60 |
| teacher, 1 day | 60 | Periods lost (mean) | 0.25 | 0.00 |
| teacher, 1 day | 60 | Rule violations (mean) | 0.00 | 0.00 |
| teacher, 1 day | 60 | Periods moved (mean) | 2.52 | 2.90 |
| teacher, 1 day | 60 | Room-only changes (mean) | 0.00 | 0.00 |
| teacher, 1 day | 60 | Weighted quality Q | 0.8556 | 0.8556 |
| teacher, 1 day | 60 | Proven minimal | - | 60/60 |
| teacher, 1 day | 60 | Time ms (median) | 5 | 1452 |
| room, 1 day | 60 | Fully repaired | 57/60 | 60/60 |
| room, 1 day | 60 | Periods lost (mean) | 0.15 | 0.00 |
| room, 1 day | 60 | Rule violations (mean) | 0.00 | 0.00 |
| room, 1 day | 60 | Periods moved (mean) | 2.37 | 1.92 |
| room, 1 day | 60 | Room-only changes (mean) | 1.57 | 2.25 |
| room, 1 day | 60 | Weighted quality Q | 0.8565 | 0.8568 |
| room, 1 day | 60 | Proven minimal | - | 60/60 |
| room, 1 day | 60 | Time ms (median) | 6 | 1597 |

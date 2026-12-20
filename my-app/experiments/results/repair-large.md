# Minimal-change repair: incremental rescheduler vs exact CP-SAT - Large university (410 faculty, 4 years x 25 sections)

120 disruptions, at most 3 per department and type, drawn with a fixed seed. Teacher cover is switched off in both methods. Scores are computed from the returned slots by `constraints.ts`.

| Disruption | Cases | Metric | Incremental | Exact |
|---|---:|---|---:|---:|
| teacher, 1 day | 60 | Fully repaired | 45/60 | 60/60 |
| teacher, 1 day | 60 | Periods lost (mean) | 0.53 | 0.00 |
| teacher, 1 day | 60 | Rule violations (mean) | 0.05 | 0.00 |
| teacher, 1 day | 60 | Periods moved (mean) | 1.70 | 2.62 |
| teacher, 1 day | 60 | Room-only changes (mean) | 0.00 | 0.00 |
| teacher, 1 day | 60 | Weighted quality Q | 0.7494 | 0.7500 |
| teacher, 1 day | 60 | Proven minimal | - | 60/60 |
| teacher, 1 day | 60 | Time ms (median) | 8 | 1220 |
| room, 1 day | 60 | Fully repaired | 41/60 | 59/60 |
| room, 1 day | 60 | Periods lost (mean) | 0.72 | 0.03 |
| room, 1 day | 60 | Rule violations (mean) | 0.05 | 0.00 |
| room, 1 day | 60 | Periods moved (mean) | 2.20 | 3.17 |
| room, 1 day | 60 | Room-only changes (mean) | 0.53 | 0.92 |
| room, 1 day | 60 | Weighted quality Q | 0.7486 | 0.7477 |
| room, 1 day | 60 | Proven minimal | - | 59/60 |
| room, 1 day | 60 | Time ms (median) | 7 | 1291 |

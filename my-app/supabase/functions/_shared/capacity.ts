// College-wide room reservation.
//
// Departments generate one after another. Without a reservation the first ones (whose
// optimizers prefer mornings) take most of the morning room capacity, and at high
// utilization the last departments are left with periods their sections cannot use.
// Each run may therefore occupy, at every period, only the rooms that remain after
// reserving a fair share for sections of the college that are not scheduled yet: their
// remaining demand spread evenly over the week.
//
// (A reserve proportional to the rooms still free at each period was also tried; it let
// early departments keep taking the scarce periods and left the last department ~30
// periods short on the 100-section benchmark, so the flat reserve is used.)

import { ClassroomOption, Occupancy, RoomCaps, slotKey } from "./scheduling-types.ts"
import { dayCount, DEFAULT_WEEK, morningEnd, periodCount, Week } from "./week.ts"

/** Demand of sections that still need a timetable (not in this run, not published) */
export interface RemainingDemand {
  theoryPeriods: number
  labBlocks: number
}

export function computeRoomCaps(rooms: ClassroomOption[], occupancy: Occupancy, remaining: RemainingDemand, week: Week = DEFAULT_WEEK): RoomCaps {
  // Only time that every year can use counts: 44 theory periods and 11 lab blocks by default
  const theoryReserve = remaining.theoryPeriods / Math.max(1, week.days.reduce((a, b) => a + b, 0))
  const half = morningEnd(week)
  const labReserve = remaining.labBlocks / Math.max(1, week.days.reduce((n, last) => n + (last > 0 ? 1 : 0) + (last > half ? 1 : 0), 0))
  const caps: RoomCaps = { theory: new Map(), lab: new Map() }

  for (let day = 0; day < dayCount(week); day++) {
    for (let p = 1; p <= periodCount(week); p++) {
      const key = slotKey(day, p)
      // Time only some years can use (Saturday afternoon by default) is not worth reserving
      const exception = p > week.days[day]
      for (const type of ["theory", "lab"] as const) {
        const free = rooms.filter((r) => r.roomType === type && !occupancy.roomBusy.get(r.id)?.has(key)).length
        const reserve = exception ? 0 : Math.floor(type === "theory" ? theoryReserve : labReserve)
        caps[type].set(key, Math.max(0, free - reserve))
      }
    }
  }
  return caps
}

/** Rooms of `type` this run may still occupy at `key` (Infinity when no reservation applies) */
export function roomCap(occupancy: Occupancy, type: "theory" | "lab", key: string): number {
  return occupancy.roomCaps?.[type].get(key) ?? Infinity
}

# Timetable Scheduling System

## Overview
This project is an automated, intelligent Timetable Scheduling System tailored for educational institutions. Creating a conflict-free and optimal timetable manually is a complex, time-consuming task often prone to errors such as double-booking faculty, misallocating classrooms, or poor distribution of workloads. This system solves these issues using a two-phased algorithm: an initial Base Timetable generation followed by an optimization process using a Genetic Algorithm (GA).

## Why is this project needed?
In universities and colleges, scheduling must account for numerous constraints:
- **Faculty Availability**: Teachers have specific availability windows and workload limits.
- **Resource Constraints**: Classrooms and labs have limited capacities and specific types (theory vs. lab).
- **No Overlaps**: A faculty member or a student section cannot be in two places at once.
- **Quality of Schedule**: Avoiding excessive gaps for students, balancing faculty workload throughout the week, and preferring morning slots for intensive subjects.

Manual scheduling takes days or weeks and is highly inflexible if changes are needed. This project automates the process, generating optimized timetables in minutes, saving administrative time, and improving the quality of life for both students and faculty.

## How it works
The system uses a sophisticated two-step scheduling engine:
1. **Base Timetable Generation**: First, a foundational conflict-free timetable is generated. This ensures hard constraints are met—such as no double-booking of rooms, faculties, or student sections, and allocating correct lab/theory periods.
2. **Genetic Algorithm (GA) Optimization**: The base timetable is passed into a GA optimizer running on Supabase Edge Functions. It creates a population of schedules, mutates and crosses them over multiple generations, and evaluates them based on a "Fitness Score". The fitness weights consider:
   - Faculty gaps (minimizing idle time)
   - Student gaps (preventing long waits between classes)
   - Workload balance across the week
   - Morning preference for classes
   - Lab compactness (keeping lab sessions together)

## Tech Stack
The application is built using modern web technologies:
- **Frontend**: Next.js 16 (React 19)
- **Styling**: Tailwind CSS v4
- **UI Components**: shadcn/ui (Radix UI), Lucide React for icons
- **Form Handling & Validation**: React Hook Form with Zod
- **Backend & Database**: Supabase (PostgreSQL)
- **Serverless Compute**: Supabase Edge Functions (Deno / TypeScript) for running the heavy Genetic Algorithm optimization.
- **Authentication**: own sign-in with four roles (system, college and department administrators, teachers). Database rules limit every session to its own college.

## How it helps
- **Saves Time**: Reduces timetable generation from days to minutes.
- **Optimized Experience**: Minimizes unnecessary gaps for both faculty and students.
- **Conflict-Free**: Automatically ensures no overlapping schedules for resources.
- **Scalable**: Can easily handle multiple departments, sections, and subjects across different academic years.

## Setting up the database
Run these in the Supabase SQL editor, in this order. Each can be run again safely.

1. `my-app/scripts/000_complete_setup.sql`. First search it for `CHOOSE-A-PASSWORD` and type the system administrator's password.
2. `my-app/scripts/021_college_department_hierarchy.sql`
3. `my-app/scripts/025_editor_cover_sharing.sql`
4. `my-app/scripts/026_lock_down_access.sql`. Never skip it: it decides who can read and change what.
5. `my-app/scripts/027_timings_groups_calendar_exams.sql`. Run it before you deploy the app and the edge functions.
6. Optional sample data: `022_sample_college_hierarchy.sql` (one college) or `024_large_university.sql` (100 classes). The sample accounts have public passwords, so use them on a test database only.

The app needs `SUPABASE_SERVICE_ROLE_KEY` on the server. The assistant answers written questions only when `GROQ_API_KEY` is set as well. Never put these keys in a file that is committed.

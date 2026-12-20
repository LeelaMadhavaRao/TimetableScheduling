// Calls to the CP-SAT service (ilp-solver/), used only by API routes

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function callSolver(path: string, body: unknown, timeoutMs = 115_000): Promise<any> {
  const url = process.env.ILP_SOLVER_URL
  if (!url) throw new Error("ILP_SOLVER_URL is not configured")
  const response = await fetch(`${url.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (response.status === 404) throw new Error("The solver service does not have this feature yet. Redeploy ilp-solver.")
  if (!response.ok) throw new Error(`Solver service returned ${response.status}`)
  return response.json()
}

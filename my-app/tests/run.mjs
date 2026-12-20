// Compiles the tests with the code they cover and runs them with Node's test runner
import { execSync } from "node:child_process"
import { readdirSync, rmSync, writeFileSync } from "node:fs"

rmSync(".tests-build", { recursive: true, force: true })
execSync("npx tsc -p tests/tsconfig.json", { stdio: "inherit" })
writeFileSync(".tests-build/package.json", '{ "type": "module" }\n')
const files = readdirSync(".tests-build/tests").filter((f) => f.endsWith(".test.js")).map((f) => `.tests-build/tests/${f}`)
try {
  execSync(`node --test ${files.join(" ")}`, { stdio: "inherit" })
} catch {
  process.exitCode = 1
}

# Run LaunchLens Lint, Typecheck, Unit/Integration Tests (Windows PowerShell)
$ErrorActionPreference = "Stop"

npm run lint
npm run typecheck
npm test

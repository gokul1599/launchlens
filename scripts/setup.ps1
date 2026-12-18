# LaunchLens Setup (Windows PowerShell)
$ErrorActionPreference = "Stop"

Write-Host "Installing npm workspace dependencies..."
npm install

Write-Host "Installing Playwright Chromium browser..."
npx playwright install chromium

if (-not (Test-Path ".env.local")) {
  Copy-Item ".env.example" ".env.local"
  Write-Host "Created .env.local from .env.example. Update DATABASE_URL with your Neon connection string."
}

Write-Host "Building workspace packages..."
npm run build

Write-Host "Setup complete!"

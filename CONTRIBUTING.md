# Contributing to LaunchLens

Thank you for contributing to LaunchLens!

## Development Setup

```powershell
.\scripts\setup.ps1
```

## Before Opening a Pull Request

Run all verification checks:

```powershell
.\scripts\test.ps1
.\scripts\build.ps1
```

- Never commit `.env`, `.env.local`, or database credentials.
- All new audit rules must include deterministic recommendations and unit/fixture tests.

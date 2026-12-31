# Contributing to CurtainCall

Thanks for contributing to CurtainCall! We welcome bug reports, documentation fixes, feature PRs, and **AI/agent-driven contributions**.

## Quick Start

1. Fork the repository and create a branch from `main`.
2. Install dependencies and copy the example env file:

   ```bash
   npm install
   cp .dev.vars.example .dev.vars
   ```

   Add your own `TMDB_READ_TOKEN` to `.dev.vars` for live TMDB calls (tests do not require it).

3. Apply local D1 migrations and start the dev servers:

   ```bash
   npm run db:migrate:local
   npm run dev:worker   # terminal 1
   npm run dev:ui       # terminal 2
   ```

## Before Opening a Pull Request

Run the required checks locally:

```bash
npm run lint    # ESLint + D1 static guardrails
npm test        # Unit, integration, and D1 perf/query-plan tests
npm run build   # Typecheck (worker/ui/e2e) + Vite build + Wrangler dry-run
```

If you change UI behavior, also run `npm run test:ui`. If you touch `infra/`, run `npm run typecheck:infra`.

Please also follow the repository rules in [AGENTS.md](./AGENTS.md) — especially the Cloudflare D1 guardrails (no full table scans, respect the 100-parameter limit, no N+1 loops, safe migrations) and keeping affected docs in sync.

## AI / Agent-Driven Contributions

Agent-assisted and agent-authored contributions are welcome! If an AI agent helped write or generate your PR:

* **State it clearly** in the PR description (which tool/agent was used and what it changed).
* **Review the diff yourself** — you are responsible for verifying the changes, running the tests, and responding to review feedback.

## How Changes Land

* Every change goes through a pull request to `main`.
* All CI checks must pass and the repository owner (`@joshuahoover`) must approve before merging.
* External fork PRs that touch `infra/**`, `wrangler.toml`, or `.github/workflows/infra.yml` still run `Typecheck Pulumi Program`, and automatically skip live `pulumi preview` since secrets are not shared with forks.
* For small bug fixes or docs edits, just open a PR. For larger features or architectural changes, please open an issue first to discuss scope.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](./LICENSE).

# Agent instructions

- Use only pnpm and keep `pnpm-lock.yaml` as the sole JS lockfile. Translate npm/npx examples to `pnpm run`, `pnpm exec` or `pnpm dlx`.
- Preserve unrelated work. Ask before destructive, production or external actions beyond the request.
- For UI changes, follow [PRODUCT.md](PRODUCT.md) and [DESIGN.md](DESIGN.md). Check the result in a browser at mobile and desktop widths. Design skills are optional.
- Run relevant checks with `pnpm test`, `pnpm run lint` and `pnpm run typecheck`. Run `pnpm exec astro sync` first on a fresh install.
- Dev and build refresh Trailforks data and require credentials. See [README.md](README.md) for setup. Never commit generated trail data or secrets.

## Cloudflare

- The site is a Cloudflare Pages project named `friends-of-ute-valley`. Cloudflare builds it from GitHub `main` with `pnpm run build` into `dist`. Pages Functions live in `functions/`. Build settings and environment variables live in the Cloudflare dashboard, not in this repo.
- There is no Wrangler config. Do not add `cloudflare.config.ts`: it only supports Workers projects, not Pages.
- Use the `cf` CLI to inspect the project. Find commands with `cf cli search "<task>"`, and describe only the action and the resource type (no names, domains, or IDs). Useful commands: `cf pages deployments list --project-name friends-of-ute-valley` and `cf pages deployments history logs get`.
- Read-only `cf` commands are fine. Ask before anything that changes Cloudflare: deploy, retry, rollback, delete, `cf pages edit`, environment variables or secrets, deploy hooks, Turnstile, or DNS.
- Never print environment variable values. Filter `cf` output to the `friends-of-ute-valley` project, and show variable names and types only.

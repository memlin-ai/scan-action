# memlin-ai/scan-action

Build a structural code graph from your repo, in your own GitHub Actions runner.
Memlin receives the graph. Memlin never receives your source.

```yaml
# .github/workflows/memlin-scan.yml
name: Memlin scan
on:
  push:
  workflow_dispatch:

jobs:
  scan:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write     # mints the OIDC token Memlin uses to verify origin
    steps:
      - uses: actions/checkout@v4
      - uses: memlin-ai/scan-action@v1
```

Then in Memlin, set this repo's **Scan mode** to **In-runner**. Push (or click _Run workflow_) to fire the first scan.

## What this action does

1. Walks the working tree at `$GITHUB_WORKSPACE` and detects components by manifest (`.csproj`, `package.json`, `go.mod`, `pom.xml`, …).
2. Runs language analyzers in-process — ts-morph for TypeScript/JavaScript, web-tree-sitter for C#, regex sweeps for SQL / Service Bus / EF Core.
3. Strips every byte that could reconstruct source: function-body excerpts, brand/architecture proposal bodies, markdown doc content, README excerpts. The trust property is **structural**, not procedural.
4. Mints a short-lived [GitHub Actions OIDC](https://docs.github.com/en/actions/deployment/security-hardening-your-deployments/about-security-hardening-with-openid-connect) token (audience `memlin`).
5. POSTs the structural payload to `https://memlin.ai/api/scanner/graph` with the OIDC token. Memlin verifies the signature against GitHub's JWKS, matches the `repository` claim to the attached project, and persists the graph.

## What it does NOT do

- It does not fetch source — there's no Memlin → GitHub call.
- It does not run AI summaries — those need a transient excerpt sent to a summarizer, which would defeat the In-runner trust claim. Cloud mode is where AI summaries live.
- It does not require a Memlin secret in your repo. OIDC is the trust model.
- It does not write to your repo. It only reads.

## What Memlin keeps

Names + relationships, not code:

- File paths and the names of functions, classes, tables, routes, topics
- The relationship graph (`calls`, `imports`, `reads_table`, `writes_table`, `publishes`, `consumes`, `route_of`, `defines_table`)

See [memlin.ai/trust](https://memlin.ai/trust) for the full data-handling story.

## Inputs (optional)

| Input | Default | Notes |
|---|---|---|
| `endpoint` | `https://memlin.ai/api/scanner/graph` | Override for self-hosted / staging. |
| `audience` | `memlin` | OIDC audience. Must match what the webhook verifies. |
| `workspace` | `$GITHUB_WORKSPACE` | Directory to scan. Set if you scan a sub-path. |
| `fail-on-network-error` | `true` | Fail the workflow if the POST to Memlin fails. |

## Outputs

| Output | Notes |
|---|---|
| `scan_run_id` | The Memlin `scan_runs.id` created for this scan. |
| `nodes_persisted` | How many `code_nodes` Memlin accepted. |
| `edges_persisted` | How many `code_edges` Memlin accepted. |

## Requirements

- `permissions: id-token: write` on the workflow or job. Without it, the OIDC mint fails with a clear error.
- The repo must be set to **In-runner** scan mode in Memlin. The webhook rejects payloads from repos still in Cloud mode.

## License

MIT.

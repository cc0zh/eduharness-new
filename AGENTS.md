# Repository guidance

- Use Node `>=22.19.0`; keep the declared engine, local checks, and CI version aligned.
- Run `pnpm test` for unit/smoke tests; tests cover contracts and local runtime boundaries, not model behavior or experimental efficacy.
- `packages/core` is pure: never import IO, SQLite, HTTP, or Node-only modules. `apps/web` must never import server code.
- `docs/assets/` contains verbatim migrated specification assets. Do not rewrite or normalize their source text.
- 约束靠运行时原语，不靠提示词盔甲和后置正则。若发现自己在写"防模型输出"的补丁，先问能否改为工具边界或状态边界。

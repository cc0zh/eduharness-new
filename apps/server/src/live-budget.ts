import type { Api, Model, SimpleStreamOptions, Usage } from "@earendil-works/pi-ai";

type Attempt = {
  role: "teacher" | "student" | "judge";
  upperUsd: number;
  httpStatus?: number;
  usage?: Usage;
};

/** Reserve at dispatch, not after the usage chunk: aborts and retries may have no usage. */
export class LiveBudget {
  private readonly attempts: Attempt[] = [];
  stopped = false;

  constructor(
    private readonly model: Model<Api>,
    private readonly priorAccountedUsd = 0,
    private readonly onAccounted?: (accountedUsd: number) => void,
    readonly limitUsd = 3,
    private readonly onHttpError?: (status: number) => void,
  ) {
    if (
      !(limitUsd > 0) ||
      !Number.isFinite(priorAccountedUsd) ||
      priorAccountedUsd < 0 ||
      priorAccountedUsd > this.limitUsd
    ) {
      throw new Error(`Prior budget accounting must be between $0 and $${limitUsd}.`);
    }
  }

  request(
    role: Attempt["role"],
    maxTokens: number,
    options?: SimpleStreamOptions,
    model = this.model,
  ) {
    const { cost, contextWindow } = model;
    const upperUsd =
      (contextWindow * Math.max(cost.input, cost.cacheRead, cost.cacheWrite) +
        maxTokens * cost.output) /
      1_000_000;
    const attempts: Attempt[] = [];
    const dispatch = options?.fetch ?? globalThis.fetch;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      options?.signal?.throwIfAborted();
      init?.signal?.throwIfAborted();
      if (this.stopped || this.accountedUsd() + upperUsd > this.limitUsd) {
        this.stopped = true;
        throw new Error(`Live budget: next provider attempt could exceed $${this.limitUsd}.`);
      }
      const attempt = { role, upperUsd } as Attempt;
      this.attempts.push(attempt);
      attempts.push(attempt);
      this.onAccounted?.(this.accountedUsd());
      const response = await dispatch(input, init);
      attempt.httpStatus = response.status;
      if (!response.ok) this.onHttpError?.(response.status);
      return response;
    };
    return {
      fetch,
      settle: (usage: Usage) => {
        const last = attempts.at(-1);
        if (
          last &&
          [usage.input, usage.cacheRead, usage.cacheWrite, usage.output].some((n) => n > 0)
        ) {
          last.usage = usage;
          this.onAccounted?.(this.accountedUsd());
          if (this.accountedUsd() >= this.limitUsd) this.stopped = true;
        }
      },
    };
  }

  private accountedUsd() {
    return this.attempts.reduce(
      (sum, { usage, upperUsd }) => sum + (usage?.cost.total ?? upperUsd),
      this.priorAccountedUsd,
    );
  }

  report() {
    const usd = (value: number) => Number(value.toFixed(9));
    const known = this.attempts.filter(({ usage }) => usage !== undefined);
    const reportedUsageUsd = known.reduce((sum, { usage }) => sum + (usage?.cost.total ?? 0), 0);
    return {
      currency: "USD",
      model: this.model.id,
      budgetUsd: this.limitUsd,
      priorAccountedUsd: this.priorAccountedUsd,
      stoppedByBudget: this.stopped,
      actualUsd: this.attempts.every(({ usage }) => usage?.cost.totalFromProvider)
        ? usd(reportedUsageUsd)
        : null,
      reportedUsageUsd: usd(reportedUsageUsd),
      attempts: this.attempts.length,
      countWithUsage: known.length,
      countWithoutUsage: this.attempts.length - known.length,
      conservativeBudgetAccountedUsd: usd(this.accountedUsd()),
      byRole: Object.fromEntries(
        (["teacher", "student", "judge"] as const).map((role) => {
          const attempts = this.attempts.filter((attempt) => attempt.role === role);
          return [
            role,
            {
              httpStatuses: attempts.map(({ httpStatus }) => httpStatus ?? null),
              reportedUsageUsd: usd(
                attempts.reduce((sum, { usage }) => sum + (usage?.cost.total ?? 0), 0),
              ),
            },
          ];
        }),
      ),
      note: "Usage priced by the pi-ai catalog unless the provider reports billed USD. Missing usage retains the full per-attempt budget reservation; the reservation is not a charge.",
    };
  }
}

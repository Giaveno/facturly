type Settings = Record<string, string | undefined>;

// Preparation can be enabled while issuance stays paused. Never combine both pilots.
export function batchReviewEnabled(env: Settings) {
  return env.ARCA_ENV === "production" && env.ARCA_PRODUCTION_BATCH_REVIEW === "true" &&
    !env.ARCA_PRODUCTION_PILOT_INVOICE_ID && env.FACTURLY_CONSULTATION_ONLY !== "true";
}

export function selectedBatchBinding(env: Settings) {
  const binding = env.ARCA_PRODUCTION_BATCH_BINDING;
  return batchReviewEnabled(env) && binding && /^[0-9a-f]{64}$/.test(binding) ? binding : null;
}

export function splitPilotScope(scope: string): { scope: string; pilotBinding?: string } {
  const match = /^(batch:[0-9a-f-]{36}):([0-9a-f]{64})$/.exec(scope);
  return match ? { scope: match[1]!, pilotBinding: match[2]! } : { scope, pilotBinding: undefined };
}

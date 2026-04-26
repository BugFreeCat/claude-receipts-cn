// Configuration file types

export interface SummaryConfig {
  enabled: boolean;
  // Model passed to `claude -p --model <model>`. Haiku 4.5 is cheap and
  // plenty good for a two-paragraph recap.
  model: string;
}

// Master switch for auto-generated receipts on SessionEnd.
// When `enabled: false`, the hook still fires but the command exits
// silently — useful when the user wants to keep the hook installed but
// only generate receipts for sessions they care about (manually via
// `claude-receipts generate`).
export interface AutoConfig {
  enabled: boolean;
}

export interface ReceiptConfig {
  version: string;
  location?: string;
  timezone?: string;
  printer?: string;
  summary?: SummaryConfig;
  auto?: AutoConfig;
}

export const DEFAULT_CONFIG: ReceiptConfig = {
  version: "1.0.0",
  summary: {
    enabled: true,
    model: "claude-sonnet-4-6",
  },
  auto: {
    enabled: true,
  },
};

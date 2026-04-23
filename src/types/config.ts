// Configuration file types

export interface SummaryConfig {
  enabled: boolean;
  // Model passed to `claude -p --model <model>`. Haiku 4.5 is cheap and
  // plenty good for a two-paragraph recap.
  model: string;
}

export interface ReceiptConfig {
  version: string;
  location?: string;
  timezone?: string;
  printer?: string;
  summary?: SummaryConfig;
}

export const DEFAULT_CONFIG: ReceiptConfig = {
  version: "1.0.0",
  summary: {
    enabled: true,
    model: "claude-sonnet-4-6",
  },
};

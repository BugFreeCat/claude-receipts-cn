import { execa } from "execa";
import type { SummaryInputMessage } from "../types/transcript.js";

export interface SessionSummary {
  request: string;
  outcome: string;
}

const SUMMARY_TIMEOUT_MS = 45_000;

// Short aliases accepted by the CLI flag and by `config --set summary.model=...`.
// Full model IDs are passed through unchanged. Keep this map in sync with the
// latest stable family members; older aliases can stay for back-compat.
const MODEL_ALIASES: Record<string, string> = {
  haiku: "claude-haiku-4-5",
  sonnet: "claude-sonnet-4-6",
  opus: "claude-opus-4-7",
};

export function resolveSummaryModel(name: string): string {
  return MODEL_ALIASES[name.trim().toLowerCase()] || name;
}

export class SummaryGenerator {
  /**
   * Ask `claude -p` to produce a two-paragraph recap (user request +
   * final outcome) of the session. Returns null on any failure — the
   * caller should treat the summary as purely additive and render the
   * receipt normally when it is absent.
   */
  async generate(
    messages: SummaryInputMessage[],
    model: string,
  ): Promise<SessionSummary | null> {
    if (messages.length === 0) return null;

    const prompt = this.buildPrompt(messages);
    const resolvedModel = resolveSummaryModel(model);

    try {
      const { stdout } = await execa(
        "claude",
        ["-p", prompt, "--model", resolvedModel],
        {
          timeout: SUMMARY_TIMEOUT_MS,
          // Mark this child (and anything it spawns transitively) as
          // an internal claude-receipts call. The SessionEnd hook on
          // `claude -p`'s exit would otherwise re-enter `generate`,
          // generate ANOTHER receipt for this throwaway summary
          // session, and pop a second browser tab. The
          // `generate` command checks this env var at startup and
          // silently exits when set.
          env: {
            ...process.env,
            CLAUDE_RECEIPTS_INTERNAL: "1",
          },
        },
      );
      return this.parseResponse(stdout);
    } catch {
      return null;
    }
  }

  private buildPrompt(messages: SummaryInputMessage[]): string {
    const userMsgs = messages.filter((m) => m.role === "user");
    const asstMsgs = messages.filter((m) => m.role === "assistant");

    const userBlock =
      userMsgs.map((m) => `[${m.timestamp}] ${m.text}`).join("\n\n") ||
      "(无)";
    const asstBlock =
      asstMsgs.map((m) => `[${m.timestamp}] ${m.text}`).join("\n\n") ||
      "(无)";

    return `你正在为一次刚结束的 Claude Code 编码会话生成两段话的小票摘要。
严格按下面的格式输出，不要 Markdown、不要标题、不要解释、不要前后缀。
硬性长度约束：每段**严格不超过 100 个字符（含中英文标点），60 字以上**。
如果想写超过请自行精简到 100 字以内再输出。

REQUEST: <一段话，用中文客观陈述用户的核心诉求。多诉求按主次合并叙述，不要逐条列举。>
OUTCOME: <一段话，用中文客观陈述实际完成了什么、产出了什么，或是否有未完成/受阻的部分。不要夸张、不要道歉语气。>

=== 用户消息（按时间）===
${userBlock}

=== 助手最终输出（最后 ${asstMsgs.length} 条）===
${asstBlock}
`;
  }

  private parseResponse(raw: string): SessionSummary | null {
    const text = raw.trim();
    const match = text.match(/REQUEST:\s*([\s\S]+?)\n+OUTCOME:\s*([\s\S]+)$/);
    if (!match) return null;
    const request = match[1].trim();
    const outcome = match[2].trim();
    if (!request || !outcome) return null;
    return { request, outcome };
  }
}

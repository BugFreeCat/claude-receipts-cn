import { readFile } from "fs/promises";
import { existsSync } from "fs";
import type {
  TranscriptMessage,
  ParsedTranscript,
  SummaryInputMessage,
} from "../types/transcript.js";

// Cap per-message length when feeding the summary LLM — a single message
// over this length is almost certainly a pasted log or diff, and sending
// the whole thing just burns tokens without helping the summary.
const MAX_SUMMARY_MESSAGE_CHARS = 4000;
// Keep only the last N assistant messages for the "outcome" side — the
// full history is usually redundant, and later messages are closer to
// the final state.
const MAX_ASSISTANT_MESSAGES_FOR_SUMMARY = 3;

export class TranscriptParser {
  /**
   * Parse a transcript JSONL file
   */
  async parseTranscript(transcriptPath: string): Promise<ParsedTranscript> {
    // Expand ~ to home directory
    const expandedPath = transcriptPath.replace(/^~/, process.env.HOME || "");

    if (!existsSync(expandedPath)) {
      throw new Error(`Transcript file not found: ${transcriptPath}`);
    }

    const content = await readFile(expandedPath, "utf-8");
    const lines = content.trim().split("\n");

    const messages: TranscriptMessage[] = lines
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));

    // Extract session metadata
    const userMessages = messages.filter((m) => m.type === "user");
    const assistantMessages = messages.filter((m) => m.type === "assistant");

    const firstUserMessage = userMessages[0];
    const firstPrompt = this.extractPromptText(firstUserMessage);
    // Slug is only attached to the first user message that Claude Code
    // auto-named — which is not always userMessages[0] (earlier messages
    // may be tool/env injections with no slug). Scan for the first one.
    const sessionSlug =
      userMessages.find((m) => m.slug)?.slug || "unknown-session";

    // Calculate duration
    const timestamps = messages
      .filter((m) => m.timestamp)
      .map((m) => new Date(m.timestamp));

    const startTime = timestamps[0] || new Date();
    const endTime = timestamps[timestamps.length - 1] || new Date();

    const summaryInput = this.collectSummaryInput(
      userMessages,
      assistantMessages,
    );

    return {
      sessionSlug,
      firstPrompt,
      startTime,
      endTime,
      userMessageCount: userMessages.length,
      assistantMessageCount: assistantMessages.length,
      totalMessages: messages.length,
      summaryInput,
    };
  }

  /**
   * Build the condensed message list we feed to the summary LLM.
   *
   * User side: all slug-bearing user messages (real prompts — excludes
   * tool results and env injections that also come through as type="user").
   *
   * Assistant side: the last N assistant messages that have actual text
   * content (skipping tool-use-only messages), in original order.
   */
  private collectSummaryInput(
    userMessages: TranscriptMessage[],
    assistantMessages: TranscriptMessage[],
  ): SummaryInputMessage[] {
    const result: SummaryInputMessage[] = [];

    for (const m of userMessages) {
      if (!m.slug) continue;
      const text = this.extractMessageText(m);
      if (!text) continue;
      result.push({
        role: "user",
        timestamp: m.timestamp,
        text: this.clip(text, MAX_SUMMARY_MESSAGE_CHARS),
      });
    }

    const tail: SummaryInputMessage[] = [];
    for (
      let i = assistantMessages.length - 1;
      i >= 0 && tail.length < MAX_ASSISTANT_MESSAGES_FOR_SUMMARY;
      i--
    ) {
      const m = assistantMessages[i];
      const text = this.extractMessageText(m);
      if (!text) continue;
      tail.unshift({
        role: "assistant",
        timestamp: m.timestamp,
        text: this.clip(text, MAX_SUMMARY_MESSAGE_CHARS),
      });
    }
    result.push(...tail);

    return result;
  }

  /**
   * Extract plain text content from a message — handles both string
   * content and the multi-part array form (filtering to type="text" parts).
   * Returns empty string if the message carries only tool calls/results.
   */
  private extractMessageText(message: TranscriptMessage): string {
    const content = message.message?.content;
    if (!content) return "";
    if (typeof content === "string") return content.trim();
    if (Array.isArray(content)) {
      return content
        .filter((p) => p.type === "text" && typeof p.text === "string")
        .map((p) => p.text as string)
        .join("\n")
        .trim();
    }
    return "";
  }

  private clip(text: string, max: number): string {
    return text.length <= max ? text : text.slice(0, max) + " …";
  }

  /**
   * Extract text from a user message
   */
  private extractPromptText(message: TranscriptMessage | undefined): string {
    if (!message?.message?.content) {
      return "No prompt available";
    }

    const content = message.message.content;

    // Handle string content
    if (typeof content === "string") {
      return this.truncateText(content, 100);
    }

    // Handle array content (multipart messages)
    if (Array.isArray(content)) {
      const textParts = content
        .filter((part) => part.type === "text" && part.text)
        .map((part) => part.text)
        .join(" ");

      return this.truncateText(textParts, 100);
    }

    return "No prompt available";
  }

  /**
   * Truncate text to a maximum length
   */
  private truncateText(text: string, maxLength: number): string {
    if (text.length <= maxLength) {
      return text;
    }

    return text.substring(0, maxLength).trim() + "...";
  }
}

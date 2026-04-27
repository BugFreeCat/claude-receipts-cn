import { stdin } from "process";
import chalk from "chalk";
import boxen from "boxen";
import ora from "ora";
import { exec, spawn } from "child_process";
import { openSync } from "fs";
import { promisify } from "util";
import { DataFetcher } from "../core/data-fetcher.js";
import { TranscriptParser } from "../core/transcript-parser.js";
import { ReceiptGenerator } from "../core/receipt-generator.js";
import { HtmlRenderer } from "../core/html-renderer.js";
import { ThermalPrinterRenderer } from "../core/thermal-printer.js";
import { ConfigManager } from "../core/config-manager.js";
import { SummaryGenerator } from "../core/summary-generator.js";
import { LocationDetector } from "../utils/location.js";
import type { SessionEndHookData } from "../types/session-hook.js";
import type { ReceiptData } from "../core/receipt-generator.js";
import type { SessionSummary } from "../core/summary-generator.js";

const execAsync = promisify(exec);

export type OutputFormat = "html" | "console" | "printer";

export interface GenerateOptions {
  session?: string;
  output?: string[];
  location?: string;
  printer?: string;
  summaryModel?: string;
  // commander sets `summary: false` when the user passes `--no-summary`
  summary?: boolean;
}

export class GenerateCommand {
  private dataFetcher = new DataFetcher();
  private transcriptParser = new TranscriptParser();
  private receiptGenerator = new ReceiptGenerator();
  private htmlRenderer = new HtmlRenderer();
  private thermalPrinter = new ThermalPrinterRenderer();
  private configManager = new ConfigManager();
  private summaryGenerator = new SummaryGenerator();
  private locationDetector = new LocationDetector();

  async execute(options: GenerateOptions): Promise<void> {
    // Recursion guard. When we generate a summary for a receipt, we
    // shell out to `claude -p`. That spawned `claude` is itself a
    // Claude Code session, and its SessionEnd will fire the user's
    // hook on exit — which calls `generate` again, opens another
    // browser tab for an "unknown-session" receipt of our own
    // summary call, and so on. SummaryGenerator sets this env var
    // when invoking `claude -p`; the value propagates to the spawned
    // `claude`'s env and from there to anything Claude Code spawns
    // (including this command, when invoked from the hook).
    if (process.env.CLAUDE_RECEIPTS_INTERNAL === "1") {
      return;
    }

    // When invoked as a SessionEnd hook, Claude Code waits for our
    // process to exit before letting the user's terminal proceed and
    // enforces a relatively short timeout. Our summary call to
    // `claude -p` can take 15-45 seconds, well past that. So the
    // first thing we do in hook context is consume stdin, re-spawn
    // ourselves detached, and exit — the detached child then takes
    // its time to render the receipt and open the browser without
    // being killed when the parent goes away.
    if (await this.detachAndExitIfHook()) {
      return;
    }

    const spinner = ora("Generating receipt...").start();

    try {
      // Check if stdin has data (called from hook)
      const stdinData = await this.readStdinIfAvailable();
      let transcriptPath: string | undefined;
      let actualSessionId: string | undefined;

      if (stdinData) {
        // Called from SessionEnd hook - use the transcript path directly!
        transcriptPath = stdinData.transcript_path;
        actualSessionId = stdinData.session_id;
      }

      // Load config
      const config = await this.configManager.loadConfig();

      // Fetch session data from ccusage
      spinner.text = "Fetching session data...";

      let sessionData;
      try {
        if (actualSessionId) {
          // From hook or when we have the full UUID — fetch directly by ID
          // for accurate totals (avoids sub-session slice issue with --breakdown)
          sessionData =
            await this.dataFetcher.fetchSessionById(actualSessionId);
        } else if (!options.session) {
          // Manual `claude-rcpt` with no --session. Resolution order:
          //   1. Most-recent transcript in the project directory that
          //      matches the *current cwd* — what the user almost
          //      always means when they invoke us in a project. With
          //      multiple concurrent Claude Code sessions across
          //      projects, plain "global most-recent mtime" can pick
          //      a totally unrelated session that just happened to
          //      receive a message moments before this command.
          //   2. Global most-recent across all projects (sshed into a
          //      box, project dir doesn't exist yet, etc.).
          //   3. ccusage breakdown discovery (final fallback, drops
          //      "Unknown Project" sessions but at least reports
          //      something useful).
          const recent =
            this.dataFetcher.findMostRecentTranscriptForCwd(process.cwd()) ||
            this.dataFetcher.findMostRecentTranscript();
          if (recent) {
            actualSessionId = recent.uuid;
            transcriptPath = recent.transcriptPath;
            sessionData = await this.dataFetcher.fetchSessionById(recent.uuid);
          } else {
            sessionData = await this.dataFetcher.fetchSessionData(undefined);
          }
        } else {
          // Manual mode with explicit --session: discover by prefix/name,
          // then fetch accurate data.
          sessionData =
            await this.dataFetcher.fetchSessionData(options.session);
        }
      } catch (err) {
        if (stdinData) {
          // Session not found in ccusage — likely too short or not yet processed.
          // Exit silently rather than generating a receipt for the wrong session.
          spinner.stop();
          return;
        }
        throw err;
      }

      // Guard against rendering an "empty" receipt (totalCost=0, no
      // models). This happens when the selected session is too new or
      // too short for ccusage to have processed it. Silent skip in
      // hook mode, clear error in manual mode.
      const hasData =
        sessionData.totalCost > 0 ||
        (sessionData.modelBreakdowns?.length ?? 0) > 0;
      if (!hasData) {
        spinner.stop();
        if (stdinData) return;
        throw new Error(
          `Session ${actualSessionId ?? sessionData.sessionId} has no usage data yet (ccusage may not have indexed it). Try again in a moment, or pass --session <uuid> to pick a different session.`,
        );
      }

      // Determine transcript path if not from hook
      if (!transcriptPath) {
        // Try to extract actual session ID from projectPath
        // Format: "project-name/actual-session-id"
        if (
          sessionData.projectPath &&
          sessionData.projectPath !== "Unknown Project"
        ) {
          const parts = sessionData.projectPath.split("/");
          actualSessionId = parts[parts.length - 1]; // Last part is the actual session ID

          const home = process.env.HOME || process.env.USERPROFILE || "";
          transcriptPath = `${home}/.claude/projects/${sessionData.projectPath}.jsonl`;
        } else {
          throw new Error(
            "Cannot determine transcript path. Session has no valid project path.",
          );
        }
      }

      // Parse transcript
      spinner.text = "Parsing transcript...";
      const transcriptData =
        await this.transcriptParser.parseTranscript(transcriptPath);

      // Get location
      const location =
        options.location || (await this.locationDetector.getLocation(config));

      // Ask Claude for a two-paragraph summary. Best-effort: any failure
      // (missing CLI, timeout, bad format) returns null and the receipt
      // just renders without the summary block.
      //
      // Model selection precedence: --summary-model flag > config > default.
      // --no-summary (commander sets options.summary=false) skips entirely.
      let summary: SessionSummary | null = null;
      const summaryEnabled =
        options.summary !== false && config.summary?.enabled !== false;
      if (summaryEnabled) {
        spinner.text = "Summarizing session...";
        const model =
          options.summaryModel ||
          config.summary?.model ||
          "claude-sonnet-4-6";
        summary = await this.summaryGenerator.generate(
          transcriptData.summaryInput,
          model,
        );
      }

      // Generate receipt data
      spinner.text = "Generating receipt...";
      const receiptData = {
        sessionData,
        transcriptData,
        location,
        config,
        summary,
      };

      const receipt = this.receiptGenerator.generateReceipt(receiptData);

      spinner.succeed("Receipt generated!");

      // Determine output formats. The receipt is a visual artifact
      // first and a token-stat dump second, so manual `claude-rcpt`
      // should produce the HTML (and open it) by default — falling
      // through to console-only made the tool feel half-broken when
      // the user expected a "real" receipt. Hook mode stays
      // HTML-only because the parent terminal is gone by the time
      // the receipt is ready.
      const isFromHook = !!stdinData;
      const outputFormats = [
        ...new Set(
          options.output || (isFromHook ? ["html"] : ["html", "console"]),
        ),
      ] as OutputFormat[];

      const errors: Array<{ format: OutputFormat; error: Error }> = [];

      for (const format of outputFormats) {
        try {
          switch (format) {
            case "printer":
              await this.outputToPrinter(receiptData, options, config, spinner);
              break;
            case "html":
              await this.outputToHtml(
                receiptData,
                receipt,
                actualSessionId || sessionData.sessionId,
                transcriptData.sessionSlug,
                isFromHook,
              );
              break;
            case "console":
              this.outputToConsole(receipt);
              break;
          }
        } catch (err) {
          const error =
            err instanceof Error ? err : new Error("Unknown error");
          errors.push({ format, error });

          if (outputFormats.length > 1 && !isFromHook) {
            console.log(
              chalk.yellow(
                `\n⚠ ${format} output failed: ${error.message}`,
              ),
            );
          }
        }
      }

      if (errors.length === outputFormats.length) {
        // All outputs failed — throw the first error
        throw errors[0].error;
      }
    } catch (error) {
      spinner.fail("Failed to generate receipt");

      if (error instanceof Error) {
        console.error(chalk.red(`Error: ${error.message}`));
      } else {
        console.error(chalk.red("An unknown error occurred"));
      }

      process.exit(1);
    }
  }

  /**
   * Send receipt to thermal printer
   */
  private async outputToPrinter(
    receiptData: ReceiptData,
    options: GenerateOptions,
    config: { printer?: string },
    spinner: ReturnType<typeof ora>,
  ): Promise<void> {
    const printerInterface = options.printer || config.printer;
    if (!printerInterface) {
      throw new Error(
        'No printer specified. Use --printer <name> or set via: claude-receipts config --set printer=EPSON_TM_T88V',
      );
    }

    spinner.start("Sending to printer...");
    await this.thermalPrinter.printReceipt(receiptData, printerInterface);
    spinner.succeed(`Receipt sent to printer: ${printerInterface}`);
  }

  /**
   * Save receipt as HTML and optionally open in browser
   */
  private async outputToHtml(
    receiptData: ReceiptData,
    receipt: string,
    sessionId: string,
    sessionSlug: string | undefined,
    isFromHook: boolean,
  ): Promise<void> {
    const fileName = sessionSlug || sessionId;
    const home = process.env.HOME || process.env.USERPROFILE || "";
    const outputDir = `${home}/.claude-receipts/projects`;
    const fullPath = `${outputDir}/${fileName}.html`;

    const html = this.htmlRenderer.generateHtml(receiptData, receipt);
    await this.saveHtmlFile(html, fullPath);

    // Always try to open the receipt in the user's browser when HTML
    // is one of the outputs, regardless of whether we're running from
    // a hook or invoked manually. `openInBrowser` already swallows
    // failures (no display, headless server, missing `open`/`xdg-open`),
    // so this is purely additive — it never breaks a working flow.
    await this.openInBrowser(fullPath);
  }

  /**
   * Display receipt to console with formatting
   */
  private outputToConsole(receipt: string): void {
    this.displayToConsole(receipt);
  }

  /**
   * If we're running as a SessionEnd hook (stdin piped, not yet detached),
   * read stdin, re-spawn ourselves as a detached background process with
   * the same input piped through, and resolve true so the caller exits.
   *
   * Returns false in all other cases (manual invocation, already-detached
   * child, or anything that would suggest we should run normally).
   *
   * Why we need this: Claude Code's hook mechanism waits for the spawned
   * process to exit and enforces a timeout. Our summary call (`claude -p`)
   * easily exceeds it. Detaching keeps the parent's wait fast while the
   * actual work continues in the background.
   */
  private async detachAndExitIfHook(): Promise<boolean> {
    if (process.env.CLAUDE_RECEIPTS_DETACHED === "1") return false;
    if (stdin.isTTY) return false;

    // Read stdin first: only actually-piped data confirms this is a
    // hook invocation. A non-TTY shell with no piped input (e.g. CI,
    // a headless `node bin/... generate --session X`) should fall
    // through to normal manual-mode handling.
    const data = await this.consumeStdinRaw();
    if (!data) return false;

    // Master switch: if auto-receipts are disabled in config, the
    // hook still fires but we exit silently. Manual `generate` (which
    // didn't reach this point) still works.
    const config = await this.configManager.loadConfig();
    if (config.auto?.enabled === false) {
      return true;
    }

    // Open the log file once and pass the FD to the child as its stdout
    // and stderr. Using an inherited FD (rather than a shell-level `>>`
    // redirect) survives the parent exiting.
    let logFd: number | null = null;
    try {
      logFd = openSync("/tmp/claude-receipts-hook.log", "a");
    } catch {
      // Logging is best-effort. If we can't open the log file (read-only
      // /tmp, permissions, etc.) we still want the receipt to render.
    }

    try {
      const child = spawn(process.execPath, process.argv.slice(1), {
        detached: true,
        stdio: ["pipe", logFd ?? "ignore", logFd ?? "ignore"],
        env: { ...process.env, CLAUDE_RECEIPTS_DETACHED: "1" },
      });
      // child.stdin is non-null because we passed "pipe" for stdio[0],
      // but the TS type is conservative. Guard anyway.
      if (child.stdin) {
        child.stdin.write(data);
        child.stdin.end();
      }
      child.unref();
      return true;
    } catch {
      // If spawning fails, fall through and let the parent run inline —
      // it will probably get killed before finishing, but at least we
      // tried.
      return false;
    }
  }

  /**
   * Read all of stdin into a single string. Used in hook context to
   * forward the SessionEnd JSON to the detached child.
   */
  private consumeStdinRaw(): Promise<string> {
    return new Promise((resolve) => {
      let data = "";
      const finish = () => {
        clearTimeout(timer);
        resolve(data);
      };
      const timer = setTimeout(finish, 500); // safety: don't hang forever

      stdin.setEncoding("utf-8");
      stdin.on("data", (chunk) => {
        data += chunk;
      });
      stdin.on("end", finish);
      stdin.on("error", finish);
      stdin.resume();
    });
  }

  /**
   * Check if stdin has data and read it
   */
  private async readStdinIfAvailable(): Promise<SessionEndHookData | null> {
    return new Promise((resolve) => {
      // Check if stdin is a TTY (interactive terminal) or piped
      if (stdin.isTTY) {
        resolve(null);
        return;
      }

      let data = "";
      const timeout = setTimeout(() => {
        resolve(null);
      }, 100); // 100ms timeout to avoid hanging

      stdin.setEncoding("utf-8");

      stdin.on("data", (chunk) => {
        data += chunk;
      });

      stdin.on("end", () => {
        clearTimeout(timeout);
        try {
          const parsed = JSON.parse(data);
          resolve(parsed);
        } catch {
          resolve(null);
        }
      });

      // If no data after timeout, continue without stdin
      stdin.resume();
    });
  }

  /**
   * Display receipt to console with formatting
   */
  private displayToConsole(receipt: string): void {
    console.log(
      boxen(receipt, {
        padding: 1,
        margin: 1,
        borderStyle: "round",
        borderColor: "cyan",
      }),
    );
  }

  /**
   * Save receipt to a file
   */
  private async saveToFile(
    receipt: string,
    outputPath: string,
    sessionId: string,
  ): Promise<void> {
    const { writeFile, mkdir } = await import("fs/promises");
    const { dirname, resolve } = await import("path");

    const resolvedPath = resolve(this.expandPath(outputPath));
    const dir = dirname(resolvedPath);

    // Ensure directory exists
    await mkdir(dir, { recursive: true });

    // Write receipt to file
    await writeFile(resolvedPath, receipt, "utf-8");

    console.log(chalk.green(`Receipt saved to: ${resolvedPath}`));
  }

  /**
   * Save HTML file
   */
  private async saveHtmlFile(html: string, outputPath: string): Promise<void> {
    const { writeFile, mkdir } = await import("fs/promises");
    const { dirname, resolve } = await import("path");

    const resolvedPath = resolve(this.expandPath(outputPath));
    const dir = dirname(resolvedPath);

    // Ensure directory exists
    await mkdir(dir, { recursive: true });

    // Write HTML to file
    await writeFile(resolvedPath, html, "utf-8");

    console.log(chalk.green(`Receipt saved to: ${resolvedPath}`));
  }

  /**
   * Open file in default browser
   */
  private async openInBrowser(filePath: string): Promise<void> {
    const platform = process.platform;

    try {
      if (platform === "darwin") {
        // macOS
        await execAsync(`open "${filePath}"`);
      } else if (platform === "win32") {
        // Windows
        await execAsync(`start "" "${filePath}"`);
      } else {
        // Linux
        await execAsync(`xdg-open "${filePath}"`);
      }
    } catch (error) {
      // Silently fail - file is still saved
      // Can't log error in hook context anyway
    }
  }

  /**
   * Expand ~ to home directory
   */
  private expandPath(path: string): string {
    if (path.startsWith("~/")) {
      const home = process.env.HOME || process.env.USERPROFILE || "";
      return path.replace(/^~/, home);
    }
    return path;
  }
}

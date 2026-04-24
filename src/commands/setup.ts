import { readFile, writeFile, mkdir } from "fs/promises";
import { existsSync, readFileSync, realpathSync } from "fs";
import { dirname, join } from "path";
import chalk from "chalk";
import prompts from "prompts";
import ora from "ora";
import { ConfigManager } from "../core/config-manager.js";
import type { ReceiptConfig } from "../types/config.js";

interface ClaudeSettings {
  hooks?: {
    SessionEnd?: Array<{
      hooks: Array<{
        type: string;
        command: string;
      }>;
    }>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface SetupOptions {
  uninstall?: boolean;
  yes?: boolean;
}

export class SetupCommand {
  private configManager = new ConfigManager();
  private settingsPath: string;

  constructor() {
    const home = process.env.HOME || process.env.USERPROFILE || "";
    this.settingsPath = join(home, ".claude", "settings.json");
  }

  async execute(options: SetupOptions): Promise<void> {
    console.log(chalk.cyan.bold("\nClaude Receipts Setup\n"));

    try {
      if (options.uninstall) {
        await this.uninstall();
      } else {
        await this.install(options.yes === true);
      }
    } catch (error) {
      if (error instanceof Error) {
        console.error(chalk.red(`\nError: ${error.message}`));
      } else {
        console.error(chalk.red("\nAn unknown error occurred"));
      }
      process.exit(1);
    }
  }

  /**
   * Install the SessionEnd hook.
   *
   * @param skipPrompts When true (via `--yes`), don't ask any interactive
   *   questions — install with defaults (auto-detect location, HTML output).
   *   The user can tweak everything afterwards with `config --set`.
   */
  private async install(skipPrompts: boolean): Promise<void> {
    let locationAnswer: string | undefined;
    let outputs: string[];

    if (skipPrompts) {
      locationAnswer = undefined;
      outputs = ["html"];
      console.log(
        chalk.gray(
          "Using defaults (auto-detect location, HTML output). Run `config --show` to customize.\n",
        ),
      );
    } else {
      const answers = await prompts([
        {
          type: "text",
          name: "location",
          message: "Default location (leave blank to auto-detect):",
          initial: "",
        },
        {
          type: "multiselect",
          name: "outputs",
          message: "Output formats for the SessionEnd hook:",
          choices: [
            { title: "HTML (opens in browser)", value: "html", selected: true },
            { title: "Thermal printer", value: "printer" },
          ],
          hint: "- Space to select, Enter to confirm",
          instructions: false,
        },
      ]);

      // User cancelled (hit Ctrl-C on a prompt)
      if (answers.location === undefined || answers.outputs === undefined) {
        console.log(chalk.yellow("\nSetup cancelled"));
        return;
      }

      locationAnswer = answers.location || undefined;
      outputs = answers.outputs.length > 0 ? answers.outputs : ["html"];
    }

    const spinner = ora("Setting up hook...").start();

    try {
      // Merge into existing config so we don't wipe user-set preferences
      // like `summary.model`, `timezone`, or `printer`.
      // Location semantics:
      //   - Interactive mode: user was explicitly asked — their answer wins
      //     (blank = intentional "auto-detect", so clear it).
      //   - `--yes` mode: no prompt shown — leave existing location alone.
      const existing = await this.configManager.loadConfig();
      const config: ReceiptConfig = {
        ...existing,
        version: "1.0.0",
      };
      if (!skipPrompts) {
        config.location = locationAnswer;
      }

      await this.configManager.saveConfig(config);
      spinner.text = "Config saved...";

      // Modify settings.json
      await this.addHookToSettings(outputs);
      spinner.text = "Hook installed...";

      spinner.succeed("Setup complete!");

      console.log(chalk.green("\n✓ SessionEnd hook installed"));
      console.log(
        chalk.gray(`  Outputs: ${outputs.join(", ")}`),
      );
      console.log(
        chalk.gray(`  Config file: ${this.configManager.getConfigPath()}\n`),
      );

      const tips: string[] = [];
      if (outputs.includes("html")) {
        tips.push(
          "HTML receipts will open in your browser when you exit Claude Code sessions",
        );
      }
      if (outputs.includes("printer")) {
        tips.push(
          "Receipts will be sent to your thermal printer (configure with: claude-receipts config --set printer=<name>)",
        );
      }
      console.log(chalk.cyan(tips.join("\n") + "\n"));
    } catch (error) {
      spinner.fail("Setup failed");
      throw error;
    }
  }

  /**
   * Uninstall the SessionEnd hook
   */
  private async uninstall(): Promise<void> {
    const spinner = ora("Removing hook...").start();

    try {
      await this.removeHookFromSettings();
      spinner.succeed("Hook removed!");

      console.log(chalk.green("\n✓ SessionEnd hook uninstalled"));
      console.log(
        chalk.gray(
          '  Config file preserved. Use "config --reset" to reset it.\n',
        ),
      );
    } catch (error) {
      spinner.fail("Uninstall failed");
      throw error;
    }
  }

  /**
   * Add the SessionEnd hook to settings.json
   */
  private async addHookToSettings(outputs: string[]): Promise<void> {
    // Ensure .claude directory exists
    const claudeDir = join(this.settingsPath, "..");
    if (!existsSync(claudeDir)) {
      await mkdir(claudeDir, { recursive: true });
    }

    // Read existing settings
    let settings: ClaudeSettings = {};

    if (existsSync(this.settingsPath)) {
      // Backup existing settings
      const backupPath = `${this.settingsPath}.backup`;
      const content = await readFile(this.settingsPath, "utf-8");
      await writeFile(backupPath, content, "utf-8");

      try {
        settings = JSON.parse(content);
      } catch {
        throw new Error(
          "Failed to parse existing settings.json. Please check the file format.",
        );
      }
    }

    // Initialize hooks if not present
    if (!settings.hooks) {
      settings.hooks = {};
    }

    if (!settings.hooks.SessionEnd) {
      settings.hooks.SessionEnd = [];
    }

    // Check if our hook already exists
    const hookCommand = this.deriveHookCommand();
    const existingHook = settings.hooks.SessionEnd.find((h) =>
      h.hooks.some((hook) => hook.command.includes("claude-receipts")),
    );

    if (existingHook) {
      console.log(chalk.yellow("\n⚠ Hook already installed, updating..."));
      // Remove old hook
      settings.hooks.SessionEnd = settings.hooks.SessionEnd.filter(
        (h) =>
          !h.hooks.some((hook) => hook.command.includes("claude-receipts")),
      );
    }

    // Add our hook
    const outputArg = outputs.join(",");
    settings.hooks.SessionEnd.push({
      hooks: [
        {
          type: "command",
          command: `${hookCommand} --output ${outputArg}`,
        },
      ],
    });

    // Write settings
    await writeFile(
      this.settingsPath,
      JSON.stringify(settings, null, 2),
      "utf-8",
    );
  }

  /**
   * Derive the command string the SessionEnd hook should invoke.
   *
   * Three cases, in order of preference:
   *
   *  1. **Active dev clone** (`.git/` is present alongside the bin
   *     script): the user is iterating on the fork itself. Pin the
   *     hook to the absolute paths of the current Node binary and
   *     script so every local edit takes effect immediately on the
   *     next session-end. This is the only case that ties the hook
   *     to a specific filesystem path, and it's the right trade-off
   *     for active development.
   *
   *  2. **Installed copy with a recoverable repository URL** (npm
   *     install of a git tarball, npx-from-github, npm publish, …):
   *     read `repository.url` from the package.json next to us and
   *     translate it into an `npx github:user/repo` invocation. The
   *     hook becomes portable across machines, the install location
   *     is irrelevant, and updating the fork on GitHub propagates to
   *     the hook on the next fire (modulo npx cache).
   *
   *  3. **Last resort**: same shape as the dev clone — a hard-coded
   *     absolute path. Should be rare; only happens when the
   *     repository field is missing or unparseable.
   *
   * Earlier heuristics relied on `/node_modules/` in argv[1] or on
   * `src/` next to the script, both of which mis-classified
   * `npx github:...` installs (npx clones the full git tree into its
   * cache, so `src/` IS present even in non-dev installs). Checking
   * for `.git/` is the cleanest signal of "this is a working clone
   * the user is actively developing in" — npm pack and git tarballs
   * deliberately exclude `.git`.
   */
  private deriveHookCommand(): string {
    const rawScriptPath = process.argv[1] || "";
    let scriptPath = rawScriptPath;
    try {
      scriptPath = realpathSync(rawScriptPath);
    } catch {
      // realpath can fail on empty or broken paths; fall through with
      // the raw value. The dev-clone check just returns false in that
      // case, which biases toward the portable npx form.
    }
    const packageRoot = dirname(dirname(scriptPath));

    // Case 1: dev clone — has its own `.git` directory.
    if (existsSync(join(packageRoot, ".git"))) {
      return `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} generate`;
    }

    // Case 2: try to recover an `npx github:user/repo` spec from the
    // package's `repository` field so the hook stays portable.
    const installSpec = this.readGithubSpecFromPackageJson(packageRoot);
    if (installSpec) {
      return `npx ${installSpec} generate`;
    }

    // Case 3: nothing else worked. Fall back to absolute paths and
    // hope the user keeps the install in place.
    return `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} generate`;
  }

  /**
   * Read package.json next to the current install and convert its
   * `repository.url` into an `npx`-friendly spec like
   * `github:user/repo`. Returns null if package.json is missing,
   * unreadable, doesn't have a recognizable github URL, or anything
   * else goes wrong — caller falls back to absolute paths.
   */
  private readGithubSpecFromPackageJson(packageRoot: string): string | null {
    try {
      const pkgPath = join(packageRoot, "package.json");
      if (!existsSync(pkgPath)) return null;

      const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
      const repoUrl: string | undefined =
        typeof pkg.repository === "string"
          ? pkg.repository
          : pkg.repository?.url;
      if (!repoUrl) return null;

      // Cover the common shapes:
      //   https://github.com/user/repo.git
      //   https://github.com/user/repo
      //   git+https://github.com/user/repo.git
      //   git@github.com:user/repo.git
      //   github:user/repo (npm shorthand — already what we want)
      const shorthandMatch = repoUrl.match(/^github:([^/]+)\/([^/]+?)$/);
      if (shorthandMatch) {
        return `github:${shorthandMatch[1]}/${shorthandMatch[2]}`;
      }
      const urlMatch = repoUrl.match(
        /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/,
      );
      if (urlMatch) {
        return `github:${urlMatch[1]}/${urlMatch[2]}`;
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Remove the SessionEnd hook from settings.json
   */
  private async removeHookFromSettings(): Promise<void> {
    if (!existsSync(this.settingsPath)) {
      throw new Error("settings.json not found. Hook may not be installed.");
    }

    const content = await readFile(this.settingsPath, "utf-8");
    let settings: ClaudeSettings;

    try {
      settings = JSON.parse(content);
    } catch {
      throw new Error("Failed to parse settings.json");
    }

    if (!settings.hooks?.SessionEnd) {
      throw new Error("No SessionEnd hooks found in settings.json");
    }

    // Remove our hook
    settings.hooks.SessionEnd = settings.hooks.SessionEnd.filter(
      (h) => !h.hooks.some((hook) => hook.command.includes("claude-receipts")),
    );

    // Remove SessionEnd array if empty
    if (settings.hooks.SessionEnd.length === 0) {
      delete settings.hooks.SessionEnd;
    }

    // Remove hooks object if empty
    if (Object.keys(settings.hooks).length === 0) {
      delete settings.hooks;
    }

    // Write settings
    await writeFile(
      this.settingsPath,
      JSON.stringify(settings, null, 2),
      "utf-8",
    );
  }
}

import chalk from "chalk";
import { ConfigManager } from "../core/config-manager.js";
import { resolveSummaryModel } from "../core/summary-generator.js";
import type { ReceiptConfig } from "../types/config.js";

export interface ConfigOptions {
  show?: boolean;
  set?: string;
  reset?: boolean;
}

export class ConfigCommand {
  private configManager = new ConfigManager();

  async execute(options: ConfigOptions): Promise<void> {
    try {
      // Show config
      if (options.show) {
        await this.showConfig();
        return;
      }

      // Reset config
      if (options.reset) {
        await this.resetConfig();
        return;
      }

      // Set config value
      if (options.set) {
        await this.setConfig(options.set);
        return;
      }

      // Default: show config
      await this.showConfig();
    } catch (error) {
      if (error instanceof Error) {
        console.error(chalk.red(`Error: ${error.message}`));
      } else {
        console.error(chalk.red("An unknown error occurred"));
      }
      process.exit(1);
    }
  }

  /**
   * Display current configuration
   */
  private async showConfig(): Promise<void> {
    const config = await this.configManager.loadConfig();
    const configPath = this.configManager.getConfigPath();

    console.log(chalk.cyan.bold("\nClaude Receipts Configuration"));
    console.log(chalk.gray(`Location: ${configPath}\n`));

    this.printConfigItem("Version", config.version);
    this.printConfigItem("Location", config.location || "(auto-detect)");
    this.printConfigItem("Timezone", config.timezone || "(system default)");
    this.printConfigItem("Printer", config.printer || "(not set)");
    this.printConfigItem(
      "Auto receipts",
      config.auto?.enabled === false ? "DISABLED (hook still fires but skips)" : "enabled",
    );
    this.printConfigItem(
      "Summary enabled",
      config.summary?.enabled === false ? "no" : "yes",
    );
    this.printConfigItem(
      "Summary model",
      resolveSummaryModel(config.summary?.model || "claude-sonnet-4-6"),
    );

    console.log("");
  }

  /**
   * Set a configuration value
   */
  private async setConfig(setValue: string): Promise<void> {
    const [key, ...valueParts] = setValue.split("=");
    const value = valueParts.join("=").trim();

    if (!key || !value) {
      throw new Error("Invalid format. Use: --set key=value");
    }

    const trimmedKey = key.trim();

    // Nested summary.* keys
    if (trimmedKey === "summary.model") {
      const config = await this.configManager.loadConfig();
      const stored = value.trim();
      config.summary = {
        enabled: config.summary?.enabled ?? true,
        model: stored,
      };
      await this.configManager.saveConfig(config);
      console.log(
        chalk.green(
          `✓ Updated summary.model = ${stored} (resolves to ${resolveSummaryModel(stored)})`,
        ),
      );
      return;
    }

    if (trimmedKey === "summary.enabled") {
      const enabled = ["true", "1", "yes", "on"].includes(value.toLowerCase());
      const config = await this.configManager.loadConfig();
      config.summary = {
        enabled,
        model: config.summary?.model ?? "claude-sonnet-4-6",
      };
      await this.configManager.saveConfig(config);
      console.log(chalk.green(`✓ Updated summary.enabled = ${enabled}`));
      return;
    }

    if (trimmedKey === "auto.enabled") {
      const enabled = ["true", "1", "yes", "on"].includes(value.toLowerCase());
      const config = await this.configManager.loadConfig();
      config.auto = { enabled };
      await this.configManager.saveConfig(config);
      const hint = enabled
        ? "(receipts will auto-generate on session end)"
        : "(hook still fires but skips; run `generate` manually for receipts)";
      console.log(chalk.green(`✓ Updated auto.enabled = ${enabled} ${hint}`));
      return;
    }

    // Flat top-level keys
    const flatKey = trimmedKey as keyof ReceiptConfig;
    const validKeys: (keyof ReceiptConfig)[] = [
      "location",
      "timezone",
      "printer",
    ];

    if (!validKeys.includes(flatKey)) {
      throw new Error(
        `Invalid config key: ${trimmedKey}. Valid keys: ${validKeys.join(", ")}, summary.model, summary.enabled, auto.enabled`,
      );
    }

    await this.configManager.updateConfig(flatKey, value);
    console.log(chalk.green(`✓ Updated ${flatKey} = ${value}`));
  }

  /**
   * Reset configuration to defaults
   */
  private async resetConfig(): Promise<void> {
    await this.configManager.resetConfig();
    console.log(chalk.green("✓ Configuration reset to defaults"));
  }

  /**
   * Print a config item
   */
  private printConfigItem(label: string, value: string): void {
    console.log(`  ${chalk.bold(label.padEnd(20))} ${value}`);
  }
}

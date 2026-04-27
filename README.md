# Claude Receipts（中文 fork）

> 📌 **这是一个 fork**，原项目：[chrishutchinson/claude-receipts](https://github.com/chrishutchinson/claude-receipts)。
> 本 README 顶部是 fork 相关说明和新增功能，底部完整保留原作者 README 便于对照和将来同步。

## 为什么单独建仓而不是提 PR

本 fork 在原项目基础上加了**会话内容摘要**功能 —— 每张小票会在总计下方多出两段中文概述（用户本次诉求 + 最终结果），由 `claude -p` 自动生成。这部分改动不适合直接回 upstream，主要有四点原因：

1. **界面和 prompt 都是中文硬编码**。原项目是英文项目，要进 upstream 必须先做 i18n 骨架，是独立一摊工作量。
2. **摘要默认开启 ≈ 每张小票额外 ¥0.7–1 API 成本**（Sonnet 默认）。原项目的"贴心小票"定位不适合让用户在不知情下承担这种隐性支出。
3. **扩张了 config 面**。原作者在 `CLAUDE.md` 中明确表达过"minimal config... simplified after initial design"的设计取向，本 fork 新增的 `summary.enabled` / `summary.model` 跟这个方向是相悖的。
4. **新增了对本机 `claude` CLI 的运行时依赖**。原项目只依赖 npm 包（`ccusage`），加上"CLI 套娃调用 CLI"的架构上游未必会采纳。

所以这些改动单独开仓维护。原项目的 bug 修复和 UX 改进会按需以小 PR 形式回流 upstream。

## 本 fork 相对 upstream 的改动

### 🐛 Bug 修复

- **sessionSlug 解析回退错误**：当 transcript 第一条 user 消息没有 `slug` 字段（常见于前面有几条系统/工具注入的 user 消息时），原实现会一路 fallback 到 `"unknown-session"`，导致 HTML 文件名和小票上的 Session 字段都是 `unknown-session`。本 fork 改为扫描"第一条携带 slug 的 user 消息"。已经独立整理可提 PR。

### ✨ 会话内容摘要

小票上会在 Total 下方多出两段不超过 100 字的中文总结：用户本次的核心诉求 + 最终结果。实现方式：从 transcript JSONL 中抽出所有真实 user prompt + 最后 3 条 assistant 文本，拼成 prompt 交给 `claude -p --model <model>` 生成。任何失败（超时、CLI 不在 PATH、模型没按格式输出）都静默降级为"没有摘要块的普通小票"。

新增 CLI 选项（`generate` 命令）：

- `-m, --summary-model <name>` —— 一次性指定摘要模型，支持 `haiku` / `sonnet` / `opus` 三个别名，或任意完整 model ID
- `--no-summary` —— 这一次不生成摘要

新增配置键：

- `summary.enabled` (boolean, 默认 `true`)
- `summary.model` (string, 默认 `claude-sonnet-4-6`；接受别名，写进 config 时保留用户写的原样，使用时再解析)

```bash
npx claude-receipts config --set summary.model=haiku      # 省钱（~1/6 成本）
npx claude-receipts config --set summary.enabled=false    # 完全关闭摘要
npx claude-receipts config --show                         # 查看所有配置
```

### 🚀 一键安装与配置保留

- **`setup --yes`**：跳过所有交互 prompt，用默认值（HTML 输出、自动检测位置）直接装完。原交互流程 `setup`（无 `--yes`）保持不变，仍然会询问位置和输出格式。
- **`setup` 现在保留用户已有配置**。原实现每次 setup 会把 config 完整重写为 `{version, location}`，会丢掉用户之前设的 `summary.*` / `timezone` / `printer` 等字段。本 fork 改为先 load 再 merge。

### 零思考使用

```bash
npx claude-receipts setup --yes
# 然后正常用 Claude Code，每次退出会话自动弹一张带中文总结的 HTML 小票
```

## 安装

```bash
npx github:BugFreeCat/claude-receipts-cn setup --yes
```

一行。npx 会从 GitHub 拉本仓库 → 自动 build → 装 SessionEnd hook 到 `~/.claude/settings.json`。完成后每次正常退出 Claude Code 会话，约 20-30 秒后浏览器自动弹出带中文摘要的小票。

写入的 hook 命令也是 `npx github:BugFreeCat/claude-receipts-cn generate --output html` —— **没有任何本地路径硬编码**，跨机器 / 重装都能直接用。

要求 **Node ≥ 22**。如果系统默认是更老版本，先 `nvm install 22 && nvm alias default 22`。

### 卸载

```bash
npx github:BugFreeCat/claude-receipts-cn setup --uninstall
rm -f ~/.claude-receipts.config.json    # 可选：删配置
rm -rf ~/.claude-receipts/projects/     # 可选：删历史小票
```

### 推荐：在 `~/.zshrc` 加个别名

```bash
alias claude-rcpt="npx github:BugFreeCat/claude-receipts-cn"
```

之后 `claude-rcpt config --show`、`claude-rcpt generate --session xxx` 都更顺手。下面所有示例命令都假设这个别名已生效。

### 想给本 fork 提 PR / 本地折腾代码

```bash
git clone https://github.com/BugFreeCat/claude-receipts-cn.git
cd claude-receipts
npm install         # prepare 脚本会自动 build
node bin/claude-receipts.js setup --yes
```

setup 会检测到 `.git/` 存在（即"这是个 dev clone"），自动写**绝对路径**版本的 hook 命令，让你本地每次 commit 立刻生效，不用重装。

## 用法

### 自动模式 vs 手动模式（开关）

默认装完之后是**自动模式**：每次退出 Claude Code 都会出小票。如果你不希望每次都生成（节省 API 成本、避免太频繁），用这个总开关：

```bash
claude-rcpt config --set auto.enabled=false   # 关闭自动 → hook 仍然存在，但 silent skip
claude-rcpt config --set auto.enabled=true    # 重新打开
claude-rcpt config --show                      # 查看当前状态
```

**关闭后** hook 还是会触发（settings.json 里那行不变），但 generate 一进入 hook 上下文就直接退出，不调 ccusage、不调 `claude -p`、不弹浏览器。**不影响**手动调用：

```bash
# 不指定 session：优先打"当前目录所属项目"里最近活跃的会话的小票
#（cd 到哪个项目跑就拿哪个项目的）
claude-rcpt

# 任何时候都可以手动给某次 session 补一张小票
claude-rcpt generate --session <uuid前缀>
```

### 手动模式选 session 的优先级

`claude-rcpt`（不带 `--session`）按下面顺序选会话，**和 cwd 强相关**，避免"在项目 A 跑却拿到了项目 B 的小票"那种坑：

1. **当前 cwd 对应项目目录里最近修改的 transcript**。Claude Code 给每个项目（按 cwd 编码）建一个目录在 `~/.claude/projects/<encoded-cwd>/`，本工具会优先扫这个目录。
2. **找不到则全局扫** `~/.claude/projects/**/*.jsonl` 取 mtime 最大的。
3. **再不行**才 fallback 到 ccusage 的 breakdown 列表。

并发跑了多个 Claude Code 会话时，第 1 步保证你**不会被另一个项目的会话抢走**。如果想强制选某个特定会话，用 `--session <uuid前缀>`。

### 摘要模型 / 摘要开关

```bash
claude-rcpt config --set summary.model=haiku       # 省钱（成本约 1/6）
claude-rcpt config --set summary.model=sonnet      # 默认，质量更好
claude-rcpt config --set summary.enabled=false     # 完全关掉摘要（小票还会生成，只是没那两段中文）
claude-rcpt generate --summary-model haiku         # 一次性指定，不改默认
claude-rcpt generate --no-summary                  # 这一次不要摘要
```

### 典型工作流

- **想忘掉它的存在**：`setup --yes` 之后什么都不用做。
- **只想手动用**：`auto.enabled=false`，需要时 `cd` 到项目目录跑 `claude-rcpt` 就行（自动选当前项目最近的会话）。
- **临时屏蔽几次会话**（比如做敏感事不想发 prompt 到 API）：`auto.enabled=false` → 干完事 → `auto.enabled=true`。

## 与 upstream 的同步策略

- upstream 的 bug 修复 / UX 改进会定期 `git pull upstream main` 同步过来。
- 上面标 🐛 的 slug 修复会以独立 PR 形式提交回 upstream。
- ✨🚀 相关的 feat commit 留在本 fork，不上游。

## 侵权与下架声明 / Takedown Notice

本 fork 按 MIT 协议衍生自 [chrishutchinson/claude-receipts](https://github.com/chrishutchinson/claude-receipts)，已完整保留原项目的 `LICENSE` 和原始 `README`。原项目的商标、署名、文档未做任何破坏性修改。

如果原作者或任何权利方认为本 fork 的存在或任何内容（包括但不限于命名、文案、图片、代码片段、对原项目的引用方式）造成了困扰或侵权，请直接在本仓库 [提 Issue](../../issues) 告知，我会在看到后第一时间处理：下架仓库、调整归属方式、删除相关内容、或任何其它合理诉求。

---

If you are the original author ([@chrishutchinson](https://github.com/chrishutchinson)) or any other rights holder and have any concerns about this fork — including attribution, naming, text, images, code excerpts, or the way this repo references the original — please open an issue on this repository. I will address it promptly: takedown, re-attribution, removal of specific content, or any other reasonable request.

---

# 以下为 upstream 原 README

# Claude Receipts

> **A note from the author:**
>
> This has been one of my favourite creative side projects yet (and just in time for Opus 4.6).
>
> I picked up a second hand receipt printer and hooked it up to Claude Code's `SessionEnd` hook. With some `ccusage` wrangling, a receipt is printed, showing a breakdown of that session's spend by model, along with token counts.
>
> It's dumb, the receipts are beautiful, and I love it so much.
>
> I hope you enjoy it too.

![A photos of an example printed receipt](thermal-receipt.jpeg)

<details>

<summary><strong>More photos / screenshots</strong></summary>

## Full thermal receipt

![A photos of an example printed receipt](full-thermal-receipt.jpeg)

## HTML receipt

![A screenshot of an example receipt](screenshot.jpeg)

</details>

## Installation

```bash
npx claude-receipts setup
```

This will:

- Configure the `SessionEnd` hook in your global `~/.claude/settings.json`
- Create a config file at `~/.claude-receipts.config.json`

From now on, every time you exit a Claude Code session, your receipt will be generated and opened in your browser.

### Manual generation

Generate a receipt for your most recent session:

```bash
npx claude-receipts generate
```

## Commands

### `generate`

Generate a receipt for a Claude Code session.

```bash
# Generate for most recent session
npx claude-receipts generate

# Generate HTML (saved to ~/.claude-receipts/projects/)
npx claude-receipts generate --output html

# Print to thermal printer
npx claude-receipts generate --output printer --printer usb

# Multiple outputs (HTML + printer)
npx claude-receipts generate --output html,printer

# Specific session by UUID prefix
npx claude-receipts generate --session 9356d5e2

# Override location
npx claude-receipts generate --location "Paris, France"
```

**Options:**

- `-s, --session <id>` - Generate for a specific session ID or UUID prefix
- `-o, --output <format>` - Output format: "html", "console", or "printer" (supports multiple, comma-separated)
- `-l, --location <text>` - Override location detection
- `-p, --printer <name>` - Printer interface (e.g., "usb", "tcp://192.168.1.100")

**Output Formats:**

- `html` - Beautiful styled receipt saved to `~/.claude-receipts/projects/`
- `console` - ASCII art display in terminal
- `printer` - Send to thermal printer (requires Epson TM-T88V or compatible)

### `setup`

Configure automatic receipt generation.

```bash
# Run interactive setup
npx claude-receipts setup

# Uninstall the hook
npx claude-receipts setup --uninstall
```

This modifies `~/.claude/settings.json` to add a SessionEnd hook that automatically generates receipts.

### `config`

Manage your receipt configuration.

```bash
# Show current configuration
npx claude-receipts config --show

# Set a configuration value
npx claude-receipts config --set location="Kuala Lumpur, Malaysia"
npx claude-receipts config --set timezone="Asia/Kuala_Lumpur"
npx claude-receipts config --set printer=usb

# Reset to defaults
npx claude-receipts config --reset
```

**Available settings:**

- `location` - Default location (string)
- `timezone` - Timezone for dates (string, e.g., "Asia/Macau")
- `printer` - Default printer interface (string, e.g., "usb" or "tcp://192.168.1.100")

## Configuration

Configuration is stored at `~/.claude-receipts.config.json`.

**Default configuration:**

```json
{
  "version": "1.0.0"
}
```

**Optional settings:**

- `location` - Custom location string (otherwise auto-detected)
- `timezone` - Custom timezone for date formatting
- `printer` - Default printer interface for thermal printing

### Location Detection

Location is determined in this order:

1. `--location` flag (if provided)
2. Config file `location` setting
3. Auto-detection via IP geolocation (offline, using geoip-lite)
4. Fallback: "The Cloud"

## How It Works

1. **SessionEnd Hook**: When you exit Claude Code, it calls `npx claude-receipts generate --output html` via stdin with the session ID
2. **Data Collection**: The package calls `ccusage session --id <session-id>` to get accurate session token/cost data
3. **Transcript Parsing**: Reads the session transcript JSONL to extract metadata (session name, timestamps, message count)

### HTML output

4. **Receipt Generation**: If `--output html` is specified, generates a styled HTML receipt with token breakdowns by model
5. **Output**: Saves HTML to `~/.claude-receipts/projects/[session-name].html` and/or prints to thermal printer
6. **Auto-open**: Opens the HTML receipt in your default browser automatically (hook mode only)

### Printer output

1. **Thermal Printing**: If `--output printer` is specified, sends the receipt to a thermal receipt printer

## Requirements

- Node.js >= 22.0.0
- Claude Code (for automatic generation)

## Thermal Printing

claude-receipts supports printing to Epson TM-T88V thermal printers (and compatible models) via:

- **USB**: Auto-detect via `--printer usb` (or `config --set printer=usb`)
- **Network**: Direct TCP via `--printer tcp://192.168.1.100`

> [!WARNING]
> Your mileage with printing may vary. I have tested with an Epson TM-T88V, printing from macOS and it works well, but other models may have different capabilities or require adjustments to the code. I am more than happy to accept PRs to improve printer compatibility.

The receipt includes:

- Claude ASCII logo
- Session details and location
- Token breakdown by model (input, output, cache read/write)
- Total cost
- QR code linking to the GitHub repo

## Troubleshooting

### "Cannot determine transcript path"

This means you're trying to manually generate a receipt but the most recent session doesn't have a valid project path. Solutions:

- Run from within a SessionEnd hook (use `setup` command)
- Work in a Claude Code session and let it auto-generate

### "No session data found"

ccusage couldn't find any sessions. Make sure you've used Claude Code recently and that ccusage is working:

```bash
npx ccusage session --json
```

### Hook not triggering

Check that the hook is installed:

```bash
cat ~/.claude/settings.json
```

You should see a `SessionEnd` hook pointing to `claude-receipts`.

### Session shows wrong cost or is missing

Very short sessions (e.g., just "hello world" + immediate exit) may not appear in ccusage yet. The hook will exit silently rather than printing a wrong receipt. For sessions that exist, the package now uses `ccusage session --id` to fetch accurate totals rather than sub-session slices.

### Printer not found

If using `--printer usb`, ensure:

- Printer is connected via USB
- Printer is an Epson TM-T88V or compatible ESC/POS model
- On Linux, you may need permission to access USB devices (`/dev/usb/lp*`)

For network printers, use `--printer tcp://<ip-address>` with port 9100 (default ESC/POS port).

## Contributing

## Roadmap

- [x] HTML receipts with auto-open in browser
- [x] Console ASCII art mode
- [x] Real thermal receipt printing (Epson TM-T88V)
- [x] Accurate session cost tracking (via `ccusage --id`)
- [x] Session matching by UUID or prefix
- [ ] Image export (PNG/JPEG)
- [ ] Plugin for Opencode ([opencode issue](https://github.com/anomalyco/opencode/issues/10524))

## License

MIT

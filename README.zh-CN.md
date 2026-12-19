# Claim Receipt · 验收回执

[![tests](https://img.shields.io/badge/tests-31%20passing-10130F)](tests/) [![dependencies](https://img.shields.io/badge/runtime%20deps-0-F0441B)](#隐私与权限) [![license](https://img.shields.io/badge/license-MIT-5c635a)](LICENSE)

[English](README.md)

**给 DeepSeek Harness 的回答逐条出具凭据的「验收回执」插件。**  
把「做好了」变成可以核对的东西：只读本轮自己的工具记录，不靠模型再自证一遍。

![Claim Receipt 预览](docs/preview.png)

一个 DSH 宿主插件：只注册一个工具 `receipt` 和一小段系统提示词。当这一轮确实做了可核对的工作时，智能体在最终回答前调用 `receipt`，提交它*即将发出*的完成声明；插件对照**本轮**真实发生的工具记录逐条核对——命令退出码、实际写入的文件、真实 HTTP 状态、git——返回一张回执，智能体把它原样贴在回答末尾。

```text
╭─ CLAIM RECEIPT · 验收回执 ────────────────────
│
│  No. 20261219-83DD9C9F
│  2026-12-19 08:01 UTC · 第 1 轮 · 5 次调用
│
├─ 全部有据 ──────────────────────────────────
│  ✓ 4 有据 ✗ 0 不符 ○ 0 未见凭据
│  · 1 自述
│
│  ✓ 26 项测试全部通过
│    npm test · 26 passed · exit 0
│  ✓ 生产构建成功
│    npm run build · exit 0
│  ✓ README.md 已写入
│    README.md · 5.0 KB · 本轮写入且磁盘上存在
│  ✓ https://example.com 可以访问
│    https://example.com · HTTP 200 · 42 ms
│  自述：登录流程体验很顺
│
├─────────────────────────────────────────────
│  凭据取自本会话工具记录，仅核对所列声明。
│  ✗ / ○ 不算完成；回执不是质量担保。
╰─────────────────────────────────────────────
```

上面这张回执由真实引擎生成（`npm run preview` 可离线复现）。

## 为什么做这个

AI 说「做完了，测试全过」的时候，递到你面前的是文字，不是证据；让它自查一遍，得到的还是文字。Claim Receipt 把「自证」从流程里拿掉：**声明由智能体提出，证据来自会话日志，裁决由代码给出。**

- 只看会话的**最新一轮**（从该轮 `turn/start` 开始），不引用更早的轮次，也不凭记忆。
- 找不到对应工具记录的声明是 **○**，不会「差不多算过」。
- 记录与声明矛盾就是 **✗**：退出码非零、HTTP 4xx/5xx、文件根本不在。
- 评价、预测、口味（「手感很顺」「达到生产级」）绝不会被打成证据，只会留在 **· 自述**。
- 回执是一整块等宽文本，贴进 issue、PR、群聊或交付单就行。

## 快速开始

**环境：** DeepSeek Harness `0.3.0-rc.4`（用到的宿主接口：`tools.register`、`systemPrompt.section`、`sessionQuery.readSession`）。插件本身是零运行时依赖的 ESM；Node 只在跑测试/预览时需要。

```bash
git clone https://github.com/liuyi-07/dsh-claim-receipt.git
cd dsh-claim-receipt
npm test          # 31 项单测，不需要 npm install
npm run preview   # 不启动 DSH 就能看一张完整回执
```

装进 DeepSeek Harness。

**从 GitHub 一行安装**（CLI；要装进指定 profile 就加 `--profile <名称>`）：

```bash
dsh plugin add github:liuyi-07/dsh-claim-receipt
```

也可以直接装 [Releases](https://github.com/liuyi-07/dsh-claim-receipt/releases) 里的预构建包（`dsh-claim-receipt-0.1.0.tgz`）。没有构建步骤、没有安装脚本——整个插件是零运行时依赖的纯 ESM。

**或者从本地目录安装：**

1. 克隆或下载本仓库。
2. 打开 **DeepSeek Harness → 插件（Plugins）**，选择从本地目录安装 bundle，指向 `dsh-claim-receipt` 文件夹；或者让智能体用 `plugin_manager` 的 `install_bundle`，传这个文件夹的绝对路径。
3. 确认 **dsh-claim-receipt** 这一行处于启用状态；宿主若提示需要，按提示重启一次 DeepSeek Harness。
4. 新开对话，直接要回执：*「修完这个 bug，跑测试，然后给我一张验收回执」* 或 *「修好、测完，把结果 receipt 一下」*。

日常使用就这些。你不需要手动调工具：注入的说明会告诉智能体何时、如何调用。如果它没主动给，点名要：「用 receipt 工具核对你的完成声明」。

> 名称说明：这个项目叫 `dsh-claim-receipt`（仓库 `liuyi-07/dsh-claim-receipt`）。npm 上名为 `dsh-receipt` 的包是另一位作者的项目，不是本插件；请按上面的 GitHub 地址或 Release 包安装。

### 怎么看这张单

| 记号 | 含义 | 怎么判的 |
| --- | --- | --- |
| ✓ | 有据 | 找得到对应记录，**且**探测结果一致 |
| ✗ | 不符 | 记录在，但结论相反：非零退出、HTTP 4xx/5xx、文件不见了 |
| ○ | 未见凭据 | 没有可用记录：没匹配到命令、探测超时、本轮没写过该文件 |
| · | 自述 | 明确或推断为不可机器核对；永远不算证据 |

表头：没有任何 ✗/○ 且至少一条 ✓ 时为「全部有据」；有 ✗ 或 ○ 时为「有未核实项」；所有条目都是 · 时为「仅自述」。英文回执对应 `FULLY BACKED` / `UNVERIFIED ITEMS` / `SELF-CLAIMS ONLY`。

## 各类声明具体核对什么

| `kind` | 查什么（仅限本轮） | 判 ✓ | 判 ✗ | 判 ○ |
| --- | --- | --- | --- | --- |
| `tests` | 本轮最后一条匹配的测试命令：`npm/pnpm/yarn/bun test`（含 `test:*` 脚本）、`node --test`、`pytest`、`python -m pytest`、`vitest`、`jest`、`mocha`、`ava`、`tap`、`playwright test`、`cargo test`、`go test`、`dotnet test` | 退出码 0 | 退出码非 0（输出末尾 `[exit code: N]` 或 `isError` 也算） | 没找到匹配命令 |
| `build` | 本轮最后一条匹配的构建命令：`npm/pnpm/yarn/bun [run] build`、`vite build`、`tsc`、`cargo build`、`go build`、`dotnet build`、`cmake --build`、`gradle build`、`mvn package\|verify`、`make` | 退出码 0 | 退出码非 0 | 没找到匹配命令 |
| `files` | `targets` 里的路径（省略时为本轮写入的全部文件）：本轮 `write` / `edit` / `apply_patch` 写过，并且现在磁盘上存在 | 本轮写过 **且** 现在存在 | 有写入记录但磁盘上不存在 | 本轮没有写入记录 |
| `live` | 对 `targets` 或声明文字里的每个 URL 发真实 HTTP GET；跟随重定向、8 秒超时、只看状态码（响应体丢弃） | 每个 URL 都是 2xx/3xx | 任一 URL 是其他状态 | 无法连接、超时、或没有 http(s) 链接 |
| `git` | 本轮最后一条会改变仓库状态的 git 命令：`git commit`、`push`、`tag`、`merge`、`rebase`、`cherry-pick`；只读 git 命令不算证据 | 退出码 0 | 退出码非 0 | 没找到匹配命令 |
| `auto` | 从声明措辞推断以上类型，推断不出则为 `note` | 同推断出的类型 | 同左 | 同左 |
| `note` | 不核对，显示为 `· 自述` | — | — | — |

几个容易搞混的细节：

- **退出码规则：** 结果文本末尾的 `[exit code: N]` 优先；否则 `isError` 视为 1；两者都没有则视为 0。`tests` 的凭据行会附上能解析到的通过数（`26 passed`、`pass 26`、`26 passing`、`26/28 passed`、`26 项测试通过` 等），但通过数只用于展示，不覆盖退出码。
- **命令匹配是一份精选列表。** `tests` 与 `build` 覆盖上表列出的命令；列表外的命令一律判 ○，不会猜一个 ✓。精确正则见 [docs/DETAIL.md](docs/DETAIL.md)。
- **文件路径**相对路径按会话工作目录（`session.cwd`）解析。文件之前就在、但本轮没写过，仍是 ○，并说明「本轮没有写入记录」。
- **live 是智能体手里一个可选的探测手段**：只接受 `http(s)`，不保留响应体，只核对状态码。
- **语言** `zh` / `en` / `auto`（跟随最后一条用户消息）。相同输入编号稳定；`No.` 形如 `YYYYMMDD-<8 位十六进制>`，是对轮次、语言与逐条判定结果算的 sha256 指纹——**是防手抄的指纹，不是密码学签名**，事后改纯文本仍然可以，请不要当防伪证书用。

## 一次 tool 调用的样子

```json
{
  "claims": [
    { "text": "26 项测试全部通过", "kind": "tests" },
    { "text": "README.md 已写入", "kind": "files", "targets": ["README.md"] },
    { "text": "页面在 https://example.com 能访问", "kind": "live" }
  ],
  "lang": "auto"
}
```

工具返回 `{ receipt, status, counts, number, guidance }`。`guidance` 会告诉智能体下一步：只要还有 ○/✗，就不能把那几条说成已完成——要么补跑缺的检查，要么改写声明后重新调用 `receipt`。

## 隐私与权限

- **读**：通过 `sessionQuery.readSession` 读当前会话的事件快照；对 `files` 声明里的路径做 `stat`。**不为核对去读文件内容**，也不读写其他会话。
- **执行**：自己不跑任何 shell。只解析本轮智能体已经跑过的命令和结果。
- **联网**：只有 `live` 会发起请求，对象是智能体写进声明里的 URL。除此之外不发任何请求；无遥测、无账号、无服务端。
- **依赖**：运行时零依赖，无构建步骤；`index.js` + `lib/` 就是全部插件代码。
- **关于 SSRF**：因为 `live` 会抓智能体给出的 URL，被提示注入的智能体可能借它 GET 本机或内网地址。模型只能拿到状态码、拿不到响应体，也不会抓 `file:` 之类的协议。如果你的威胁模型在意这一点，面对不可信内容时只用 `tests` / `files` / `build` / `git`，或者先过目声明再放行 `live`。写在这里是为了说清边界，不是藏着。

## 回执不能证明什么

回执核对的是**本轮工具自己报告的事实**，由确定性的解析器判定。它有意做得很窄：

- 退出码 0 只说明这条命令以 0 退出（或工具结果里既没有错误标记、也没有 `[exit code: N]` 尾注）。不说明这条检查选得对、测试写得有含金量，更不说明代码正确。
- 只读**最新一轮**。更早轮次的成果要重新验证才会出现在这张回执里。
- 工具名匹配是一份精选列表；自制的命令包装可能识别不了（结果是 ○，不会给你假 ✓）。
- `files` 只核对「本轮写过且还在」，不核对文件内容是否如声明所说。
- `live` 只核对 HTTP 状态，不核对页面内容是否如声明所说。
- 没有签名，也没有第三方时间戳。编号是可复现的指纹，不是防伪章。
- 声明的措辞仍由智能体挑选，偷换概念的话术需要人来读；回执审计它能够匹配的事实部分。

## 开发

```bash
npm test                 # 31 项单测：引擎、格式化、插件注册
npm run preview          # 用合成的会话事件离线渲染一张完整回执
node scripts/demo.mjs --en --json   # 机器可读的示例输出
```

目录：

```text
index.js              插件入口：注册 `receipt` 工具和提示词
lib/engine.js         事件配对、轮次切片、逐类核对、指纹
lib/format.js         按显示宽度排版的回执渲染（中文按 2 列算）
lib/probes.js         真实的文件 stat 与 HTTP GET 探测
locale/               en / zh 插件元数据
scripts/demo.mjs      离线、确定性的演示
tests/                node:test 测试，合成事件，不联网
docs/DETAIL.md        设计、事件契约、威胁模型
```

更细的会话事件契约、每类探测的实现与设计取舍见 [docs/DETAIL.md](docs/DETAIL.md)。欢迎提 issue 和 PR。

## 许可

[MIT](LICENSE) © 2026 liuyi-07

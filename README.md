# UnipusAI-Helper · 言溪学习辅助版（非官方）

[![License: AGPL v3 or later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg)](LICENSE)

> [!IMPORTANT]
> 本项目是基于 [YSJohnson/UnipusAI-Helper](https://github.com/YSJohnson/UnipusAI-Helper) 的**非官方言溪适配版**，不是原作者官方产品，也不代表原作者认可或维护本改版。
>
> **项目定位：学习辅助，不是刷题工具。** 它用于课程任务管理、学习时长规划、答案核对、知识点复习和学习过程记录，不以批量刷题、应试刷分或考试作弊为目的。请遵守所在学校、课程教师和 U 校园平台的规则，独立完成考试与需要独立完成的作业。

## 版本与来源

- 当前版本：`1.0.0-yanxi.2`
- 本 Fork 维护者：`D89-sek`
- 上游基线：`YSJohnson/UnipusAI-Helper`，提交 `33fd650`（2026-12-17）
- 许可证：`GNU Affero General Public License v3.0 or later`
- 修改说明：[NOTICE.md](https://github.com/D89-sek/UnipusAI-Helper-Yanxi/blob/main/NOTICE.md)

## 主要内容

- **言溪题库辅助查询与自动兜底**：选择题、判断题、填空题等文本题可调用 `POST https://tk.enncy.cn/query`，使用 `/info` 验证 Token；支持题干、选项、题型、缓存，以及可选的图片题多模态查询。官方答案未命中后先查言溪，言溪未找到或返回业务失败时，同一道题会并入原 LLM 请求兜底。
- **保留原 AI 配置**：口语、听力、视频等题库覆盖不足的任务继续使用原有大模型、语音识别 STT 和语音合成 TTS 配置，不会被言溪查询替代。
- **原工作台与任务管理**：课程目录扫描、任务查看与选择、日志、配置导入导出、页面结构诊断等。
- **新老页面适配**：覆盖 `u.unipus.cn`、`uai.unipus.cn`、`ucloud.unipus.cn` 及相关课程播放器域名。
- **本地凭据**：Yanxi Token、模型 API Key 等只保存在用户自己的脚本管理器本地存储中，仓库不包含任何真实凭据。

## 安装

1. 在 Edge / Chrome 安装并启用 [Tampermonkey（篡改猴）](https://www.tampermonkey.net/) 或脚本猫。
2. 确认扩展详情页已允许运行用户脚本。
3. 打开本项目的 [Releases](https://github.com/D89-sek/UnipusAI-Helper-Yanxi/releases)，安装最新的 `unipus-ai-helper.user.js`。
4. 登录 U 校园后进入课程页面；如果看不到悬浮工作台，可通过 Tampermonkey 菜单选择 **“显示 / 隐藏 U校园 AI 工作台”**。
5. 在设置页填写自己的言溪 Token 并测试连接。口语、听力等内容如需 AI/STT/TTS，再按需配置原有模型接口；默认 TTS 为关闭状态。

> 本 Fork 的 `@updateURL`、`@downloadURL` 和源码链接均指向本仓库，不会自动覆盖为上游原版。

## 从源码构建

```powershell
cd userscript
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
npm test
```

构建产物输出到仓库根目录的 `dist/`。完整源码位于 `userscript/src/`，可读版构建产物为 `dist/unipus-ai-helper.readable.user.js`。

## 使用边界

- 本项目不是“刷题/刷课”产品，不提供考试作弊能力，也不应被用于伪造学习记录。
- 自动提交、学习时长等功能应仅在你确认符合学校和平台要求时使用。
- 第三方接口可能产生费用：言溪查询消耗言溪账户次数；OpenAI/自定义 LLM、STT、TTS 是否收费取决于对应服务商。
- 第三方接口的可用性、计费与使用条款由对应服务提供方决定。

## 许可、致谢与修改声明

本项目依据 **AGPL-3.0-or-later** 发布。原项目版权归 YSJohnson 及上游贡献者所有；言溪适配修改由 D89-sek 维护。衍生产品必须继续遵守 AGPL，保留原作者署名和许可证，并向用户提供完整对应源码。

详见 [LICENSE](https://github.com/D89-sek/UnipusAI-Helper-Yanxi/blob/main/LICENSE) 与 [NOTICE.md](https://github.com/D89-sek/UnipusAI-Helper-Yanxi/blob/main/NOTICE.md)。

## 免责声明

本项目按“现状”提供，不附带任何明示或暗示担保。使用第三方自动化或学习辅助工具可能违反平台规则并带来账号风险；使用者应自行评估并承担相应责任。本项目不鼓励任何违反学校纪律、考试规则或平台服务条款的行为。

# 来源、修改与许可声明

## 上游项目

- 项目：`YSJohnson/UnipusAI-Helper`
- 仓库：https://github.com/YSJohnson/UnipusAI-Helper
- 本 Fork 采用的上游基线：提交 `33fd650`（2026-12-17）
- 上游许可证：GNU Affero General Public License v3.0 or later

上游项目的著作权归 YSJohnson 及上游贡献者所有。本仓库保留上游 Git 提交历史、原始 `LICENSE`、版权与许可声明，以及必要的第三方依赖许可信息。

## 本 Fork

- 维护者：D89-sek（GitHub）
- 仓库：https://github.com/D89-sek/UnipusAI-Helper-Yanxi
- 性质：基于上游代码的非官方改版，与原作者不存在隶属、雇佣、认证或背书关系。

## 主要修改（2026-12-17 至 2026-12-18）

1. 新增言溪题库查询模块，支持 `/query`、`/info`、题干/选项/题型、缓存、Token 验证及可选图片题查询。
2. 在保留原大模型、STT、TTS 设置和调用逻辑的基础上，为文本类题目接入言溪辅助查询。
3. 扩展配置项、工作台设置、日志脱敏和测试。
4. 更新 Fork 的脚本署名、源码主页和支持地址；自动更新地址仅指向本 Fork 的 Release。
5. 调整项目说明，明确其非官方性质和“学习辅助，不是刷题工具”的定位。
6. 移除上游的 GitHub Pages 部署工作流，避免发布与本 Fork 状态不一致的站点。
7. 2026-12-18：为普通选择、判断、填空等题库型题增加“官方答案 → 言溪题库 → 原 LLM”三级回退；言溪未命中时不再直接中止，口语、听力、视频等仍保持原 LLM、STT、TTS 路由。

## 许可

本改版整体按 **AGPL-3.0-or-later** 分发。任何再分发或修改版都应：

- 保留原作者版权、许可和修改声明；
- 继续按 AGPL-3.0-or-later 提供完整对应源码；
- 明确标注修改内容与日期；
- 不得暗示原作者为本 Fork 背书。

完整条款见根目录 `LICENSE`。

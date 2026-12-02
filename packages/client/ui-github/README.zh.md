---
description: "GitHub 授权设置页、仓库浏览与克隆面板、分支推送与打标面板、Release 发布面板及对话工具卡片。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-github

[English](README.md) | 中文

## 概述

`dsh-client-ui-github` 为 `@deepseek-ai/dsh-github-account` 提供 Web 与 Desktop 图形界面：在设置中提供 Device Flow 与 PAT 授权入口，在侧边栏提供“仓库 / 推送代码 / 发布更新”主工作面板，并为 `github_clone_repo`、`github_push`、`github_create_release` 注册内联工具卡片。

## 模型体验

无。本包仅在浏览器侧渲染脱敏宿主状态与已持久化的工具结果元数据，不改变模型上下文。

### KV Cache 影响

无。

## 已知限制与待办工作

- **Release 本地构建产物路径**——当前发布弹窗通过输入本地绝对文件路径附带上传资产，后续可扩展多文件选择器。

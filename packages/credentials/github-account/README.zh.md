---
description: "宿主侧 GitHub OAuth Device Flow 与 PAT 账号服务，提供仓库查看、受控推送与克隆、Release 发布及动态模型工具。"
kind: "package-reference"
---

# @deepseek-ai/dsh-github-account

[English](README.md) | 中文

## 概述

`dsh-github-account` 通过 `ctx.credentials` 与 `ctx.authorization` 管理 GitHub 登录凭据，经由 Typert Remote（`remote.githubAccount`）向前端暴露脱敏账号状态和仓库/推送/发布操作，并在已登录 GitHub 时动态注册五个模型工具（`github_list_repos`、`github_repo_status`、`github_clone_repo`、`github_push`、`github_create_release`）。

## 使用本包

在凭据提供方之后挂载 `@deepseek-ai/dsh-github-account`。Device Flow 使用配置的公开 `oauthClientId`，同时支持 Personal Access Token 登录。

```yaml
- id: github-account
  name: '@deepseek-ai/dsh-github-account'
  inject: [credentials]
  config:
    host: github.com
    apiBaseUrl: https://api.github.com
    oauthClientId: !!js process.env.DSH_GITHUB_CLIENT_ID || 'Ov23liUHz74sDO6YA2XV'
```

访问令牌始终仅保留在宿主进程中，绝不下发到浏览器；执行 `git clone`、`git push` 与推送标签前会严格核对远端主机名与 `config.host` 一致，并通过一次性临时 `GIT_ASKPASS` 助手注入凭据并在结束后立即删除。

授权记录使用 `github-account/host-<hex>` 作为键名，其中 `<hex>` 是规范化主机名的 UTF-8 十六进制编码。点号、连字符和端口保持区分，所有键名均符合凭据存储的标识符规则。已有直接使用主机名的记录需要在启动前完成[凭据键迁移](../../../docs/upgrade-guide/v0.2.2-rc.3/github-credential-keys/guide.zh.md)。

## 模型体验

未登录 GitHub 时，本包不添加任何工具或系统提示词。登录成功后动态注册十个 GitHub 工具（`github_list_repos`、`github_repo_status`、`github_clone_repo`、`github_push`、`github_create_release`、`github_list_workflows`、`github_dispatch_workflow`、`github_list_workflow_runs`、`github_get_workflow_run`、`github_download_artifact`），并在 `WORKING_DIRECTORY` 之后追加简短能力说明与外部写操作防误重试提示。

### KV Cache 影响

登录或退出会改变当前工具 schema 列表与系统提示词；稳定登录态下不破坏缓存前缀。

## 已知限制与待办工作

- **写操作不自动重试**——`git push`、打标推送、创建 Release 与上传资产遇到超时或连接中断时返回 `unknown`，需要用户先到 GitHub 核对现状再决定是否重试。
- **不包含远端令牌吊销**——退出登录只删除本地 `ctx.credentials` 记录；如需彻底吊销授权，请在 GitHub 账号设置中移除应用授权。

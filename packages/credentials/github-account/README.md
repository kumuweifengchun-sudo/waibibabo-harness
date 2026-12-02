---
description: "Host-side GitHub OAuth Device Flow and PAT account service with repository browsing, authenticated Git push/clone, release publishing, and dynamic model tools."
kind: "package-reference"
---

# @deepseek-ai/dsh-github-account

English | [中文](README.zh.md)

## Overview

`dsh-github-account` manages GitHub credentials through `ctx.credentials` and `ctx.authorization`, exposes sanitized account snapshots and GitHub operations over Typert Remote (`remote.githubAccount`), and dynamically registers model tools (`github_list_repos`, `github_repo_status`, `github_clone_repo`, `github_push`, `github_create_release`) while a GitHub account is signed in.

## Use this package

Mount `@deepseek-ai/dsh-github-account` after a credentials provider. Device Flow uses the configured public `oauthClientId`; Personal Access Tokens work as a fallback without an OAuth Client ID.

```yaml
- id: github-account
  name: '@deepseek-ai/dsh-github-account'
  inject: [credentials]
  config:
    host: github.com
    apiBaseUrl: https://api.github.com
    oauthClientId: !!js process.env.DSH_GITHUB_CLIENT_ID || 'Ov23liUHz74sDO6YA2XV'
```

Access tokens remain strictly inside the Host process and are injected into single `git clone`, `git push`, and `git tag` invocations via an ephemeral `GIT_ASKPASS` helper after validating that the target remote matches `config.host`.

Grants use `github-account/host-<hex>` record keys, where `<hex>` is the normalized host's UTF-8 hexadecimal encoding. Dots, hyphens, and ports remain distinct, and every key satisfies the credentials store's identifier grammar. Existing hostname-based records require the [credential-key migration](../../../docs/upgrade-guide/v0.2.2-rc.3/github-credential-keys/guide.md) before startup.

## Model experience

While signed out, this package adds no tools or system-prompt text. Once signed in, it registers ten tools (`github_list_repos`, `github_repo_status`, `github_clone_repo`, `github_push`, `github_create_release`, `github_list_workflows`, `github_dispatch_workflow`, `github_list_workflow_runs`, `github_get_workflow_run`, `github_download_artifact`) and appends a two-line capability note under `WORKING_DIRECTORY`.

### KV Cache impact

Signing in or out changes the active tool schema list and system-prompt context; steady-state requests preserve the cached prefix.

## Known limitations and deferred work

- **No automatic retry on write operations** — `git push`, tag creation, release creation, and release asset upload report `unknown` on timeout or interrupted transport so callers verify on GitHub before retrying.
- **No server-side token revocation** — signing out deletes the local credential record from `ctx.credentials`; users revoke OAuth grants from GitHub account settings when needed.

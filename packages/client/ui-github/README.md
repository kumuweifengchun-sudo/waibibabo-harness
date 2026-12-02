---
description: "Browser settings section, sidebar panel, and chat tool views for GitHub authorization, repository cloning, branch pushing, and release publishing."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-github

English | [中文](README.zh.md)

## Overview

`dsh-client-ui-github` provides the Web and Desktop UI for `@deepseek-ai/dsh-github-account`: a Settings section for Device Flow / PAT authorization, a Sidebar panel with Repositories, Push, and Releases tabs, and inline chat tool cards for `github_clone_repo`, `github_push`, and `github_create_release`.

## Model experience

None. This package renders browser UI from sanitized Host snapshots and persisted tool-result metadata; it adds no model context.

### KV Cache impact

None.

## Known limitations and deferred work

- **Local release asset paths** — asset uploads currently accept explicit host file paths; a dedicated multi-file picker can be added later.

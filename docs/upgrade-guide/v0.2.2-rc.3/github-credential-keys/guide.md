---
kind: upgrade-guide
description: "GitHub credential keys encode hostnames so saved grants remain readable across restarts."
---

# GitHub credential record keys

English | [中文](guide.zh.md)

## Change

GitHub grants use `github-account/host-<hex>`, with the normalized host encoded as UTF-8 hexadecimal. Earlier builds, including WSS 0.1.3, wrote hostname keys such as `github-account/github.com`. Dots and ports violate the credential-key grammar, causing the entire credentials provider to fail on restart; other accounts and their model adapters then become unavailable. Existing grant payloads remain unchanged. The file writer also rejects invalid keys before saving them.

## Migration

1. Quit all Harness processes using the affected home and back up `.credentials.yaml` there. WSS defaults to `~/.waibibabo`; other profiles use `$DSH_HOME` or `~/.dsh`.
2. Under `records:`, rename `github-account/github.com` to `github-account/host-6769746875622e636f6d`. Preserve its entire value and every other entry. For another host, encode the lowercase hostname, including any port, as UTF-8 hexadecimal and prefix it with `github-account/host-`. If the destination key already exists, retain both records in the backup and resolve which grant to keep before editing.
3. Install the corrected build and restart. Verify that the GitHub account is signed in and other account/model lists load. Builds that still write hostname keys can recreate the failure when GitHub is authorized again.

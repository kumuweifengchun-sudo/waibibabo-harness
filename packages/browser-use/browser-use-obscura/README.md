---
description: "Built-in lightweight AI browser provider running isolated `obscura mcp` processes per live Session."
kind: "package-reference"
---

# @deepseek-ai/dsh-browser-use-obscura

English | [中文](README.zh.md)

## Summary

Exposes web navigation, compact snapshots, page interaction, structured extraction, and screenshots through the bundled Obscura headless browser MCP server (`obscura mcp`) without requiring Chromium. Shipped as an optional bundle switched off by default so WSS users can enable or disable AI browsing and configure proxy and safety options directly on the Plugins page.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model experience](#model-experience)
- [Known limitations and deferred work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

In WSS Desktop, open **Plugins** in the sidebar and toggle **AI browser** on to use the bundled Obscura binary. Open the bundle card to configure proxy mode (system proxy, direct, or custom proxy URL), local/private-network access, and stealth mode.

The executable resolves in priority order: `config.executablePath`, `DSH_OBSCURA_EXECUTABLE`, `$DSH_PRIMARY_RUNTIME/dependencies/obscura/obscura(.exe)`, and `PATH`.

| Field | Default | Meaning |
|---|---|---|
| `proxyMode` | `'system'` | `'system'` reads Windows/macOS system proxy settings with env fallback; `'direct'` bypasses all proxies; `'custom'` uses `proxy` (live-editable) |
| `proxy` | `''` | Explicit `http://`, `https://`, or `socks5://` proxy URL used when `proxyMode` is `'custom'` (live-editable) |
| `allowPrivateNetwork` | `false` | Passes `--allow-private-network` to allow loopback and private-network targets (live-editable) |
| `stealth` | `false` | Passes `--stealth` for anti-fingerprinting and tracker blocking (live-editable) |
| `executablePath` | Auto-resolved | Explicit path to `obscura` / `obscura.exe` |
| `userAgent` | — | Passes `--user-agent` to override the request User-Agent |
| `fontDirs` | — | Repeats `--font-dir` for screenshot and PDF font loading |
| `toolCallTimeoutMs` | MCP default | Per-tool-call timeout in milliseconds |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The Host half reserves `ctx.browserUse.register('obscura')` and reads live `Volatile` settings for each newly created Agent (probing OS system proxy settings when `proxyMode` is `'system'`) before spawning a scoped `dsh-mcp-client` stdio `obscura mcp` process. The Client half registers its form in `plugins.bundle.config` over `ctx.configForms` so saved edits persist to the profile patch and apply to subsequent Sessions.

-----

<a id="model-experience"></a>
## Model experience

### Browser tools and screenshots

#### What the model sees

When enabled, newly created or resumed Sessions receive `mcp__obscura__browser_*` tools for navigation, snapshots, Markdown conversion, interaction, tabs, cookies/storage, JavaScript evaluation, network/console diagnostics, PNG screenshots, and PDF export. When disabled, no tools or prompt sections are added.

#### Token effect

Adds the Obscura MCP tool catalog while enabled; `browser_snapshot` defaults to a 4,000-character budget to keep page reads compact.

#### KV cache effect

Tool schemas stay stable within a Session; toggling the bundle or saving settings affects only subsequent Session activations.

-----

<a id="known-limitations-and-deferred-work"></a>
## Known limitations and deferred work

- Obscura is an independent Rust/V8 engine rather than Chromium; complex WebGL, media playback, or strict anti-bot challenges may differ from desktop Chrome.
- Toggling the bundle or saving settings applies to newly created or resumed Sessions and does not adopt already live Sessions.
- System proxy discovery reads static HTTP/HTTPS/SOCKS proxy settings on Windows and macOS (PAC auto-configuration scripts are not evaluated) and falls back to proxy environment variables or direct connection.
- Screenshot rendering does not auto-scan OS font directories; configure `fontDirs` when specific glyphs are needed in rendered screenshots.

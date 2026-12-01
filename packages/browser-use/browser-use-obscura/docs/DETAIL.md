Provides AI agents with web navigation, interaction, structured extraction, screenshots, and PDF export using the built-in lightweight **Obscura** headless browser without requiring Chrome or Chromium.

### Capabilities

- **Lightweight isolation**: Spawns one isolated `obscura mcp` process per active Session so cookies and pages persist across turns and clean up automatically when the Session ends or the plugin is disabled.
- **Token-efficient inspection**: Exposes compact snapshots (`browser_snapshot`), Markdown conversion (`browser_markdown`), link/form discovery, and structured extraction.
- **Built-in proxy support**: Follows Windows/macOS system proxy settings and proxy environment variables by default, or lets you switch to direct connection or a custom `http://`, `https://`, or `socks5://` proxy below.
- **Full page automation**: Supports navigation, click/fill/type/key/scroll actions, tabs, JavaScript evaluation, network/console inspection, screenshots, and PDF output.
- **Safe defaults**: Blocks loopback and private-network targets by default; toggle local-network access or stealth mode directly below when needed.

### Notes

- Toggling the plugin or saving settings applies to newly created or resumed Sessions without disrupting already active Sessions.
- WSS Desktop bundles the platform-matched Obscura runtime automatically; switch the plugin on to start using it immediately.

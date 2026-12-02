---
kind: upgrade-guide
description: "GitHub 凭据键对主机名编码，确保已保存的授权在重启后仍可读取。"
---

# GitHub 凭据记录键

[English](guide.md) | 中文

## 变更

GitHub 授权记录使用 `github-account/host-<hex>`，其中规范化主机名按 UTF-8 十六进制编码。包括 WSS 0.1.3 在内的早期构建直接写入 `github-account/github.com` 等主机名键。点号和端口不符合凭据键规则，会导致整个凭据提供方在重启时加载失败，其他账号和模型适配器也随之不可用。已有授权的内容保持不变。文件写入器也会在保存前拒绝非法键名。

## 迁移

1. 退出所有使用受影响主目录的 Harness 进程，并备份其中的 `.credentials.yaml`。WSS 默认使用 `~/.waibibabo`，其他配置使用 `$DSH_HOME` 或 `~/.dsh`。
2. 在 `records:` 下将 `github-account/github.com` 重命名为 `github-account/host-6769746875622e636f6d`，完整保留该条目的值和其他所有条目。其他主机请将小写主机名及端口一起转成 UTF-8 十六进制编码，并加上 `github-account/host-` 前缀。如果目标键已经存在，请在备份中保留两条记录，确认要保留哪份授权后再编辑。
3. 安装修正后的构建并重启，确认 GitHub 账号仍已登录，其他账号和模型列表正常加载。仍使用旧主机名键的构建在再次授权 GitHub 时可能重新触发故障。

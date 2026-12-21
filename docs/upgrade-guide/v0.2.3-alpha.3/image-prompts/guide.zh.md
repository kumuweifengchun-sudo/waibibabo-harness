---
kind: upgrade-guide
description: 声明为纯文本的模型现在也会收到保留的图片，LLM 包移除了纯文本图片转换函数。
---

# 纯文本路由上的图片提示词

[English](guide.md) | 中文

## 变更

会话和子代理提示词现在都可附带图片，不受模型声明的输入类型限制。附件存储支持图片且纯文本路由可解析时，ACP 也会公布图片提示词能力。DeepSeek 和 pi-ai 会发送保留的图片，包括之前轮次中的图片。提供方若不接受图片，请求可能失败。

## 迁移

1. 如果会话包含图片，请选择接受图片的端点，或新建不带图片的会话。
2. 移除从 `@deepseek-ai/dsh-llm` 导入的 `projectImagesForTextModel` 和 `textOnlyImageText`。将原始消息内容传给适配器。已记录的图片省略决策仍使用 `projectOffloadedImages`。
3. 移除提示词提交时对 `MODEL_DOES_NOT_SUPPORT_IMAGES` 的处理。在目录只声明文本输入的模型上发送一张 PNG，确认适配器收到图片内容块。

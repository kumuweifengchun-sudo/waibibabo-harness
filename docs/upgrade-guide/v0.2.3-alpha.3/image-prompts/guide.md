---
kind: upgrade-guide
description: Models marked as text-only now receive retained images, and the LLM package removes its text-only image helpers.
---

# Image prompts on text-only routes

English | [中文](guide.zh.md)

## Change

Session and subagent prompts now accept images regardless of the model's declared input types. ACP also advertises image prompts for resolvable text-only routes with a compatible attachment store. DeepSeek and pi-ai send retained images, including those in earlier turns. Providers that reject images can fail these requests.

## Migration

1. If a conversation contains images, select an endpoint that accepts them or start a new conversation without images.
2. Remove imports of `projectImagesForTextModel` and `textOnlyImageText` from `@deepseek-ai/dsh-llm`. Pass the original message content to the adapter. Keep `projectOffloadedImages` for logged offload decisions.
3. Remove prompt handling for `MODEL_DOES_NOT_SUPPORT_IMAGES`. Verify that a prompt with a PNG reaches the adapter as an image block even when the catalog lists only text.

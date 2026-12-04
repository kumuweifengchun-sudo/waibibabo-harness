# Apple HIG materials, spring motion and 60/120Hz performance

Apply within the [UI development loop](../SKILL.md#required-review-loop). Every visual, material or motion change must reinforce spatial hierarchy and tactile responsiveness without degrading 60/120Hz frame pacing or live streaming throughput.

## Applicability and migration discipline

These rules govern newly created UI, touched components, and explicitly scoped theme or primitive upgrades. Untouched existing screens do not automatically conform and must not be bulk-restyled during unrelated feature work.

[`ui-theme`](../../../../packages/client/ui-theme/README.md), [Web styling](../../../../docs/web-styling.md#component-rules), and the [radius standard](../../../../docs/ui-radius.md) own shared `--dsw-*` tokens and stylesheet specs. Feature stylesheets consume `--dsw-alias-*` tokens and never hardcode colors, override `--dsw-menu-surface-fill` or `--dsw-menu-backdrop-filter`, or pair neutral borders with elevation shadows. When an authorized design change updates palette layering, blur tokens or motion curves globally, update `ui-theme/src/styles/`, its stylesheet specs, and paired documentation in the same change.

## Apple HIG foundation: clarity, deference and depth

- **Clarity:** prioritize crisp text legibility and unmistakable control roles in both light and dark themes. Keep the system-first font stacks (`-apple-system`, `BlinkMacSystemFont`, `SF Mono`, `PingFang SC`) and feature font weights `≤500`; express hierarchy through type size, `primary`/`secondary`/`tertiary` label contrast, and [spatial grouping](spacing.md) rather than bold labels or decorative chrome.
- **Deference:** keep structural chrome quiet so conversation transcripts, code diffs, and user inputs command attention. Neutral dividers and flat containers use `0.5px` DPR-aware hairlines (`--dsh-hairline-width`); elevated surfaces set `border: 0` and rely on the `0.5px` first-layer hairline inside `--dsw-elevation-panel`, `--dsw-elevation-prominent`, or `--dsw-elevation-soft`. Reserve saturated fills for primary actions, active switches, and semantic status indicators.
- **Depth:** communicate elevation through stepped tonal contrast (canvas background → inset grouped cards → floating overlays) paired with concentric superellipse geometry (`superellipse(1.5)`, with `corner-shape: round` on circles and pills) and restrained translucency over scrolling content. Prefer clean inset card groups (macOS System Settings style) over nested bordered boxes.

## Layered surfaces and translucent material budget

Real-time Gaussian blur (`backdrop-filter`) copies and convolves offscreen GPU textures every frame that underlying pixels move. Unbounded blur layers cause severe overdraw on Retina and 4K displays.

- **Separate static groups from floating chrome:** repeated list rows, settings cards, message bubbles, and code/tool blocks must use solid or alpha-tinted semantic fills (`--dsw-alias-bg-layer-*`, `--dsw-alias-settings-card-fill`, `--dsw-alias-card-fill`) with `0.5px` hairlines and zero `backdrop-filter`.
- **Cap concurrent live blur at three layers:** reserve `backdrop-filter` (`var(--dsw-menu-backdrop-filter)`) for surfaces that genuinely float across scrolling content—top navigation chrome, the docked or floating composer, and open `MenuSurface` menus, popovers, or hover cards. Keep at most three live-blurred surfaces visible simultaneously in one viewport.
- **Isolate the material layer:** place `backdrop-filter` and translucent background fills on a dedicated `z-index: -1` child or pseudo-element inside an `isolation: isolate` container, following [`MenuSurface.module.css`](../../../../packages/client/ui-primitives/src/client/MenuSurface.module.css). Never animate `opacity` on an ancestor of a `backdrop-filter` element or transition `backdrop-filter` itself; animate foreground children and release temporary compositing layers once entry settles so nested submenus can blur underlying content.
- **Portal fixed descendants out of transformed layers:** persistent composited containers that set `will-change: transform` (such as the sticky composer seat in [`ConversationRoot.module.css`](../../../../packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css)) establish a fixed-position containing block. Portal every descendant menu, tooltip, and popover to `document.body` so overlays escape clipping and stacking traps.

## Two-track spring motion system

Do not add third-party JavaScript animation libraries. Drive motion through two zero-dependency tracks matched to interaction modality:

| Track | Target interactions | Mechanism and curve | Why |
|---|---|---|---|
| Track 1: Compositor CSS motion (~90%) | Button press feedback, hover/focus fades, `Switch` thumb, `SegmentedControl` / `SegmentedTabs` indicator, anchored `Menu`, `Popover`, `Modal`, `Toast` | CSS `transition` / `@keyframes` on `transform` and `opacity` using responsive damping (`cubic-bezier(0.22, 1, 0.36, 1)`) for non-overshooting fades/panels, or CSS `linear(...)` spring curves (≤3% overshoot) for tactile indicators and anchored popups | Runs entirely on the browser compositor thread at 60/120Hz even while the main thread parses or highlights code |
| Track 2: Velocity-carrying physics springs (~10%) | Pointer-driven drag, rubber-band edge resistance, flick release, interruptible floating panes or drawers | Pure semi-implicit Euler integration ([`spring.ts`](../../../../packages/client/ui-dockkit/src/client/engine/spring.ts), fixed `1/480s` substep) + `transform` or Web Animations API (`element.animate`), seeded from sampled drawn travel ([`FloatLayer.tsx`](../../../../packages/client/ui-dockkit/src/client/components/FloatLayer.tsx)) | Preserves gesture release velocity, stays frame-rate-independent across 60Hz and 120Hz displays, and lets a pointer press catch a moving panel in place without a jump |

Apply these motion details consistently:

- **Immediate initial response:** Apple-style motion starts with high initial velocity and settles gently; avoid slow `ease-in` starts on user-initiated actions.
- **Anchor-aware origin:** scale menus and popovers subtly (`0.96 -> 1`) from the `transform-origin` matching their trigger side rather than scaling from an unrelated corner or sliding across large distances.
- **Asymmetric enter/exit durations:** make dismissal faster than entry (for example, 100–140ms exit with `ease-in` or fast damping versus 160–220ms entry) so closing an overlay never delays subsequent input.
- **Subtle tactile press:** interactive buttons and pills may apply a restrained press transform (`scale(0.97)` to `scale(0.985)`) only when doing so preserves hit bounds, neighboring layout, and focus-ring alignment.

## 60/120Hz rendering and streaming guardrails

- **Compositor-only animated properties:** animate `transform` and `opacity` only. Never transition `width`, `height`, `min-height`, `top`, `left`, `right`, `bottom`, `padding`, `margin`, `border-radius`, `box-shadow`, or `backdrop-filter`.
- **Zero-measurement indicator positioning:** compute equal-segment indicator offsets in CSS from custom properties (as [`SegmentedControl.module.css`](../../../../packages/client/ui-primitives/src/client/SegmentedControl.module.css) does with `--dsh-segment-count` and `--dsh-segment-index`) instead of synchronous DOM measurements.
- **Viewport-bounded list motion:** use [`AnimatedRows.tsx`](../../../../packages/client/ui-primitives/src/client/AnimatedRows.tsx) for keyed list insertions, removals, and reorders so WAAPI transforms run only on rows intersecting the visible viewport while exiting clones stay confined inside a `contain: strict; overflow: clip` overlay.
- **Single-clock disclosure and scroll sync:** when expanding or collapsing transcript items shifts scroll position, batch DOM reads before writes on one `requestAnimationFrame` clock ([`flow-motion.ts`](../../../../packages/client/ui-chat/src/client/chat/flow-motion.ts)) and strip temporary inline styles upon completion.
- **Protect live token streaming:** preserve [`notifier.ts`](../../../../packages/api/session-controller/src/client/sessions/notifier.ts) `markFrameDirty()` frame batching and [`ui-primitives`](../../../../packages/client/ui-primitives/README.md#streaming-markdown) incremental block/code-line freezing. Never attach per-chunk layout observers, unthrottled scroll listeners, or heavy multi-layer `box-shadow` declarations to streaming transcript nodes.
- **Mandatory reduced-motion parity:** every CSS transition, `@keyframes` animation, smooth scroll, WAAPI call, and JS spring loop must check `@media (prefers-reduced-motion: reduce)` (`window.matchMedia('(prefers-reduced-motion: reduce)')`). Under reduced motion, suppress spatial travel, scale bounce, and rubber-band return, settling immediately or using a brief opacity-only change while keeping focus restoration and state transitions intact. Keep `:hover` transitions gated behind `@media (hover: hover)`.

## Verification before handoff

1. Inspect affected surfaces in light and dark themes, including legibility over varied content behind translucent layers and any `[data-platform='darwin']` vibrancy styles.
2. Exercise rapid, interrupted interactions: toggle segments or switches mid-flight, dismiss menus/modals before entry finishes, and scroll or open menus while a session streams output.
3. Confirm keyboard focus rings, submenus, and tooltips remain unclipped around `overflow: hidden` contours and `will-change: transform` layers.
4. Enable `prefers-reduced-motion: reduce` and verify all spatial animations stop cleanly with no stuck inline transforms, missing end states, or lost focus. Consult [Case M1](../../../../docs/ui-design-review-cases.md#materials-motion) when evaluating tradeoffs between visual richness and rendering cost.

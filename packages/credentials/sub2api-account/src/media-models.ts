/** Output resolutions accepted by the gateway's H3 video billing table. */
export const videoResolutions = {
  'MiniMax-H3': ['768P', '2K'],
  'MiniMax-H3-Highspeed': ['480P', '768P'],
  'MiniMax-H3-Lite': ['480P', '768P'],
} as const

/** Identify dedicated H3 video models in a mixed catalog.
 * @param id - Public catalog ID.
 * @returns whether this is a known video-only model.
 */
export function isVideoModel(id: string): boolean {
  return /(?:^|[/:])minimax-h3(?:-highspeed|-lite)?$/iu.test(id)
}

/** Check a public model ID and any advertised endpoints for an H3-only route.
 * @param model - Member of the authorized group catalog.
 * @returns whether to offer the model in the video workspace.
 */
export function isVideoCatalogEntry(model: { id: string; supported_endpoints?: readonly string[] | undefined }): boolean {
  return isVideoModel(model.id) || Boolean(model.supported_endpoints?.length
    && model.supported_endpoints.every(endpoint => /^\/?v2\/(?:query\/)?video_generation\/?$/u.test(endpoint)))
}

/** List video sizes accepted for the model. A custom alias takes its limits from the gateway.
 * @param id - Gateway model ID or alias.
 * @returns selectable native H3 resolutions.
 */
export function resolutionsForVideo(id: string): readonly string[] {
  const name = id.split(/[/:]/u).at(-1)?.toLowerCase()
  return Object.entries(videoResolutions).find(([model]) => model.toLowerCase() === name)?.[1] ?? ['480P', '768P', '2K']
}

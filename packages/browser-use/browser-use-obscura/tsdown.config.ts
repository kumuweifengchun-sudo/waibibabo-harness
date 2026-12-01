/** Build the Host and browser entry points for the AI browser bundle. */
import { clientBundle } from '../../client/tsdown.client.ts'

export default clientBundle(import.meta.dirname, ['lib/types/index.js'], { hostPhase: true })

import { startRealStack } from './stack'

/** Starts the real stack once for the run; Playwright calls the returned function as the teardown. */
export default async function globalSetup() {
  return startRealStack()
}

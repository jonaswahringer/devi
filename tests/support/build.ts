/** The tests run against the built packages, because those are what gets published. */
import { build } from "../../scripts/build.ts";

// `test:consumers` builds once before it starts several test processes.
if (!process.env.DEVI_IS_BUILT) await build();

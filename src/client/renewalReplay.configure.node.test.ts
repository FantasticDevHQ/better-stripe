import { afterEach } from "vitest";
import { describeReplay, restoreProvider } from "./renewalReplayTestHelpers.js";

afterEach(restoreProvider);
describeReplay("configure");

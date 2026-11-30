import { configureSolPaperRunner } from "../paperRunner.js";

process.on("disconnect", () => process.exit(0));
configureSolPaperRunner(false);
await import("../agent.js");

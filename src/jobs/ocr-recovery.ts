import { inngest } from "@/lib/inngest/client";
import { getDb } from "@/lib/db/client";
import { recoverOcrDispatches } from "@/lib/ocr/recovery";

export const recoverOcrDispatchesJob = inngest.createFunction(
  { id: "ocr/recover-dispatch", triggers: [{ cron: "*/5 * * * *" }], retries: 3 },
  async ({ step }) => step.run("recover-ocr-dispatch", () => recoverOcrDispatches(getDb(), event => inngest.send(event))),
);

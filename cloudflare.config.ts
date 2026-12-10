import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "flat-flipbook",
    compatibilityDate: "2026-12-07",
    entrypoint: "worker/index.ts",
    domains: ["flatflipbook.thitichotk.com"],
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    },
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
        persist: true,
        invocationLogs: true,
      },
      traces: {
        enabled: true,
        headSamplingRate: 1,
        persist: true,
      },
    },
  },
});

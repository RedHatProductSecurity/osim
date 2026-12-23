import { z } from 'zod';

export const enum OsimRuntimeStatus {
  INIT,
  READY,
  ERROR,
};

export const OsimRuntime = z.object({
  env: z.string().default(''),
  backends: z.object({
    osidb: z.string(),
    osidbAuth: z.string().default('kerberos'),
    bugzilla: z.string(),
    jira: z.string(),
    errata: z.string(),
    jiraDisplay: z.string(),
    mitre: z.string(),
    aegisai: z.string().optional(),
    trackerAutomanager: z.string().optional(),
    bomq: z.string().optional(),
  }),
  osimVersion: z.object({
    rev: z.string(),
    tag: z.string(),
    timestamp: z.string(),
  }),
  telemetry: z.object({
    otlpEndpoint: z.union([
      z.url({ protocol: /^https?$/ }), z.literal('/proxy/otlp/v1/traces'), z.literal(''),
    ]).optional(),
    sampleRate: z.number().min(0).max(1).default(0.1),
  }).nullish(),
  error: z.string().default(''),
  readOnly: z.boolean().default(false),
  flags: z.record(z.string(), z.union([z.boolean(), z.string(), z.number()])).optional(),
});
export type OsimRuntimeType = z.infer<typeof OsimRuntime>;

export const OsidbHealthy = z.object({
  env: z.string(),
  revision: z.string(),
  version: z.string(),
});
export type OsidbHealthyType = z.infer<typeof OsidbHealthy>;

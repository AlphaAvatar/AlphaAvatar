/**
 * The Host management API, version 1, as the Host implements it
 * (avatar-host/alphaavatar/host/service/management, docs/cli/host.md).
 *
 * Each schema validates what a Host answers. Fields a Host adds later are dropped, not refused;
 * a missing field, a wrong type or an unknown value of a fixed set is a protocol mismatch.
 * Field names are the Host's own (snake_case): these are wire types.
 */
import { z } from "zod";

/** The management API version this App speaks; a Host reports its own in `/v1/host`. */
export const API_VERSION = 1;

const timestamp = z.string().min(1); // ISO 8601, as the Host writes it

/** What a paired device may do: `manage` (configuration, Avatar, operations) or `pair`. */
export const scopeSchema = z.enum(["manage", "pair"]);
export type Scope = z.infer<typeof scopeSchema>;

/** `GET /v1/host`: who the Host is, for anyone who reaches it. */
export const hostIdentitySchema = z.object({
  host_id: z.string().min(1),
  api: z.number().int(),
  version: z.string(),
  url: z.string().nullable(),
  tls: z.boolean(),
  fingerprint: z.string(),
  /** The SPKI pin of the certificate the Host serves itself (base64url SHA-256); null when it
   * serves none (on loopback, or behind a TLS proxy). */
  tls_spki: z.string().min(1).nullable(),
  pairing: z.object({ active: z.boolean() }),
});
export type HostIdentity = z.infer<typeof hostIdentitySchema>;

export const avatarStateSchema = z.enum(["stopped", "starting", "running", "stopping", "failed"]);
export type AvatarState = z.infer<typeof avatarStateSchema>;

/** Why a configuration did not load, as `config check --json` says it. */
const problemsSchema = z.object({
  type: z.string(),
  fields: z.array(z.string()).optional(),
  diagnostic: z.string().optional(),
  problems: z.array(z.unknown()).optional(),
  action: z.string().nullable().optional(),
});

const failureSchema = z.object({
  stage: z.string(),
  code: z.string(),
  message: z.string(),
  problems: problemsSchema.nullable().optional(),
});
export type AvatarFailure = z.infer<typeof failureSchema>;

/** The configuration a run loaded: a bundle (`file` null) or a file (`bundle` null). */
const configSourceSchema = z.object({
  bundle: z.string().nullable(),
  file: z.string().nullable(),
  default: z.boolean(),
});
export type ConfigSource = z.infer<typeof configSourceSchema>;

/** One start of the Avatar. Overrides are listed by key only: their values may be secret. */
export const avatarRunSchema = z.object({
  id: z.string(),
  target: z.string().nullable(),
  override_keys: z.array(z.string()),
  source: configSourceSchema.nullable(),
  avatar_id: z.string().nullable(),
  files: z.record(z.string(), z.string()),
  state: avatarStateSchema,
  phase: z.string(),
  stop_requested: z.boolean(),
  failure: failureSchema.nullable(),
  requested_at: timestamp,
  ready_at: timestamp.nullable(),
  ended_at: timestamp.nullable(),
});
export type AvatarRun = z.infer<typeof avatarRunSchema>;

/** `GET /v1/avatar`. `status` is the runtime's own report while it runs. */
export const avatarViewSchema = z.object({
  state: avatarStateSchema,
  run: avatarRunSchema.nullable(),
  operation: z.string().nullable(),
  status: z.record(z.string(), z.unknown()).nullable(),
  restart_required: z.boolean(),
  changed_files: z.array(z.string()),
});
export type AvatarView = z.infer<typeof avatarViewSchema>;

export const operationStateSchema = z.enum([
  "queued",
  "running",
  "cancel_requested",
  "succeeded",
  "failed",
  "canceled",
]);
export type OperationState = z.infer<typeof operationStateSchema>;

/** An operation as `/v1/host/status` lists the running ones: without its result. */
export const operationSummarySchema = z.object({
  id: z.string(),
  kind: z.string(),
  state: operationStateSchema,
  phase: z.string(),
  progress: z.unknown().nullable(),
  cancellable: z.boolean(),
  error: z.unknown().nullable(),
  created_at: timestamp,
  started_at: timestamp.nullable(),
  ended_at: timestamp.nullable(),
  revision: z.number().int(),
});
export type OperationSummary = z.infer<typeof operationSummarySchema>;

/** `GET /v1/host/status`: the identity, the running Host, its Avatar and running operations. */
export const hostStatusSchema = hostIdentitySchema.extend({
  pid: z.number().int(),
  home: z.string(),
  started_at: timestamp,
  bound: z.boolean(),
  build: z.record(z.string(), z.unknown()).nullable(),
  management: z.object({
    listen: z.string().nullable(),
    bind: z.string(),
    port: z.number().int(),
    origins: z.array(z.string()),
  }),
  avatar: avatarViewSchema,
  operations: z.array(operationSummarySchema),
});
export type HostStatus = z.infer<typeof hostStatusSchema>;

const configFileSchema = z.object({ name: z.string(), revision: z.string() });

/** `GET /v1/configs`: bundles and profiles by revision, and the default bundle if one is set. */
export const configsSchema = z.object({
  default_bundle: z.string().nullable(),
  settings_problem: z.string().nullable(),
  bundles: z.array(configFileSchema),
  profiles: z.array(configFileSchema),
});
export type Configs = z.infer<typeof configsSchema>;

export const pairingRequestStateSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "expired",
  "invalidated",
]);
export type PairingRequestState = z.infer<typeof pairingRequestStateSchema>;

/** `POST /v1/pairing/requests`: the request a device made, with both fingerprints to compare. */
export const pairingRequestSchema = z.object({
  id: z.string(),
  generation: z.string(),
  device_name: z.string(),
  fingerprint: z.string(),
  scopes: z.array(scopeSchema),
  state: pairingRequestStateSchema,
  created_at: timestamp,
  expires_at: timestamp,
  decided_at: timestamp.nullable(),
  device_id: z.string().nullable(),
  host_fingerprint: z.string(),
});
export type PairingRequest = z.infer<typeof pairingRequestSchema>;

/** `GET /v1/pairing/requests/{id}`: its state, and the token once, when approved. */
export const pairingPollSchema = z.object({
  id: z.string(),
  state: pairingRequestStateSchema,
  device_id: z.string().nullable(),
  token: z.string().min(1).optional(),
});

/** A paired device, as `GET /v1/devices` (scope `pair`) lists it. */
export const deviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  fingerprint: z.string(),
  scopes: z.array(scopeSchema),
  created_at: timestamp,
  last_seen_at: timestamp.nullable(),
});
export type Device = z.infer<typeof deviceSchema>;
export const devicesSchema = z.object({ devices: z.array(deviceSchema) });

/** Every refusal: `{"error": {"code", "message", "details"}}`. */
export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});

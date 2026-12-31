import { z } from 'zod';

export const emailSchema = z
  .string()
  .trim()
  .min(3)
  .max(254)
  .email()
  .transform((value) => value.toLowerCase());

export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters long.')
  .max(200, 'Password is too long.');

export const registerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required.').max(60),
  email: emailSchema,
  password: passwordSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(200),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: passwordSchema,
});

export const updateAccountSchema = z.object({
  name: z.string().trim().min(1).max(60),
});

export const serverNameSchema = z
  .string()
  .trim()
  .min(1, 'Server name is required.')
  .max(40, 'Server name must be 40 characters or fewer.')
  .regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]*$/, 'Use letters, numbers, spaces, dots, dashes and underscores.');

export const motdSchema = z
  .string()
  .trim()
  .min(1, 'MOTD is required.')
  .max(60, 'MOTD must be 60 characters or fewer.')
  .regex(/^[\x20-\x7E]+$/, 'MOTD must use printable ASCII characters.');

export const portSchema = z.coerce.number().int().min(1024).max(65535);
export const memorySchema = z.coerce.number().int().min(512).max(65536);
export const maxPlayersSchema = z.coerce.number().int().min(1).max(200);

export const createServerSchema = z.object({
  hostId: z.string().uuid(),
  name: serverNameSchema,
  software: z.enum(['paper', 'vanilla', 'bedrock', 'terraria', 'openttd', 'mindustry']),
  mcVersion: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'Invalid Minecraft version.'),
  paperBuild: z.coerce.number().int().positive().nullable().optional(),
  port: portSchema,
  memoryMb: memorySchema,
  motd: motdSchema,
  maxPlayers: maxPlayersSchema.default(20),
  onlineMode: z.boolean().default(true),
  eulaAccepted: z.literal(true, {
    errorMap: () => ({ message: 'You must accept the Minecraft EULA to create a server.' }),
  }),
});

export const updateServerSchema = z.object({
  name: serverNameSchema,
  memoryMb: memorySchema,
  motd: motdSchema,
  maxPlayers: maxPlayersSchema,
  onlineMode: z.boolean(),
});

export const consoleCommandSchema = z.object({
  command: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((value) => !/[\r\n]/.test(value), 'Command must be a single line.'),
});

export const fileNameSchema = z
  .string()
  .min(5)
  .max(180)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+()\- ]*\.jar$/i, 'Invalid plugin file name.');

export const sha512Schema = z.string().regex(/^[a-f0-9]{128}$/i, 'Invalid SHA-512 hash.');

export const agentPairSchema = z.object({
  code: z.string().trim().min(6).max(32),
  name: z.string().trim().min(1).max(40),
  platform: z.string().trim().min(1).max(40),
  arch: z.string().trim().min(1).max(40),
  agentVersion: z.string().trim().min(1).max(40),
  credential: z.string().min(32).max(200),
});

export const localBootstrapSchema = z.object({
  hostname: z.string().trim().min(1).max(80),
  platform: z.string().trim().min(1).max(40),
  arch: z.string().trim().min(1).max(40),
  agentVersion: z.string().trim().min(1).max(40),
  credential: z.string().min(32).max(200),
});

// ---------------------------------------------------------------------------
// Agent operation payloads (validated by the agent before execution)
// ---------------------------------------------------------------------------

export const artifactDescriptorSchema = z.object({
  url: z.string().url().refine((value) => value.startsWith('https://'), 'Artifact URL must use HTTPS.'),
  fileName: z.string().min(1).max(180),
  hashAlgorithm: z.enum(['sha256', 'sha1', 'sha512', 'none']),
  hash: z.string().regex(/^[a-f0-9]{32,128}$/i).nullable(),
  size: z.number().int().positive().nullable(),
  versionLabel: z.string().min(1).max(120),
  mcVersion: z.string().min(1).max(32),
  javaMajor: z.number().int().min(8).max(99),
  channel: z.string().max(32).nullable(),
  paperBuild: z.number().int().positive().nullable(),
  source: z.enum(['paper', 'vanilla', 'bedrock', 'terraria', 'openttd', 'mindustry']),
});

export const serverDescriptorSchema = z.object({
  id: z.string().uuid(),
  name: serverNameSchema,
  software: z.enum(['paper', 'vanilla', 'bedrock', 'terraria', 'openttd', 'mindustry']),
  mcVersion: z.string().min(1).max(32),
  versionLabel: z.string().min(1).max(120),
  port: portSchema,
  memoryMb: memorySchema,
  motd: motdSchema,
  maxPlayers: maxPlayersSchema,
  onlineMode: z.boolean(),
  eulaAccepted: z.boolean(),
  javaMajor: z.number().int().min(8).max(99),
});

export const serverCreatePayloadSchema = serverDescriptorSchema.extend({
  artifact: artifactDescriptorSchema,
});

export const serverConfigurePayloadSchema = z.object({
  serverId: z.string().uuid(),
  name: serverNameSchema,
  memoryMb: memorySchema,
  motd: motdSchema,
  maxPlayers: maxPlayersSchema,
  onlineMode: z.boolean(),
});

export const crossplayToggleSchema = z.object({
  enabled: z.boolean(),
  /** Defaults to the server's stored Bedrock port, or 19142 on first enable. */
  bedrockPort: portSchema.optional(),
});

const crossplayArtifactSchema = z.object({
  url: z
    .string()
    .url()
    .refine((value) => {
      try {
        const parsed = new URL(value);
        return (
          parsed.protocol === 'https:' &&
          (parsed.hostname === 'cdn.modrinth.com' || parsed.hostname === 'download.geysermc.org')
        );
      } catch {
        return false;
      }
    }, 'Cross-play plugins can only be downloaded from Modrinth or GeyserMC.'),
  fileName: fileNameSchema,
  hashAlgorithm: z.enum(['sha256', 'sha512']),
  hash: z.string().regex(/^[a-f0-9]{64,128}$/i, 'Invalid checksum.'),
  versionLabel: z.string().min(1).max(120),
  maxBytes: z.number().int().positive().max(256 * 1024 * 1024),
});

export const crossplayEnablePayloadSchema = z.object({
  serverId: z.string().uuid(),
  bedrockPort: portSchema,
  remotePort: portSchema,
  geyser: crossplayArtifactSchema,
  floodgate: crossplayArtifactSchema,
  viaVersion: crossplayArtifactSchema.nullable().optional(),
});

export const modInstallPayloadSchema = z.object({
  serverId: z.string().uuid(),
  fileName: fileNameSchema,
  previousFileName: fileNameSchema.nullable().optional(),
  url: z
    .string()
    .url()
    .refine((value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'https:' && parsed.hostname === 'cdn.modrinth.com';
      } catch {
        return false;
      }
    }, 'Plugins can only be downloaded from Modrinth’s CDN.'),
  sha512: sha512Schema,
  fileSize: z.number().int().positive().max(512 * 1024 * 1024).nullable(),
  maxBytes: z.number().int().positive().max(512 * 1024 * 1024),
});

export const serverIdPayloadSchema = z.object({ serverId: z.string().uuid() });
export const serverCommandPayloadSchema = z.object({
  serverId: z.string().uuid(),
  command: consoleCommandSchema.shape.command,
});
export const serverLogsPayloadSchema = z.object({
  serverId: z.string().uuid(),
  limit: z.number().int().min(1).max(1000).optional(),
});
export const modRemovePayloadSchema = z.object({
  serverId: z.string().uuid(),
  fileName: fileNameSchema,
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type CreateServerInput = z.infer<typeof createServerSchema>;
export type UpdateServerInput = z.infer<typeof updateServerSchema>;
export type AgentPairInput = z.infer<typeof agentPairSchema>;

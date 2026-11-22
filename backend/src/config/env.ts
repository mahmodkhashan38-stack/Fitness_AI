export type NodeEnvironment = 'development' | 'test' | 'production'

export interface AppConfig {
  port: number
  nodeEnv: NodeEnvironment
  isProduction: boolean
  /** Never log this value. */
  mongodbUri: string
  /**
   * Exact browser origins of the app. Used for CORS and as the CSRF allowlist: state-changing
   * requests must come from one of these origins.
   */
  corsOrigins: readonly string[]
  /**
   * Number of reverse proxies in front of the app whose X-Forwarded-For entries are trusted
   * (Express "trust proxy" hop count). 0 = trust none (direct exposure, local development).
   * Render: 1. A wrong value either lets clients spoof their IP or makes all users share one
   * rate-limit bucket, so production requires it explicitly.
   */
  trustProxyHops: number
  /**
   * Shared secret sent by the Cloudflare Worker that fronts the API (X-Fitness-Proxy-Auth).
   * When set, every request except GET /api/health must carry it. Required in production.
   * Never log this value.
   */
  proxySecret: string | undefined
  /** Whether cookies get the Secure flag and the __Host- prefix (production: always). */
  secureCookies: boolean
  /**
   * Cloudinary product environment for profile photos (assets of type `authenticated`, served only
   * through the API). Required in production; optional in development and tests (photo routes then
   * answer 503). Never log the API secret.
   */
  imageStorage: ImageStorageConfig | undefined
}

export interface ImageStorageConfig {
  cloudName: string
  apiKey: string
  /** Signs every request; stays on the server. Never log this value. */
  apiSecret: string
  /** Upload and Admin API, https://api.cloudinary.com (an override is allowed only outside production). */
  apiOrigin: string
  /** Delivery CDN, https://res.cloudinary.com (an override is allowed only outside production). */
  deliveryOrigin: string
}

/** Thrown when the environment is invalid. Lists every problem; never includes secret values. */
export class ConfigError extends Error {
  readonly problems: readonly string[]

  constructor(problems: readonly string[]) {
    super(`Invalid configuration:\n- ${problems.join('\n- ')}`)
    this.name = 'ConfigError'
    this.problems = problems
  }
}

const NODE_ENVS: readonly NodeEnvironment[] = ['development', 'test', 'production']
const DEFAULT_PORT = 3000
/** Vite dev server and `vite preview`. */
const DEFAULT_DEV_CORS_ORIGINS = ['http://localhost:5173', 'http://localhost:4173']
const MIN_PROXY_SECRET_LENGTH = 32
const MAX_TRUST_PROXY_HOPS = 5

/** Query options that would disable or weaken TLS to MongoDB. */
const INSECURE_TLS_OPTION = /[?&](?:tls|ssl)=false\b|[?&]tls(?:Insecure|AllowInvalidCertificates|AllowInvalidHostnames)=true\b/i
/** mongodb+srv:// enables TLS by default; plain mongodb:// needs tls=true (or ssl=true). */
const usesTls = (uri: string) => uri.startsWith('mongodb+srv://') || /[?&](?:tls|ssl)=true\b/i.test(uri)

const read = (env: NodeJS.ProcessEnv, key: string): string | undefined => {
  const value = env[key]?.trim()
  return value === '' ? undefined : value
}

/**
 * Reads and validates configuration from environment variables.
 * Throws ConfigError with all problems at once.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const problems: string[] = []

  // NODE_ENV
  const rawNodeEnv = read(env, 'NODE_ENV') ?? 'development'
  const nodeEnv = (NODE_ENVS as readonly string[]).includes(rawNodeEnv) ? (rawNodeEnv as NodeEnvironment) : undefined
  if (!nodeEnv) problems.push(`NODE_ENV must be one of: ${NODE_ENVS.join(', ')}.`)
  const isProduction = nodeEnv === 'production'

  // PORT
  const rawPort = read(env, 'PORT')
  let port = DEFAULT_PORT
  if (rawPort !== undefined) {
    const parsed = Number(rawPort)
    if (!/^\d+$/.test(rawPort) || !Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
      problems.push('PORT must be an integer between 1 and 65535.')
    } else {
      port = parsed
    }
  }

  // MONGODB_URI (value is never echoed)
  const mongodbUri = read(env, 'MONGODB_URI') ?? ''
  if (!mongodbUri) {
    problems.push('MONGODB_URI is required (a mongodb:// or mongodb+srv:// connection string).')
  } else if (!/^mongodb(\+srv)?:\/\/\S+$/.test(mongodbUri)) {
    problems.push('MONGODB_URI must start with mongodb:// or mongodb+srv://.')
  } else if (INSECURE_TLS_OPTION.test(mongodbUri)) {
    problems.push('MONGODB_URI must not disable or weaken TLS (tls=false, ssl=false, tlsInsecure, tlsAllowInvalid…).')
  } else if (isProduction && !usesTls(mongodbUri)) {
    problems.push('MONGODB_URI must use TLS in production (mongodb+srv:// or tls=true).')
  }

  // TRUST_PROXY_HOPS
  const rawHops = read(env, 'TRUST_PROXY_HOPS')
  let trustProxyHops = 0
  if (rawHops === undefined) {
    if (isProduction) problems.push('TRUST_PROXY_HOPS is required in production (number of reverse proxies in front of the app; Render: 1).')
  } else if (!/^\d+$/.test(rawHops) || Number(rawHops) > MAX_TRUST_PROXY_HOPS) {
    problems.push(`TRUST_PROXY_HOPS must be an integer between 0 and ${MAX_TRUST_PROXY_HOPS}.`)
  } else {
    trustProxyHops = Number(rawHops)
  }

  // CORS_ORIGIN
  const rawCors = read(env, 'CORS_ORIGIN')
  let corsOrigins: string[] = []
  if (rawCors === undefined) {
    if (isProduction) problems.push('CORS_ORIGIN is required in production (comma-separated https origins).')
    else corsOrigins = [...DEFAULT_DEV_CORS_ORIGINS]
  } else {
    for (const entry of rawCors.split(',').map((value) => value.trim()).filter(Boolean)) {
      if (entry === '*') {
        problems.push('CORS_ORIGIN must list explicit origins; "*" is not allowed.')
        continue
      }
      let url: URL
      try {
        url = new URL(entry)
      } catch {
        problems.push(`CORS_ORIGIN entry "${entry}" is not a valid origin (expected e.g. https://app.example.com).`)
        continue
      }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        problems.push(`CORS_ORIGIN entry "${entry}" must use http or https.`)
      } else if (url.origin !== entry.replace(/\/$/, '')) {
        problems.push(`CORS_ORIGIN entry "${entry}" must be an origin only (scheme://host[:port], no path, query or credentials).`)
      } else if (isProduction && url.protocol !== 'https:') {
        problems.push(`CORS_ORIGIN entry "${entry}" must use https in production.`)
      } else {
        corsOrigins.push(url.origin)
      }
    }
    if (corsOrigins.length === 0 && !problems.some((problem) => problem.startsWith('CORS_ORIGIN'))) {
      problems.push('CORS_ORIGIN must contain at least one origin.')
    }
    corsOrigins = [...new Set(corsOrigins)]
  }

  // PROXY_SECRET (value is never echoed)
  const proxySecret = read(env, 'PROXY_SECRET')
  if (proxySecret === undefined) {
    if (isProduction) problems.push('PROXY_SECRET is required in production (shared with the Cloudflare Worker; at least 32 characters).')
  } else if (proxySecret.length < MIN_PROXY_SECRET_LENGTH || /\s/.test(proxySecret)) {
    problems.push(`PROXY_SECRET must be at least ${MIN_PROXY_SECRET_LENGTH} characters without whitespace (e.g. \`openssl rand -base64 48\`).`)
  }

  const imageStorage = readImageStorage(env, isProduction, problems)

  if (problems.length > 0) throw new ConfigError(problems)

  return {
    port,
    nodeEnv: nodeEnv ?? 'development',
    isProduction,
    mongodbUri,
    corsOrigins,
    trustProxyHops,
    proxySecret,
    secureCookies: isProduction,
    imageStorage,
  }
}

const IMAGE_STORAGE_KEYS = ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'] as const
const ORIGIN_OVERRIDES = ['CLOUDINARY_API_ORIGIN', 'CLOUDINARY_DELIVERY_ORIGIN'] as const
const CLOUD_NAME = /^[a-z0-9][a-z0-9_-]{0,99}$/i
const API_KEY = /^\d{6,32}$/

/**
 * CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET: all or none (all in
 * production). CLOUDINARY_API_ORIGIN and CLOUDINARY_DELIVERY_ORIGIN point at a local stand-in for
 * testing; they are refused in production so photos can only go to Cloudinary.
 */
function readImageStorage(env: NodeJS.ProcessEnv, isProduction: boolean, problems: string[]): ImageStorageConfig | undefined {
  const [cloudName, apiKey, apiSecret] = IMAGE_STORAGE_KEYS.map((key) => read(env, key))
  const [apiOverride, deliveryOverride] = ORIGIN_OVERRIDES.map((key) => read(env, key))
  if (isProduction && (apiOverride !== undefined || deliveryOverride !== undefined)) {
    problems.push(`${ORIGIN_OVERRIDES.join(' and ')} must not be set in production (photos go to Cloudinary).`)
    return undefined
  }
  if ([cloudName, apiKey, apiSecret].every((value) => value === undefined)) {
    if (isProduction) problems.push(`Profile photo storage is required in production: set ${IMAGE_STORAGE_KEYS.join(', ')}.`)
    return undefined
  }
  const missing = IMAGE_STORAGE_KEYS.filter((_key, index) => [cloudName, apiKey, apiSecret][index] === undefined)
  if (missing.length > 0) {
    problems.push(`Profile photo storage is incomplete: also set ${missing.join(', ')}.`)
    return undefined
  }
  if (!CLOUD_NAME.test(cloudName!)) {
    problems.push('CLOUDINARY_CLOUD_NAME must be the cloud name shown in the Cloudinary console (letters, digits, - and _).')
    return undefined
  }
  if (!API_KEY.test(apiKey!)) {
    problems.push('CLOUDINARY_API_KEY must be the numeric API key from the Cloudinary console.')
    return undefined
  }
  const apiOrigin = readOrigin(apiOverride, 'CLOUDINARY_API_ORIGIN', 'https://api.cloudinary.com', problems)
  const deliveryOrigin = readOrigin(deliveryOverride, 'CLOUDINARY_DELIVERY_ORIGIN', 'https://res.cloudinary.com', problems)
  if (!apiOrigin || !deliveryOrigin) return undefined
  return { cloudName: cloudName!, apiKey: apiKey!, apiSecret: apiSecret!, apiOrigin, deliveryOrigin }
}

function readOrigin(value: string | undefined, name: string, fallback: string, problems: string[]): string | undefined {
  if (value === undefined) return fallback
  let url: URL | undefined
  try {
    url = new URL(value)
  } catch {
    url = undefined
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== value.replace(/\/$/, '')) {
    problems.push(`${name} must be an origin such as http://localhost:4570.`)
    return undefined
  }
  return url.origin
}

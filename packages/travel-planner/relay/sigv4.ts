// Pure Web Crypto AWS Signature Version 4 signer for Amazon Location v2.
// Works identically in Cloudflare Workers and Node.js 24 with zero dependencies.

const ALGORITHM = "AWS4-HMAC-SHA256";
const TERMINATOR = "aws4_request";
const EMPTY_PAYLOAD_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export interface AwsCredentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
}

export interface SignRequestInput {
  readonly method: string;
  readonly url: string;
  readonly region: string;
  readonly service: string;
  readonly credentials: AwsCredentials;
  readonly headers?: Record<string, string>;
  readonly body?: string | Uint8Array;
  readonly now?: Date;
}

export interface SignedRequestHeaders {
  readonly headers: Record<string, string>;
  readonly amzDate: string;
  readonly credentialScope: string;
}

const encoder = new TextEncoder();

// Encodes bytes as lowercase hexadecimal.
function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (let index = 0; index < view.length; index += 1) {
    out += view[index]!.toString(16).padStart(2, "0");
  }
  return out;
}

// Computes SHA-256 hex digest for a string or byte buffer.
async function sha256Hex(data: string | Uint8Array): Promise<string> {
  if (typeof data === "string" && data.length === 0) {
    return EMPTY_PAYLOAD_HASH;
  }
  if (data instanceof Uint8Array && data.byteLength === 0) {
    return EMPTY_PAYLOAD_HASH;
  }
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return toHex(digest);
}

// Computes HMAC-SHA256 using raw key bytes.
async function hmacSha256(key: Uint8Array, message: string): Promise<Uint8Array> {
  const keyCopy = new Uint8Array(key.byteLength);
  keyCopy.set(key);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyCopy,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(message));
  return new Uint8Array(signature);
}

// RFC 3986 URI encoding required by AWS SigV4 canonical requests.
function awsUriEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

// Encodes each path segment without double-encoding already-escaped segments.
function canonicalPath(pathname: string): string {
  if (pathname === "" || pathname === "/") {
    return "/";
  }
  return pathname
    .split("/")
    .map((segment) => {
      try {
        return awsUriEncode(decodeURIComponent(segment));
      } catch {
        return awsUriEncode(segment);
      }
    })
    .join("/");
}

// Sorts query parameters by encoded key, then encoded value.
function canonicalQuery(searchParams: URLSearchParams): string {
  const pairs: Array<[string, string]> = [];
  for (const [key, value] of searchParams.entries()) {
    pairs.push([awsUriEncode(key), awsUriEncode(value)]);
  }
  pairs.sort((left, right) => {
    if (left[0] !== right[0]) {
      return left[0] < right[0] ? -1 : 1;
    }
    if (left[1] !== right[1]) {
      return left[1] < right[1] ? -1 : 1;
    }
    return 0;
  });
  return pairs.map(([key, value]) => `${key}=${value}`).join("&");
}

// Formats a Date into AWS basic ISO-8601 (YYYYMMDDTHHMMSSZ) and YYYYMMDD.
export function formatAmzDate(date: Date): {
  readonly amzDate: string;
  readonly dateStamp: string;
} {
  const iso = date.toISOString();
  const dateStamp = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
  const timeStamp = `${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
  return {
    amzDate: `${dateStamp}T${timeStamp}Z`,
    dateStamp,
  };
}

// Derives the SigV4 signing key for dateStamp/region/service.
async function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string,
): Promise<Uint8Array> {
  const kDate = await hmacSha256(encoder.encode(`AWS4${secretAccessKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  return hmacSha256(kService, TERMINATOR);
}

// Signs an HTTP request with AWS Signature Version 4 and returns all headers.
export async function signAwsV4Request(input: SignRequestInput): Promise<SignedRequestHeaders> {
  const parsed = new URL(input.url);
  const method = input.method.toUpperCase();
  const { amzDate, dateStamp } = formatAmzDate(input.now ?? new Date());
  const payloadHash = await sha256Hex(input.body ?? "");

  const normalized = new Map<string, string>();
  if (input.headers !== undefined) {
    for (const [rawName, rawValue] of Object.entries(input.headers)) {
      const name = rawName.toLowerCase().trim();
      if (name === "" || name === "authorization") {
        continue;
      }
      normalized.set(name, rawValue.trim().replace(/\s+/g, " "));
    }
  }
  normalized.set("host", parsed.host);
  normalized.set("x-amz-content-sha256", payloadHash);
  normalized.set("x-amz-date", amzDate);
  if (input.credentials.sessionToken !== undefined && input.credentials.sessionToken !== "") {
    normalized.set("x-amz-security-token", input.credentials.sessionToken);
  }

  const sortedNames = [...normalized.keys()].sort();
  const canonicalHeaders = sortedNames.map((name) => `${name}:${normalized.get(name)!}\n`).join("");
  const signedHeaders = sortedNames.join(";");

  const canonicalRequest = [
    method,
    canonicalPath(parsed.pathname),
    canonicalQuery(parsed.searchParams),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${input.region}/${input.service}/${TERMINATOR}`;
  const canonicalRequestHash = await sha256Hex(canonicalRequest);
  const stringToSign = [ALGORITHM, amzDate, credentialScope, canonicalRequestHash].join("\n");

  const signingKey = await deriveSigningKey(
    input.credentials.secretAccessKey,
    dateStamp,
    input.region,
    input.service,
  );
  const signature = toHex(await hmacSha256(signingKey, stringToSign));

  const authorization = `${ALGORITHM} Credential=${input.credentials.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const outHeaders: Record<string, string> = {};
  for (const name of sortedNames) {
    outHeaders[name] = normalized.get(name)!;
  }
  outHeaders.authorization = authorization;

  return {
    headers: outHeaders,
    amzDate,
    credentialScope,
  };
}

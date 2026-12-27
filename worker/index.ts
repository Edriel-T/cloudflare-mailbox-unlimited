import PostalMime from "postal-mime";

interface Env {
  DB: D1Database;
  ATTACHMENTS: KVNamespace;
  ASSETS: Fetcher;
  APP_NAME: string;
  PRIMARY_DOMAIN: string;
  ADMIN_PASSWORD: string;
  SESSION_SECRET: string;
  CF_ACCOUNT_ID?: string;
  EMAIL?: {
    send(message: Record<string, unknown>): Promise<{ messageId?: string }>;
  };
  CLOUDFLARE_API_TOKEN?: string;
  EMAIL_WORKER_NAME?: string;
}

interface OutboundMail {
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  text?: string;
  html?: string;
  replyTo?: string;
  attachments?: Array<{ filename: string; content: string; type?: string }>;
  headers?: Record<string, string>;
}

function cfAddress(value: string) {
  const match = value.match(/^s*"?([^"<]*?)"?s*<([^>]+)>s*$/);
  return match && match[1].trim()
    ? { address: match[2].trim(), name: match[1].trim() }
    : (match ? match[2] : value).trim();
}

function cfPayload(mail: OutboundMail) {
  return {
    from: cfAddress(mail.from),
    to: mail.to,
    ...(mail.cc?.length ? { cc: mail.cc } : {}),
    subject: mail.subject,
    ...(mail.text ? { text: mail.text } : {}),
    ...(mail.html ? { html: mail.html } : {}),
    ...(mail.replyTo ? { reply_to: mail.replyTo } : {}),
    ...(mail.attachments?.length
      ? {
          attachments: mail.attachments.map((file) => ({
            content: file.content,
            filename: file.filename,
            type: file.type || "application/octet-stream",
            disposition: "attachment",
          })),
        }
      : {}),
    ...(mail.headers && Object.keys(mail.headers).length
      ? { headers: mail.headers }
      : {}),
  };
}

// Sends through Cloudflare Email Sending (no per-domain cap).
async function sendMail(env: Env, mail: OutboundMail) {
  if (env.EMAIL) {
    await env.EMAIL.send({
      ...cfPayload(mail),
      replyTo: mail.replyTo,
    });
    return;
  }
  if (env.CF_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/email/sending/send`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(cfPayload(mail)),
      },
    );
    if (!response.ok) {
      const result = await response
        .json<{ errors?: Array<{ code?: number | string; message?: string }> }>()
        .catch(() => ({ errors: [] }));
      const detail = result.errors?.[0];
      throw Object.assign(
        new Error(detail?.message || "Cloudflare rejected this message"),
        { code: String(detail?.code ?? response.status) },
      );
    }
    return;
  }
  throw new Error(
    "Outbound email is not configured yet. Set CF_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Email Sending: Edit).",
  );
}
const canSend = (env: Env) =>
  Boolean(env.EMAIL || (env.CF_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN));

const RELEASE = "1.3.1-lts";
const MAX_INBOUND_BYTES = 35 * 1024 * 1024;
const MAX_INBOUND_ATTACHMENTS = 20;
const MAX_STORED_ATTACHMENTS_BYTES = 28 * 1024 * 1024;
const MAX_TEXT_LENGTH = 2 * 1024 * 1024;
const MAX_HTML_LENGTH = 2 * 1024 * 1024;
const MAX_SUBJECT_LENGTH = 998;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "permissions-policy": "camera=(), microphone=(), geolocation=()",
    },
  });
const enc = new TextEncoder();
const b64url = (v: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof v === "string" ? enc.encode(v) : new Uint8Array(v);
  let s = "";
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
async function sign(value: string, secret: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(value)));
}
async function passwordHash(password: string, salt: string) {
  const material = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return b64url(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: enc.encode(salt),
        iterations: 100000,
      },
      material,
      256,
    ),
  );
}
const loginResponse = async (env: Env, uid?: number) =>
  new Response(JSON.stringify({ ok: true }), {
    headers: {
      "content-type": "application/json",
      "set-cookie": `session=${await sessionCookie(env, uid)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800`,
    },
  });
async function sessionCookie(env: Env, uid?: number) {
  const payload = b64url(
    JSON.stringify({
      exp: Date.now() + 7 * 864e5,
      ...(uid ? { uid } : {}),
    }),
  );
  return `${payload}.${await sign(payload, env.SESSION_SECRET)}`;
}
// "admin" is the super admin (the original password login). "user" is a
// person limited to the domains the admin assigned. Sessions without a uid
// are admin sessions, which keeps existing logins working.
type Auth =
  | { role: "admin" }
  | {
      role: "user";
      uid: number;
      email: string;
      name: string;
      domains: Set<string>;
    };
async function getAuth(req: Request, env: Env): Promise<Auth | null> {
  const token = req.headers
    .get("cookie")
    ?.match(/(?:^|; )session=([^;]+)/)?.[1];
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig || (await sign(payload, env.SESSION_SECRET)) !== sig)
    return null;
  let session: { exp?: number; uid?: number };
  try {
    session = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return null;
  }
  if (!session.exp || session.exp <= Date.now()) return null;
  if (session.uid === undefined) return { role: "admin" };
  // Re-read the user on every request so disabling or editing a person's
  // domains takes effect immediately.
  const user = await env.DB.prepare(
    "SELECT id,email,name FROM users WHERE id=? AND active=1",
  )
    .bind(session.uid)
    .first<{ id: number; email: string; name: string }>();
  if (!user) return null;
  const rows = (
    await env.DB.prepare(
      "SELECT user_domains.domain FROM user_domains JOIN domains ON domains.name=user_domains.domain WHERE user_domains.user_id=? AND domains.active=1",
    )
      .bind(user.id)
      .all<{ domain: string }>()
  ).results;
  return {
    role: "user",
    uid: user.id,
    email: user.email,
    name: user.name,
    domains: new Set(rows.map((row) => row.domain)),
  };
}
const domainOf = (address: string) =>
  address.slice(address.lastIndexOf("@") + 1).toLowerCase();
const canAccessMailbox = (auth: Auth, address: string) =>
  auth.role === "admin" || auth.domains.has(domainOf(address));
async function canAccessMessage(env: Env, auth: Auth, id: string) {
  if (auth.role === "admin") return true;
  const row = await env.DB.prepare("SELECT mailbox FROM messages WHERE id=?")
    .bind(id)
    .first<{ mailbox: string }>();
  return !!row && auth.domains.has(domainOf(row.mailbox));
}
const newSalt = () => b64url(crypto.getRandomValues(new Uint8Array(16)));
const cleanAddress = (value: string) => value.trim().toLowerCase();
const validAddress = (value: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

async function resolveInboundMailbox(env: Env, recipient: string) {
  const exact = await env.DB.prepare(
    "SELECT address FROM mailboxes WHERE address=? AND active=1",
  )
    .bind(recipient)
    .first<{ address: string }>();
  if (exact?.address) return exact.address;

  // Treat name+tag@domain as an alias of name@domain when the base mailbox
  // exists. This works consistently for every configured domain.
  const at = recipient.lastIndexOf("@");
  const plus = recipient.indexOf("+");
  if (plus <= 0 || at <= plus) return null;
  const base = `${recipient.slice(0, plus)}${recipient.slice(at)}`;
  const tagged = await env.DB.prepare(
    "SELECT address FROM mailboxes WHERE address=? AND active=1",
  )
    .bind(base)
    .first<{ address: string }>();
  return tagged?.address || null;
}

function rawHeader(raw: ArrayBuffer, name: string) {
  const headerBytes = raw.slice(0, Math.min(raw.byteLength, 256 * 1024));
  const headerBlock = new TextDecoder()
    .decode(headerBytes)
    .split(/\r?\n\r?\n/, 1)[0]
    .replace(/\r?\n[ \t]+/g, " ");
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    headerBlock.match(new RegExp(`^${escaped}:\\s*(.*)$`, "im"))?.[1]?.trim() ||
    ""
  );
}

function inboundSpamClassification(message: ForwardableEmailMessage) {
  const disposition = (
    message.headers.get("x-cfemailsecurity-disposition") || ""
  ).trim().toLowerCase();
  const status = (message.headers.get("x-spam-status") || "")
    .trim()
    .toLowerCase();
  const scoreText =
    message.headers.get("x-cf-spamh-score") ||
    message.headers.get("x-spam-score") ||
    "";
  const scoreMatch = scoreText.match(/-?\d+(?:\.\d+)?/);
  const score = scoreMatch ? Number.parseFloat(scoreMatch[0]) : null;
  const isSpam =
    disposition === "spam" ||
    disposition === "malicious" ||
    status.startsWith("yes") ||
    (score !== null && Number.isFinite(score) && score >= 5);
  const reason = disposition
    ? `disposition:${disposition}`
    : status.startsWith("yes")
      ? `status:${status.slice(0, 100)}`
      : isSpam && score !== null
        ? `score:${score}`
        : "";
  return { isSpam, score, reason };
}

async function recordInboundEvent(
  env: Env,
  event: {
    recipient: string;
    mailbox?: string;
    envelopeFrom?: string;
    subject?: string;
    messageId?: string | null;
    status: "stored" | "duplicate" | "rejected" | "parse_fallback" | "error";
    detail?: string;
    rawSize?: number;
  },
) {
  const entry = {
    event: "inbound_email",
    recipient: event.recipient,
    mailbox: event.mailbox || "",
    envelopeFrom: event.envelopeFrom || "",
    subject: event.subject || "",
    messageId: event.messageId || null,
    status: event.status,
    detail: event.detail || "",
    rawSize: event.rawSize || 0,
  };
  console.info(JSON.stringify(entry));
  try {
    await env.DB.prepare(
      "INSERT INTO inbound_delivery_events(id,recipient,mailbox,envelope_from,subject,message_id,status,detail,raw_size,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
    )
      .bind(
        crypto.randomUUID(),
        entry.recipient,
        entry.mailbox,
        entry.envelopeFrom,
        entry.subject.slice(0, MAX_SUBJECT_LENGTH),
        entry.messageId,
        entry.status,
        entry.detail.slice(0, 1000),
        entry.rawSize,
        new Date().toISOString(),
      )
      .run();
  } catch (error) {
    // Delivery must not fail merely because diagnostic storage is unavailable.
    console.error("Could not store inbound delivery event", error);
  }
}

async function purgeMailboxData(env: Env, address: string) {
  const stored = await env.DB.prepare(
    "SELECT attachments.storage_key FROM attachments JOIN messages ON messages.id=attachments.message_id WHERE messages.mailbox=?",
  )
    .bind(address)
    .all<{ storage_key: string }>();

  // Keep concurrency bounded while ensuring attachment objects are gone before
  // their database references and mailbox are removed.
  for (let offset = 0; offset < stored.results.length; offset += 25) {
    await Promise.all(
      stored.results
        .slice(offset, offset + 25)
        .map((attachment) => env.ATTACHMENTS.delete(attachment.storage_key)),
    );
  }

  const results = await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM attachments WHERE message_id IN (SELECT id FROM messages WHERE mailbox=?)",
    ).bind(address),
    env.DB.prepare("DELETE FROM messages WHERE mailbox=?").bind(address),
    env.DB.prepare(
      "DELETE FROM inbound_delivery_events WHERE recipient=? OR mailbox=?",
    ).bind(address, address),
  ]);

  return {
    messages: results[1].meta.changes,
    attachments: results[0].meta.changes,
    deliveryEvents: results[2].meta.changes,
  };
}
const cleanDomain = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    .replace(/\.$/, "");
const validDomain = (value: string) =>
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
    value,
  );

type CloudflareResult<T> = {
  success: boolean;
  result?: T;
  errors?: Array<{ message?: string }>;
};

async function cloudflareRequest<T>(
  path: string,
  token: string,
  init: RequestInit = {},
) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...init.headers,
    },
  });
  const body = await response.json<CloudflareResult<T>>().catch(() => null);
  if (!response.ok || !body?.success) {
    const detail = body?.errors
      ?.map((error) => error.message)
      .filter(Boolean)
      .join("; ");
    throw new Error(detail || `Cloudflare API returned ${response.status}`);
  }
  return body.result;
}

async function syncCloudflareRouting(domain: string, env: Env) {
  if (!env.CLOUDFLARE_API_TOKEN) {
    return {
      status: "token_required" as const,
      message:
        "Automatic routing needs the CLOUDFLARE_API_TOKEN Pages secret.",
    };
  }
  const zones = await cloudflareRequest<Array<{ id: string; name: string }>>(
    `/zones?name=${encodeURIComponent(domain)}&status=active&per_page=5`,
    env.CLOUDFLARE_API_TOKEN,
  );
  const zone = zones?.find((item) => item.name.toLowerCase() === domain);
  if (!zone)
    throw new Error(
      `${domain} is not an active zone accessible to the Cloudflare API token.`,
    );

  // Safe to retry. If routing is already enabled, we still repair the catch-all.
  let dnsWarning = "";
  try {
    await cloudflareRequest(
      `/zones/${zone.id}/email/routing/dns`,
      env.CLOUDFLARE_API_TOKEN,
      { method: "POST", body: JSON.stringify({ name: domain }) },
    );
  } catch (error) {
    dnsWarning = (error as Error).message;
  }

  const workerName = env.EMAIL_WORKER_NAME || "mailbox-unlimited-inbound";
  await cloudflareRequest(
    `/zones/${zone.id}/email/routing/rules/catch_all`,
    env.CLOUDFLARE_API_TOKEN,
    {
      method: "PUT",
      body: JSON.stringify({
        actions: [{ type: "worker", value: [workerName] }],
        matchers: [{ type: "all" }],
        enabled: true,
        name: `Route all ${domain} mail to ${workerName}`,
        source: "api",
      }),
    },
  );
  return {
    status: "configured" as const,
    worker: workerName,
    dns_warning: dnsWarning || undefined,
  };
}
const escapeHeader = (value: string) => value.replace(/[\r\n]/g, " ");
const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
function rawEmail(
  from: string,
  to: string[],
  cc: string[],
  subject: string,
  text: string,
  html: string,
  replyTo?: string,
) {
  const boundary = `mail_${crypto.randomUUID()}`;
  const headers = [
    `From: ${escapeHeader(from)}`,
    `To: ${to.map(escapeHeader).join(", ")}`,
    cc.length ? `Cc: ${cc.map(escapeHeader).join(", ")}` : "",
    `Subject: ${escapeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${from.split("@")[1]}>`,
    "MIME-Version: 1.0",
    replyTo ? `In-Reply-To: ${escapeHeader(replyTo)}` : "",
    replyTo ? `References: ${escapeHeader(replyTo)}` : "",
    `Content-Type: multipart/alternative; boundary=\"${boundary}\"`,
  ].filter(Boolean);
  return `${headers.join("\r\n")}\r\n\r\n--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${text}\r\n--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${html || text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>")}\r\n--${boundary}--`;
}

async function api(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (path === "/api/session" && req.method === "GET") {
    const who = await getAuth(req, env);
    return json({
      authenticated: !!who,
      appName: env.APP_NAME,
      role: who?.role,
      ...(who?.role === "user"
        ? { name: who.name, email: who.email, domains: [...who.domains] }
        : {}),
    });
  }
  if (path === "/api/health" && req.method === "GET") {
    await env.DB.prepare("SELECT 1").first();
    return json({ status: "ok", release: RELEASE });
  }
  if (path === "/api/login" && req.method === "POST") {
    const body = await req.json<{ password?: string; email?: string }>();
    const settings = await env.DB.prepare(
      "SELECT password_hash,password_salt FROM auth_settings WHERE id=1",
    ).first<{ password_hash: string | null; password_salt: string | null }>();
    const identity = cleanAddress(body.email || "");
    if (identity) {
      const person = await env.DB.prepare(
        "SELECT id,password_hash,password_salt,active FROM users WHERE email=?",
      )
        .bind(identity)
        .first<{
          id: number;
          password_hash: string;
          password_salt: string;
          active: number;
        }>();
      if (person) {
        const ok =
          !!person.active &&
          (await passwordHash(body.password || "", person.password_salt)) ===
            person.password_hash;
        if (!ok) return json({ error: "Incorrect email or password" }, 401);
        return loginResponse(env, person.id);
      }
    }
    const identityAllowed =
      !identity ||
      !!(await env.DB.prepare(
        "SELECT 1 FROM mailboxes WHERE address=? AND active=1 UNION SELECT 1 FROM auth_settings WHERE recovery_email=? AND recovery_verified=1",
      )
        .bind(identity, identity)
        .first());
    const valid =
      identityAllowed && settings?.password_hash && settings.password_salt
        ? (await passwordHash(body.password || "", settings.password_salt)) ===
          settings.password_hash
        : !!env.ADMIN_PASSWORD && body.password === env.ADMIN_PASSWORD;
    if (!valid) return json({ error: "Incorrect password" }, 401);
    return loginResponse(env);
  }
  if (path === "/api/recovery/request" && req.method === "POST") {
    const requestBody = await req.json<{ email?: string }>();
    const settings = await env.DB.prepare(
      "SELECT recovery_email,recovery_verified FROM auth_settings WHERE id=1",
    ).first<{ recovery_email: string | null; recovery_verified: number }>();
    if (
      settings?.recovery_email &&
      settings.recovery_verified &&
      cleanAddress(requestBody.email || "") === settings.recovery_email &&
      canSend(env)
    ) {
      const code = String(
        crypto.getRandomValues(new Uint32Array(1))[0] % 1000000,
      ).padStart(6, "0");
      const hash = await sign(code, env.SESSION_SECRET);
      await env.DB.prepare(
        "INSERT INTO recovery_codes(id,code_hash,expires_at,requested_at) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,requested_at=excluded.requested_at",
      )
        .bind(
          hash,
          new Date(Date.now() + 15 * 60e3).toISOString(),
          new Date().toISOString(),
        )
        .run();
      await sendMail(env, {
        from: `Mailbox Unlimited <security@${env.PRIMARY_DOMAIN}>`,
        to: [settings.recovery_email],
        subject: "Your Mailbox Unlimited login code",
        text: `Your Mailbox Unlimited login code is ${code}. It expires in 15 minutes.`,
      }).catch((error) => console.error("Recovery email failed", error));
    }
    return json({
      ok: true,
      message: "If recovery is configured, a login code has been sent.",
    });
  }
  if (path === "/api/recovery/verify" && req.method === "POST") {
    const b = await req.json<{ code?: string }>();
    const saved = await env.DB.prepare(
      "SELECT code_hash,expires_at FROM recovery_codes WHERE id=1",
    ).first<{ code_hash: string; expires_at: string }>();
    if (
      !saved ||
      new Date(saved.expires_at).getTime() < Date.now() ||
      (await sign((b.code || "").trim(), env.SESSION_SECRET)) !==
        saved.code_hash
    )
      return json({ error: "Invalid or expired login code" }, 401);
    await env.DB.prepare("DELETE FROM recovery_codes WHERE id=1").run();
    return loginResponse(env);
  }
  const auth = await getAuth(req, env);
  if (!auth) return json({ error: "Unauthorized" }, 401);
  // Domain users may only reach the routes below. Everything else (account,
  // domains management, users, copy lists, deleting mailboxes) is admin-only.
  if (auth.role === "user") {
    const userRoutes = [
      /^\/api\/logout$/,
      /^\/api\/mailboxes$/,
      /^\/api\/domains$/,
      /^\/api\/storage$/,
      /^\/api\/messages(\/|$)/,
      /^\/api\/attachments\//,
      /^\/api\/send$/,
      /^\/api\/me\/password$/,
    ];
    if (
      !userRoutes.some((route) => route.test(path)) ||
      (path === "/api/domains" && req.method !== "GET")
    )
      return json({ error: "You do not have permission to do this" }, 403);
  }
  if (path === "/api/logout" && req.method === "POST")
    return new Response(null, {
      status: 204,
      headers: {
        "set-cookie":
          "session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0",
      },
    });
  if (path === "/api/account" && req.method === "GET") {
    const row = await env.DB.prepare(
      "SELECT recovery_email,recovery_verified,pending_recovery_email,password_hash IS NOT NULL AS custom_password FROM auth_settings WHERE id=1",
    ).first();
    return json({ account: row });
  }
  if (path === "/api/account" && req.method === "PUT") {
    const b = await req.json<{ password?: string; recoveryEmail?: string }>();
    const recovery = cleanAddress(b.recoveryEmail || "");
    if (recovery && !validAddress(recovery))
      return json({ error: "Enter a valid recovery email" }, 400);
    if (b.password && b.password.length < 10)
      return json({ error: "Password must be at least 10 characters" }, 400);
    if (b.password) {
      const salt = b64url(crypto.getRandomValues(new Uint8Array(18)));
      const hash = await passwordHash(b.password, salt);
      await env.DB.prepare(
        "UPDATE auth_settings SET password_hash=?,password_salt=?,updated_at=CURRENT_TIMESTAMP WHERE id=1",
      )
        .bind(hash, salt)
        .run();
    }
    const current = await env.DB.prepare(
      "SELECT recovery_email,recovery_verified FROM auth_settings WHERE id=1",
    ).first<{ recovery_email: string | null; recovery_verified: number }>();
    let verificationRequired = false;
    if (
      recovery &&
      (recovery !== current?.recovery_email || !current?.recovery_verified)
    ) {
      verificationRequired = true;
      const code = String(
        crypto.getRandomValues(new Uint32Array(1))[0] % 1000000,
      ).padStart(6, "0");
      await env.DB.prepare(
        "UPDATE auth_settings SET pending_recovery_email=?,updated_at=CURRENT_TIMESTAMP WHERE id=1",
      )
        .bind(recovery)
        .run();
      await env.DB.prepare(
        "INSERT INTO recovery_verifications(id,email,code_hash,expires_at,requested_at) VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET email=excluded.email,code_hash=excluded.code_hash,expires_at=excluded.expires_at,requested_at=excluded.requested_at",
      )
        .bind(
          recovery,
          await sign(code, env.SESSION_SECRET),
          new Date(Date.now() + 15 * 60e3).toISOString(),
          new Date().toISOString(),
        )
        .run();
      if (canSend(env))
        await sendMail(env, {
          from: `Mailbox Unlimited <security@${env.PRIMARY_DOMAIN}>`,
          to: [recovery],
          subject: "Verify your Mailbox Unlimited recovery email",
          text: `Your verification code is ${code}. It expires in 15 minutes.`,
        }).catch((error) => console.error("Verification email failed", error));
    } else if (!recovery) {
      await env.DB.prepare(
        "UPDATE auth_settings SET recovery_email=NULL,recovery_verified=0,pending_recovery_email=NULL WHERE id=1",
      ).run();
    }
    return json({ ok: true, verificationRequired });
  }
  if (path === "/api/account/recovery/verify" && req.method === "POST") {
    const b = await req.json<{ code?: string }>();
    const saved = await env.DB.prepare(
      "SELECT email,code_hash,expires_at FROM recovery_verifications WHERE id=1",
    ).first<{ email: string; code_hash: string; expires_at: string }>();
    if (
      !saved ||
      Date.parse(saved.expires_at) < Date.now() ||
      (await sign((b.code || "").trim(), env.SESSION_SECRET)) !==
        saved.code_hash
    )
      return json({ error: "Invalid or expired verification code" }, 400);
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE auth_settings SET recovery_email=?,recovery_verified=1,pending_recovery_email=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=1",
      ).bind(saved.email),
      env.DB.prepare("DELETE FROM recovery_verifications WHERE id=1"),
    ]);
    return json({ ok: true, email: saved.email });
  }
  if (path === "/api/mailboxes" && req.method === "GET")
    return json({
      mailboxes: (
        await env.DB.prepare(
          "SELECT id,address,display_name,active,created_at FROM mailboxes WHERE active=1 ORDER BY address",
        ).all<{ address: string }>()
      ).results.filter((mailbox) => canAccessMailbox(auth, mailbox.address)),
    });
  if (path === "/api/domains" && req.method === "GET")
    {
      const rows = (
        await env.DB.prepare(
          "SELECT id,name,is_primary,sending_confirmed,created_at FROM domains WHERE active=1 ORDER BY is_primary DESC,name",
        ).all<{
          id: number;
          name: string;
          is_primary: number;
          sending_confirmed: number;
          created_at: string;
        }>()
      ).results.filter((domain) =>
        auth.role === "admin" ? true : auth.domains.has(domain.name),
      );
      const inboundCounts = (
        await env.DB.prepare(
          "SELECT LOWER(SUBSTR(mailbox,INSTR(mailbox,'@')+1)) AS domain,COUNT(*) AS message_count FROM messages WHERE direction='inbound' GROUP BY domain",
        ).all<{ domain: string; message_count: number }>()
      ).results;
      const inboundByDomain = new Map(
        inboundCounts.map((item) => [item.domain, item.message_count]),
      );
      const domains = await Promise.all(
        rows.map(async (domain) => {
          let routingStatus: "connected" | "missing" | "unknown" = "unknown";
          try {
            const response = await fetch(
              `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain.name)}&type=MX`,
              { headers: { accept: "application/dns-json" } },
            );
            if (response.ok) {
              const dns = await response.json<{
                Answer?: Array<{ data?: string }>;
              }>();
              routingStatus = (dns.Answer || []).some((answer) =>
                (answer.data || "").toLowerCase().includes(".mx.cloudflare.net"),
              )
                ? "connected"
                : "missing";
            }
          } catch (error) {
            console.error(`Could not check MX for ${domain.name}`, error);
          }
          const resendStatus = domain.sending_confirmed ? "confirmed" : "not_added";
          return {
            ...domain,
            routing_status: routingStatus,
            receiving_status:
              (inboundByDomain.get(domain.name) || 0) > 0
                ? "confirmed"
                : "untested",
            resend_status: resendStatus,
            connected:
              routingStatus === "connected" &&
              (inboundByDomain.get(domain.name) || 0) > 0 &&
              resendStatus === "confirmed",
          };
        }),
      );
      return json({
        domains,
        routing_automation: Boolean(env.CLOUDFLARE_API_TOKEN),
      });
    }
  if (path === "/api/domains" && req.method === "POST") {
    const b = await req.json<{ domain?: string }>();
    const domain = cleanDomain(b.domain || "");
    if (!validDomain(domain))
      return json({ error: "Enter a valid domain such as example.org" }, 400);
    await env.DB.prepare(
      "INSERT INTO domains(name,active,is_primary) VALUES(?,1,0) ON CONFLICT(name) DO UPDATE SET active=1",
    )
      .bind(domain)
      .run();
    let routingSync;
    try {
      routingSync = await syncCloudflareRouting(domain, env);
    } catch (error) {
      routingSync = {
        status: "failed" as const,
        message: (error as Error).message,
      };
    }
    return json({ ok: true, domain, routing_sync: routingSync }, 201);
  }
  const domainSyncMatch = path.match(/^\/api\/domains\/(\d+)\/sync-routing$/);
  if (domainSyncMatch && req.method === "POST") {
    const domain = await env.DB.prepare(
      "SELECT name FROM domains WHERE id=? AND active=1",
    )
      .bind(Number(domainSyncMatch[1]))
      .first<{ name: string }>();
    if (!domain) return json({ error: "Domain not found" }, 404);
    try {
      return json({
        ok: true,
        domain: domain.name,
        routing_sync: await syncCloudflareRouting(domain.name, env),
      });
    } catch (error) {
      return json({ error: (error as Error).message }, 502);
    }
  }
  const domainMatch = path.match(/^\/api\/domains\/(\d+)$/);
  if (domainMatch && req.method === "DELETE") {
    const domain = await env.DB.prepare(
      "SELECT name,is_primary FROM domains WHERE id=? AND active=1",
    )
      .bind(Number(domainMatch[1]))
      .first<{ name: string; is_primary: number }>();
    if (!domain) return json({ error: "Domain not found" }, 404);
    if (domain.is_primary)
      return json({ error: "The primary domain cannot be removed" }, 409);
    const mailbox = await env.DB.prepare(
      "SELECT 1 FROM mailboxes WHERE active=1 AND LOWER(SUBSTR(address,INSTR(address,'@')+1))=? LIMIT 1",
    )
      .bind(domain.name)
      .first();
    if (mailbox)
      return json(
        { error: "Remove this domain's active mailboxes first" },
        409,
      );
    await env.DB.prepare("UPDATE domains SET active=0 WHERE id=?")
      .bind(Number(domainMatch[1]))
      .run();
    return json({ ok: true });
  }
  if (path === "/api/mailboxes" && req.method === "POST") {
    const b = await req.json<{ address?: string; displayName?: string }>();
    const address = cleanAddress(b.address || "");
    if (!validAddress(address))
      return json({ error: "Enter a valid email address" }, 400);
    const domain = address.split("@")[1];
    if (!canAccessMailbox(auth, address))
      return json({ error: "You can only add mailboxes on your own domains" }, 403);
    const allowedDomain = await env.DB.prepare(
      "SELECT 1 FROM domains WHERE name=? AND active=1",
    )
      .bind(domain)
      .first();
    if (!allowedDomain)
      return json({ error: "Add this domain before creating its mailbox" }, 400);
    const existing = await env.DB.prepare(
      "SELECT id,active FROM mailboxes WHERE address=?",
    )
      .bind(address)
      .first<{ id: number; active: number }>();
    if (existing && !existing.active) {
      await purgeMailboxData(env, address);
      await env.DB.prepare("DELETE FROM mailboxes WHERE id=?")
        .bind(existing.id)
        .run();
    }
    await env.DB.prepare(
      "INSERT INTO mailboxes(address,display_name,active) VALUES(?,?,1) ON CONFLICT(address) DO UPDATE SET display_name=excluded.display_name,active=1",
    )
      .bind(address, (b.displayName || "").trim())
      .run();
    return json({ ok: true }, 201);
  }
  if (path === "/api/me/password" && req.method === "POST") {
    if (auth.role !== "user")
      return json({ error: "The admin password is changed under Account security" }, 400);
    const b = await req.json<{ current?: string; password?: string }>();
    if ((b.password || "").length < 10)
      return json({ error: "Use a password of at least 10 characters" }, 400);
    const row = await env.DB.prepare(
      "SELECT password_hash,password_salt FROM users WHERE id=?",
    )
      .bind(auth.uid)
      .first<{ password_hash: string; password_salt: string }>();
    if (
      !row ||
      (await passwordHash(b.current || "", row.password_salt)) !== row.password_hash
    )
      return json({ error: "Your current password is incorrect" }, 400);
    const salt = newSalt();
    await env.DB.prepare(
      "UPDATE users SET password_hash=?,password_salt=? WHERE id=?",
    )
      .bind(await passwordHash(b.password!, salt), salt, auth.uid)
      .run();
    return json({ ok: true });
  }
  const activeDomainNames = async () =>
    new Set(
      (
        await env.DB.prepare("SELECT name FROM domains WHERE active=1").all<{
          name: string;
        }>()
      ).results.map((row) => row.name),
    );
  const setUserDomains = async (userId: number, wanted: string[]) => {
    const valid = await activeDomainNames();
    const chosen = [...new Set(wanted.map(cleanDomain))].filter((name) =>
      valid.has(name),
    );
    await env.DB.batch([
      env.DB.prepare("DELETE FROM user_domains WHERE user_id=?").bind(userId),
      ...chosen.map((name) =>
        env.DB.prepare(
          "INSERT INTO user_domains(user_id,domain) VALUES(?,?)",
        ).bind(userId, name),
      ),
    ]);
    return chosen;
  };
  if (path === "/api/users" && req.method === "GET") {
    const people = (
      await env.DB.prepare(
        "SELECT id,email,name,active,created_at FROM users ORDER BY email",
      ).all<{ id: number; email: string; name: string; active: number; created_at: string }>()
    ).results;
    const links = (
      await env.DB.prepare("SELECT user_id,domain FROM user_domains").all<{
        user_id: number;
        domain: string;
      }>()
    ).results;
    return json({
      users: people.map((person) => ({
        ...person,
        domains: links
          .filter((link) => link.user_id === person.id)
          .map((link) => link.domain)
          .sort(),
      })),
    });
  }
  if (path === "/api/users" && req.method === "POST") {
    const b = await req.json<{
      email?: string;
      name?: string;
      password?: string;
      domains?: string[];
    }>();
    const email = cleanAddress(b.email || "");
    if (!validAddress(email))
      return json({ error: "Enter a valid email address" }, 400);
    if ((b.password || "").length < 10)
      return json({ error: "Use a password of at least 10 characters" }, 400);
    if (
      await env.DB.prepare("SELECT 1 FROM users WHERE email=?").bind(email).first()
    )
      return json({ error: "A user with this email already exists" }, 409);
    const salt = newSalt();
    const created = await env.DB.prepare(
      "INSERT INTO users(email,name,password_hash,password_salt) VALUES(?,?,?,?) RETURNING id",
    )
      .bind(
        email,
        (b.name || "").trim().slice(0, 120),
        await passwordHash(b.password!, salt),
        salt,
      )
      .first<{ id: number }>();
    const domains = await setUserDomains(created!.id, b.domains || []);
    return json({ ok: true, id: created!.id, domains }, 201);
  }
  const userMatch = path.match(/^\/api\/users\/(\d+)$/);
  if (userMatch && req.method === "PATCH") {
    const id = Number(userMatch[1]);
    const b = await req.json<{
      name?: string;
      active?: boolean;
      password?: string;
      domains?: string[];
    }>();
    if (!(await env.DB.prepare("SELECT 1 FROM users WHERE id=?").bind(id).first()))
      return json({ error: "User not found" }, 404);
    if (b.name !== undefined)
      await env.DB.prepare("UPDATE users SET name=? WHERE id=?")
        .bind(b.name.trim().slice(0, 120), id)
        .run();
    if (b.active !== undefined)
      await env.DB.prepare("UPDATE users SET active=? WHERE id=?")
        .bind(b.active ? 1 : 0, id)
        .run();
    if (b.password !== undefined) {
      if (b.password.length < 10)
        return json({ error: "Use a password of at least 10 characters" }, 400);
      const salt = newSalt();
      await env.DB.prepare(
        "UPDATE users SET password_hash=?,password_salt=? WHERE id=?",
      )
        .bind(await passwordHash(b.password, salt), salt, id)
        .run();
    }
    if (b.domains) await setUserDomains(id, b.domains);
    return json({ ok: true });
  }
  if (userMatch && req.method === "DELETE") {
    const id = Number(userMatch[1]);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM user_domains WHERE user_id=?").bind(id),
      env.DB.prepare("DELETE FROM users WHERE id=?").bind(id),
    ]);
    return json({ ok: true });
  }
  if (path === "/api/mailbox-copies" && req.method === "GET") {
    const mailbox = cleanAddress(url.searchParams.get("mailbox") || "");
    const rows = (
      await env.DB.prepare(
        "SELECT copy_to FROM mailbox_copies WHERE mailbox=? ORDER BY created_at",
      )
        .bind(mailbox)
        .all<{ copy_to: string }>()
    ).results;
    return json({ copies: rows.map((row) => row.copy_to) });
  }
  if (path === "/api/mailbox-copies" && req.method === "POST") {
    const b = await req.json<{ mailbox?: string; copyTo?: string }>();
    const mailbox = cleanAddress(b.mailbox || "");
    const copyTo = cleanAddress(b.copyTo || "");
    if (!validAddress(copyTo))
      return json({ error: "Enter a valid email address" }, 400);
    if (copyTo === mailbox)
      return json({ error: "A mailbox cannot send copies to itself" }, 400);
    const exists = await env.DB.prepare(
      "SELECT 1 FROM mailboxes WHERE address=? AND active=1",
    )
      .bind(mailbox)
      .first();
    if (!exists) return json({ error: "Mailbox not found" }, 404);
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM mailbox_copies WHERE mailbox=?",
    )
      .bind(mailbox)
      .first<{ n: number }>();
    if ((count?.n || 0) >= 10)
      return json({ error: "A mailbox can send copies to up to 10 addresses" }, 400);
    await env.DB.prepare(
      "INSERT OR IGNORE INTO mailbox_copies(mailbox,copy_to) VALUES(?,?)",
    )
      .bind(mailbox, copyTo)
      .run();
    return json({ ok: true }, 201);
  }
  if (path === "/api/mailbox-copies" && req.method === "DELETE") {
    const mailbox = cleanAddress(url.searchParams.get("mailbox") || "");
    const copyTo = cleanAddress(url.searchParams.get("copyTo") || "");
    await env.DB.prepare(
      "DELETE FROM mailbox_copies WHERE mailbox=? AND copy_to=?",
    )
      .bind(mailbox, copyTo)
      .run();
    return json({ ok: true });
  }
  const mailboxMatch = path.match(/^\/api\/mailboxes\/(\d+)$/);
  if (mailboxMatch && req.method === "DELETE") {
    const mailbox = await env.DB.prepare(
      "SELECT address FROM mailboxes WHERE id=? AND active=1",
    )
      .bind(Number(mailboxMatch[1]))
      .first<{ address: string }>();
    if (!mailbox) return json({ error: "Mailbox not found" }, 404);
    const purged = await purgeMailboxData(env, mailbox.address);
    await env.DB.prepare("DELETE FROM mailbox_copies WHERE mailbox=?")
      .bind(mailbox.address)
      .run();
    await env.DB.prepare("DELETE FROM mailboxes WHERE id=? AND address=?")
      .bind(Number(mailboxMatch[1]), mailbox.address)
      .run();
    return json({ ok: true, purged });
  }
  if (path === "/api/storage" && req.method === "GET") {
    const domain = cleanDomain(url.searchParams.get("domain") || "");
    // Admins can measure one domain or everything; users only their own.
    const scope: string[] | null =
      auth.role === "admin"
        ? domain
          ? [domain]
          : null
        : domain
          ? auth.domains.has(domain)
            ? [domain]
            : []
          : [...auth.domains];
    const storageSql = `SELECT COALESCE(SUM(LENGTH(subject)+LENGTH(text_body)+LENGTH(html_body)+LENGTH(from_address)+LENGTH(to_addresses)+LENGTH(cc_addresses)+COALESCE((SELECT SUM(size) FROM attachments WHERE attachments.message_id=messages.id),0)),0) AS bytes, COUNT(*) AS messages FROM messages${scope ? ` WHERE LOWER(SUBSTR(mailbox,INSTR(mailbox,'@')+1)) IN (${scope.map(() => "?").join(",") || "''"})` : ""}`;
    const usage = scope
      ? await env.DB.prepare(storageSql)
          .bind(...scope)
          .first<{ bytes: number; messages: number }>()
      : await env.DB.prepare(storageSql).first<{
          bytes: number;
          messages: number;
        }>();
    return json({
      bytes: usage?.bytes || 0,
      messages: usage?.messages || 0,
      limit: 500 * 1024 * 1024,
    });
  }
  const messageAttachments = path.match(
    /^\/api\/messages\/([^/]+)\/attachments$/,
  );
  if (messageAttachments && req.method === "GET") {
    if (!(await canAccessMessage(env, auth, messageAttachments[1])))
      return json({ error: "Message not found" }, 404);
    const rows = await env.DB.prepare(
      "SELECT id,filename,content_type,size FROM attachments WHERE message_id=? ORDER BY created_at",
    )
      .bind(messageAttachments[1])
      .all();
    return json({ attachments: rows.results });
  }
  const attachmentMatch = path.match(/^\/api\/attachments\/([^/]+)$/);
  if (attachmentMatch && req.method === "GET") {
    const item = await env.DB.prepare(
      "SELECT filename,content_type,storage_key,message_id FROM attachments WHERE id=?",
    )
      .bind(attachmentMatch[1])
      .first<{
        filename: string;
        content_type: string;
        storage_key: string;
        message_id: string;
      }>();
    if (!item || !(await canAccessMessage(env, auth, item.message_id)))
      return json({ error: "Attachment not found" }, 404);
    const content = await env.ATTACHMENTS.get(item.storage_key, "arrayBuffer");
    if (!content)
      return json({ error: "Attachment content is unavailable" }, 404);
    return new Response(content, {
      headers: {
        "content-type": item.content_type,
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(item.filename)}`,
        "cache-control": "private, no-store",
      },
    });
  }
  if (path === "/api/messages" && req.method === "GET") {
    const mailbox = cleanAddress(url.searchParams.get("mailbox") || "");
    if (!canAccessMailbox(auth, mailbox))
      return json({ error: "You do not have access to this mailbox" }, 403);
    const folder = url.searchParams.get("folder") || "inbox";
    const where =
      folder === "trash"
        ? "is_deleted=1"
        : folder === "starred"
          ? "is_starred=1 AND is_deleted=0"
          : folder === "spam"
            ? "direction='inbound' AND is_spam=1 AND is_deleted=0"
            : folder === "sent"
              ? "direction='sent' AND is_deleted=0"
              : "direction='inbound' AND is_spam=0 AND is_deleted=0";
    const query = `SELECT messages.id,mailbox,direction,from_name,from_address,to_addresses,cc_addresses,subject,text_body,html_body,message_id,in_reply_to,received_at,is_read,is_starred,is_spam,attachment_notice,(SELECT COUNT(*) FROM attachments WHERE attachments.message_id=messages.id) AS attachment_count FROM messages WHERE mailbox=? AND ${where} ORDER BY received_at DESC LIMIT ?`;
    // Page size grows as the person asks for older mail. Fetch one extra row
    // to know whether anything older remains.
    const requested = Number.parseInt(url.searchParams.get("limit") || "", 10);
    const limit = Math.min(
      Math.max(Number.isFinite(requested) ? requested : 100, 1),
      2000,
    );
    const stmt = env.DB.prepare(query);
    const result = await stmt.bind(mailbox, limit + 1).all();
    const rows = result.results;
    return json({
      messages: rows.slice(0, limit),
      hasMore: rows.length > limit,
    });
  }
  if (path === "/api/messages/bulk" && req.method === "POST") {
    const b = await req.json<{ ids?: string[]; permanent?: boolean }>();
    let ids = [...new Set((b.ids || []).filter((id) => typeof id === "string"))].slice(
      0,
      100,
    );
    if (auth.role === "user" && ids.length) {
      // Keep only messages that belong to this person's domains.
      const owned = await env.DB.prepare(
        `SELECT id,mailbox FROM messages WHERE id IN (${ids.map(() => "?").join(",")})`,
      )
        .bind(...ids)
        .all<{ id: string; mailbox: string }>();
      ids = owned.results
        .filter((row) => canAccessMailbox(auth, row.mailbox))
        .map((row) => row.id);
    }
    if (!ids.length) return json({ error: "Select at least one message" }, 400);
    const placeholders = ids.map(() => "?").join(",");
    if (!b.permanent) {
      const result = await env.DB.prepare(
        `UPDATE messages SET is_deleted=1 WHERE id IN (${placeholders}) AND is_deleted=0`,
      )
        .bind(...ids)
        .run();
      return json({ ok: true, changed: result.meta.changes });
    }
    const stored = await env.DB.prepare(
      `SELECT attachments.storage_key FROM attachments JOIN messages ON messages.id=attachments.message_id WHERE messages.id IN (${placeholders}) AND messages.is_deleted=1`,
    )
      .bind(...ids)
      .all<{ storage_key: string }>();
    await Promise.all(
      stored.results.map((attachment) =>
        env.ATTACHMENTS.delete(attachment.storage_key),
      ),
    );
    const results = await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM attachments WHERE message_id IN (SELECT id FROM messages WHERE id IN (${placeholders}) AND is_deleted=1)`,
      ).bind(...ids),
      env.DB.prepare(
        `DELETE FROM messages WHERE id IN (${placeholders}) AND is_deleted=1`,
      ).bind(...ids),
    ]);
    return json({ ok: true, changed: results[1].meta.changes });
  }
  const match = path.match(/^\/api\/messages\/([^/]+)$/);
  if (
    match &&
    (req.method === "PATCH" || req.method === "DELETE") &&
    !(await canAccessMessage(env, auth, match[1]))
  )
    return json({ error: "Message not found" }, 404);
  if (match && req.method === "PATCH") {
    const b = await req.json<{
      read?: boolean;
      starred?: boolean;
      deleted?: boolean;
      spam?: boolean;
    }>();
    const fields: string[] = [];
    const vals: (number | string)[] = [];
    for (const [k, v] of [
      ["is_read", b.read],
      ["is_starred", b.starred],
      ["is_deleted", b.deleted],
      ["is_spam", b.spam],
    ] as const)
      if (v !== undefined) {
        fields.push(`${k}=?`);
        vals.push(v ? 1 : 0);
      }
    if (fields.length)
      await env.DB.prepare(`UPDATE messages SET ${fields.join(",")} WHERE id=?`)
        .bind(...vals, match[1])
        .run();
    return json({ ok: true });
  }
  if (match && req.method === "DELETE") {
    const message = await env.DB.prepare(
      "SELECT id FROM messages WHERE id=? AND is_deleted=1",
    )
      .bind(match[1])
      .first();
    if (!message)
      return json(
        { error: "Only messages in Trash can be permanently deleted" },
        409,
      );
    const stored = await env.DB.prepare(
      "SELECT storage_key FROM attachments WHERE message_id=?",
    )
      .bind(match[1])
      .all<{ storage_key: string }>();
    await Promise.all(
      stored.results.map((attachment) =>
        env.ATTACHMENTS.delete(attachment.storage_key),
      ),
    );
    await env.DB.batch([
      env.DB.prepare("DELETE FROM attachments WHERE message_id=?").bind(match[1]),
      env.DB.prepare("DELETE FROM messages WHERE id=? AND is_deleted=1").bind(match[1]),
    ]);
    return json({ ok: true });
  }
  if (path === "/api/send" && req.method === "POST") {
    const b = await req.json<{
      from: string;
      to: string;
      cc?: string;
      subject: string;
      text: string;
      html?: string;
      inReplyTo?: string;
      attachments?: Array<{
        filename: string;
        content: string;
        content_type?: string;
      }>;
    }>();
    const from = cleanAddress(b.from),
      to = b.to.split(",").map(cleanAddress).filter(Boolean),
      cc = (b.cc || "").split(",").map(cleanAddress).filter(Boolean);
    if (
      !validAddress(from) ||
      !to.length ||
      to.length + cc.length > 50 ||
      [...to, ...cc].some((x) => !validAddress(x))
    )
      return json({ error: "Check the sender and recipient addresses" }, 400);
    if (!canAccessMailbox(auth, from))
      return json({ error: "You cannot send from this address" }, 403);
    if (
      (b.subject || "").length > MAX_SUBJECT_LENGTH ||
      (b.text || "").length > MAX_TEXT_LENGTH ||
      (b.html || "").length > MAX_TEXT_LENGTH
    )
      return json({ error: "Message content is too large" }, 413);
    const sender = await env.DB.prepare(
      "SELECT display_name FROM mailboxes WHERE address=? AND active=1",
    )
      .bind(from)
      .first<{ display_name: string }>();
    if (!sender) return json({ error: "Sender mailbox is not active" }, 403);
    if (!canSend(env))
      return json(
        {
          error:
            "Outbound email is not configured yet. Set CF_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Email Sending: Edit) on the Pages project.",
        },
        503,
      );
    const attachments = (b.attachments || []).map((file) => ({
      filename: (file.filename || "attachment").replace(/[\\/\r\n]/g, "_").slice(0, 240),
      content: file.content || "",
      type: (file.content_type || "application/octet-stream").replace(/[\r\n]/g, "").slice(0, 200),
    }));
    if (attachments.length > 10)
      return json({ error: "You can attach up to 10 files" }, 400);
    if (
      attachments.reduce((total, file) => total + file.content.length, 0) >
      38 * 1024 * 1024
    )
      return json(
        { error: "Attachments must be under 28 MB before encoding" },
        413,
      );
    const raw = rawEmail(
      from,
      to,
      cc,
      b.subject || "(no subject)",
      b.text || "",
      b.html || "",
      b.inReplyTo,
    );
    const msgId =
      raw.match(/Message-ID: <([^>]+)>/)?.[1] || crypto.randomUUID();
    const senderName = (
      sender.display_name ||
      from
        .split("@")[0]
        .split(/[._-]+/)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ")
    )
      .replace(/[<>\r\n]/g, "")
      .trim();
    try {
      await sendMail(env, {
        from: `${senderName} <${from}>`,
        to,
        cc,
        subject: b.subject || "(no subject)",
        text: b.text || "",
        html:
          b.html ||
          `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#26344d;white-space:pre-wrap">${escapeHtml(b.text || "")}</div>`,
        attachments,
        replyTo: from,
        headers: {
          ...(b.inReplyTo
            ? { "In-Reply-To": b.inReplyTo, References: b.inReplyTo }
            : {}),
          "X-Entity-Ref-ID": crypto.randomUUID(),
        },
      });
    } catch (error) {
      const err = error as Error & { code?: string };
      console.error("Outbound email rejected", err.code, err.message);
      const domainName = from.split("@")[1];
      const notOnboarded = err.code === "E_SENDER_NOT_VERIFIED";
      const disabled =
        err.code === "10203" || /sending_disabled/i.test(err.message || "");
      return json(
        {
          error: notOnboarded
            ? `${domainName} is not onboarded for sending yet. In Cloudflare go to Email Service > Email Sending > Onboard Domain.`
            : disabled
              ? `Cloudflare has email sending switched off for ${domainName} or this account (error 10203). Open Cloudflare > Email Service > Email Sending and check the domain status and any limit or review notice. This is a Cloudflare setting, not a mailbox problem.`
              : err.message || "The outbound email provider rejected this message",
        },
        502,
      );
    }
    const id = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO messages(id,mailbox,direction,from_name,from_address,to_addresses,cc_addresses,subject,text_body,html_body,message_id,in_reply_to,received_at,is_read) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1)",
      ).bind(
        id,
        from,
        "sent",
        senderName,
        from,
        JSON.stringify(to),
        JSON.stringify(cc),
        b.subject || "(no subject)",
        b.text || "",
        b.html || "",
        msgId,
        b.inReplyTo || null,
        new Date().toISOString(),
      ),
      env.DB.prepare(
        "UPDATE domains SET sending_confirmed=1 WHERE name=? AND active=1",
      ).bind(from.split("@")[1]),
    ]);
    // Keep a copy of every sent attachment so it shows up in the Sent folder.
    const sentNotices: string[] = [];
    for (const file of attachments) {
      if (!file.content) continue;
      const attachmentId = crypto.randomUUID();
      const storageKey = `${from}/${id}/${attachmentId}`;
      try {
        const binary = Uint8Array.from(atob(file.content), (c) => c.charCodeAt(0));
        await env.ATTACHMENTS.put(storageKey, binary);
        await env.DB.prepare(
          "INSERT INTO attachments(id,message_id,filename,content_type,size,storage_key) VALUES(?,?,?,?,?,?)",
        )
          .bind(attachmentId, id, file.filename, file.type, binary.byteLength, storageKey)
          .run();
      } catch (error) {
        await env.ATTACHMENTS.delete(storageKey).catch(() => {});
        sentNotices.push(`${file.filename} was sent but a copy could not be saved.`);
        console.error("Could not store sent attachment", error);
      }
    }
    if (sentNotices.length)
      await env.DB.prepare("UPDATE messages SET attachment_notice=? WHERE id=?")
        .bind(sentNotices.join(" "), id)
        .run();
    return json({ ok: true, id });
  }
  return json({ error: "Not found" }, 404);
}

export default {
  async fetch(req: Request, env: Env) {
    try {
      if (new URL(req.url).pathname.startsWith("/api/")) return await api(req, env);
      const response = await env.ASSETS.fetch(req);
      const headers = new Headers(response.headers);
      headers.set("x-content-type-options", "nosniff");
      headers.set("referrer-policy", "strict-origin-when-cross-origin");
      headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
      headers.set("x-frame-options", "DENY");
      if ((headers.get("content-type") || "").includes("text/html")) {
        headers.set("cache-control", "no-cache");
        headers.set(
          "content-security-policy",
          "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; frame-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
        );
      }
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch (e) {
      console.error(e);
      return json(
        { error: e instanceof Error ? e.message : "Unexpected error" },
        500,
      );
    }
  },
  async email(message: ForwardableEmailMessage, env: Env) {
    const recipient = cleanAddress(message.to);
    const envelopeFrom = cleanAddress(message.from || "");
    const spam = inboundSpamClassification(message);
    const mailbox = await resolveInboundMailbox(env, recipient);
    if (!mailbox) {
      await recordInboundEvent(env, {
        recipient,
        envelopeFrom,
        status: "rejected",
        detail: "Mailbox does not exist",
        rawSize: message.rawSize,
      });
      message.setReject("Mailbox does not exist");
      return;
    }
    if (message.rawSize > MAX_INBOUND_BYTES) {
      await recordInboundEvent(env, {
        recipient,
        mailbox,
        envelopeFrom,
        status: "rejected",
        detail: "Message exceeds inbound size limit",
        rawSize: message.rawSize,
      });
      message.setReject("Message is larger than this mailbox allows");
      return;
    }
    let raw: ArrayBuffer;
    try {
      raw = await new Response(message.raw).arrayBuffer();
    } catch (error) {
      await recordInboundEvent(env, {
        recipient,
        mailbox,
        envelopeFrom,
        status: "error",
        detail: `Could not read message: ${error instanceof Error ? error.message : "unknown error"}`,
        rawSize: message.rawSize,
      });
      throw error;
    }

    let parsed;
    let parseFallbackDetail = "";
    try {
      parsed = await new PostalMime({
        maxHeadersSize: 256 * 1024,
        maxNestingDepth: 30,
        maxRfc822NestingDepth: 3,
      }).parse(raw);
    } catch (error) {
      parseFallbackDetail =
        error instanceof Error ? error.message : "Unknown MIME parsing error";
      const fallbackSubject = rawHeader(raw, "subject") || "(message format warning)";
      const fallbackMessageId = rawHeader(raw, "message-id") || undefined;
      parsed = {
        from: { address: envelopeFrom, name: "" },
        to: [{ address: recipient, name: "" }],
        cc: [],
        subject: fallbackSubject,
        text: "This email was received, but its original formatting could not be decoded. The mailbox administrator can use the delivery event to investigate it.",
        html: "",
        messageId: fallbackMessageId,
        inReplyTo: undefined,
        attachments: [],
      };
      console.error("Inbound MIME parse failed; storing fallback message", {
        recipient,
        envelopeFrom,
        error: parseFallbackDetail,
      });
    }
    if (parsed.messageId) {
      const duplicate = await env.DB.prepare(
        "SELECT 1 FROM messages WHERE mailbox=? AND message_id=? AND direction='inbound' LIMIT 1",
      )
        .bind(mailbox, parsed.messageId)
        .first();
      if (duplicate) {
        await recordInboundEvent(env, {
          recipient,
          mailbox,
          envelopeFrom,
          subject: parsed.subject,
          messageId: parsed.messageId,
          status: "duplicate",
          rawSize: message.rawSize,
        });
        return;
      }
    }
    const id = crypto.randomUUID();
    // Render the parser's plain-text part in the UI. The original HTML remains in
    // Avoid active content from untrusted email in the web app.
    await env.DB.prepare(
      "INSERT INTO messages(id,mailbox,direction,from_name,from_address,to_addresses,cc_addresses,subject,text_body,html_body,raw_key,message_id,in_reply_to,received_at,is_spam) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
      .bind(
        id,
        mailbox,
        "inbound",
        (parsed.from?.name || "").replace(/[\r\n]/g, " ").trim().slice(0, 200),
        parsed.from?.address || message.from,
        JSON.stringify(parsed.to?.map((x) => x.address) || [mailbox]),
        JSON.stringify(parsed.cc?.map((x) => x.address) || []),
        (parsed.subject || "(no subject)").slice(0, MAX_SUBJECT_LENGTH),
        (parsed.text || "").slice(0, MAX_TEXT_LENGTH),
        (parsed.html || "").slice(0, MAX_HTML_LENGTH),
        null,
        parsed.messageId || null,
        parsed.inReplyTo || null,
        new Date().toISOString(),
        spam.isSpam ? 1 : 0,
      )
      .run();
    let storedAttachmentBytes = 0;
    const attachmentNotices: string[] = [];
    if ((parsed.attachments || []).length > MAX_INBOUND_ATTACHMENTS)
      attachmentNotices.push(
        `Only the first ${MAX_INBOUND_ATTACHMENTS} attachments were processed.`,
      );
    for (const file of (parsed.attachments || []).slice(
      0,
      MAX_INBOUND_ATTACHMENTS,
    )) {
      if (!file.content) continue;
      const binary =
        typeof file.content === "string"
          ? new TextEncoder().encode(file.content)
          : file.content;
      if (
        binary.byteLength > 25 * 1024 * 1024 ||
        storedAttachmentBytes + binary.byteLength > MAX_STORED_ATTACHMENTS_BYTES
      ) {
        attachmentNotices.push(
          `${file.filename || "An attachment"} was skipped because the attachment limit was exceeded.`,
        );
        continue;
      }
      const attachmentId = crypto.randomUUID();
      const storageKey = `${mailbox}/${id}/${attachmentId}`;
      try {
        await env.ATTACHMENTS.put(storageKey, binary);
        await env.DB.prepare(
          "INSERT INTO attachments(id,message_id,filename,content_type,size,storage_key) VALUES(?,?,?,?,?,?)",
        )
          .bind(
            attachmentId,
            id,
            (file.filename || "attachment").replace(/[\\/\r\n]/g, "_").slice(0, 240),
            file.mimeType || "application/octet-stream",
            binary.byteLength,
            storageKey,
          )
          .run();
        storedAttachmentBytes += binary.byteLength;
      } catch (error) {
        await env.ATTACHMENTS.delete(storageKey).catch(() => {});
        attachmentNotices.push(
          `${file.filename || "An attachment"} could not be stored.`,
        );
        console.error("Could not store inbound attachment", error);
      }
    }
    if (attachmentNotices.length)
      await env.DB.prepare(
        "UPDATE messages SET attachment_notice=? WHERE id=?",
      )
        .bind(attachmentNotices.join(" "), id)
        .run();
    await recordInboundEvent(env, {
      recipient,
      mailbox,
      envelopeFrom,
      subject: parsed.subject,
      messageId: parsed.messageId,
      status: parseFallbackDetail ? "parse_fallback" : "stored",
      detail: [parseFallbackDetail, spam.reason ? `Spam: ${spam.reason}` : ""]
        .filter(Boolean)
        .join("; "),
      rawSize: message.rawSize,
    });
    // Forward a copy to any outside addresses configured for this mailbox.
    // Destinations must be verified in Email Routing > Destination addresses.
    if (!spam.isSpam) {
      const copies = await env.DB.prepare(
        "SELECT copy_to FROM mailbox_copies WHERE mailbox=?",
      )
        .bind(mailbox)
        .all<{ copy_to: string }>()
        .catch(() => ({ results: [] as Array<{ copy_to: string }> }));
      for (const { copy_to } of copies.results) {
        try {
          await message.forward(copy_to);
        } catch (error) {
          console.error("Could not forward a copy", mailbox, copy_to, error);
        }
      }
    }
  },
} satisfies ExportedHandler<Env>;

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowLeft,
  CheckCircle2,
  Forward as ForwardIcon,
  Inbox,
  LogOut,
  Mail,
  Menu,
  Paperclip,
  Plus,
  RefreshCw,
  Reply as ReplyIcon,
  Search,
  Send,
  Settings as SettingsIcon,
  ShieldAlert,
  Star,
  Trash2,
  X,
} from "lucide-react";
import "./styles.css";
import "./extras.css";

type Box = { id: number; address: string; display_name: string };
type MailDomain = {
  id: number;
  name: string;
  is_primary: number;
  created_at: string;
  routing_status: "connected" | "missing" | "unknown";
  receiving_status: "confirmed" | "untested";
  resend_status:
    | "verified"
    | "confirmed"
    | "pending"
    | "not_added"
    | "unknown";
  connected: boolean;
};
type RoutingSync = {
  status: "configured" | "token_required" | "failed";
  worker?: string;
  dns_warning?: string;
  message?: string;
};
type Msg = {
  id: string;
  mailbox: string;
  direction: string;
  from_name?: string;
  from_address: string;
  to_addresses: string;
  cc_addresses: string;
  subject: string;
  text_body: string;
  html_body: string;
  message_id?: string;
  received_at: string;
  is_read: number;
  is_starred: number;
  is_spam: number;
  attachment_count?: number;
  attachment_notice?: string;
};
type ReceivedAttachment = {
  id: string;
  filename: string;
  content_type: string;
  size: number;
};
type Upload = {
  filename: string;
  content: string;
  content_type: string;
  size: number;
};
const api = async (path: string, init?: RequestInit) => {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 30000);
  const upstream = init?.signal;
  const abort = () => controller.abort();
  if (upstream?.aborted) controller.abort();
  else upstream?.addEventListener("abort", abort, { once: true });
  try {
    const r = await fetch(path, {
      cache: "no-store",
      ...init,
      signal: controller.signal,
      headers: { "content-type": "application/json", ...(init?.headers || {}) },
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "Request failed");
    return d;
  } catch (error) {
    if (controller.signal.aborted && !upstream?.aborted)
      throw new Error("The request timed out. Check your connection and try again.");
    throw error;
  } finally {
    window.clearTimeout(timeout);
    upstream?.removeEventListener("abort", abort);
  }
};
const glyphs: Record<string, string> = {
  inbox: "▣",
  sent: "↗",
  starred: "☆",
  spam: "!",
  trash: "⌫",
  settings: "⚙",
  compose: "＋",
  search: "⌕",
  menu: "☰",
};
const Icon = ({ name }: { name: string }) => (
  <span className="icon" aria-hidden>
    {glyphs[name]}
  </span>
);
const iconMap: Record<string, React.ElementType> = {
  inbox: Inbox,
  sent: Send,
  starred: Star,
  spam: ShieldAlert,
  trash: Trash2,
  settings: SettingsIcon,
  compose: Plus,
  search: Search,
  menu: Menu,
};
const LucideIcon = ({ name }: { name: string }) => {
  const C = iconMap[name] || Mail;
  return <C className="icon" size={18} strokeWidth={1.9} aria-hidden />;
};
const readable = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1048576
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1048576).toFixed(1)} MB`;
const addresses = (value: string) => {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};
const friendlyAddress = (value: string) =>
  value
    .split("@")[0]
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
const senderLabel = (message: Msg) =>
  message.direction === "sent"
    ? `To: ${addresses(message.to_addresses)[0] || "Unknown recipient"}`
    : message.from_name?.trim() || friendlyAddress(message.from_address) || message.from_address;
const senderInitials = (message: Msg) =>
  (message.from_name?.trim() || friendlyAddress(message.from_address) || "?")
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
const listDate = (value: string) => {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString())
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (date.getFullYear() === now.getFullYear())
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
};
const emailDocument = (html: string) => {
  const safeHead = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline' https:; img-src data: https:; font-src data: https:; media-src data: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"><base target="_blank"><style>html{color-scheme:light}body{margin:0;padding:24px 28px;overflow-wrap:anywhere;font:15px/1.65 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#26344d}a{color:#1f63d6}img{max-width:100%;height:auto}table{max-width:100%}blockquote{margin:12px 0!important;padding-left:14px!important;border-left:3px solid #d5deec!important;color:#5d6b82}pre{white-space:pre-wrap}</style>`;
  if (/<head(?:\s[^>]*)?>/i.test(html))
    return html.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}${safeHead}`);
  return `<!doctype html><html><head>${safeHead}</head><body>${html}</body></html>`;
};
// Scripts never run in this frame (no allow-scripts plus a script-src 'none'
// CSP), so same-origin access is only used to measure the content height.
function EmailFrame({ html, title }: { html: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const [height, setHeight] = useState(200);
  useEffect(() => {
    setHeight(200);
    return () => observer.current?.disconnect();
  }, [html]);
  const fit = () => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    const next = Math.max(
      doc.documentElement.scrollHeight,
      doc.body?.scrollHeight || 0,
    );
    if (next) setHeight(Math.min(Math.max(next, 120), 30000));
  };
  return (
    <iframe
      ref={frame}
      className="email-html-view"
      title={title}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={emailDocument(html)}
      style={{ height }}
      onLoad={() => {
        fit();
        const doc = frame.current?.contentDocument;
        if (!doc) return;
        observer.current?.disconnect();
        observer.current = new ResizeObserver(fit);
        observer.current.observe(doc.documentElement);
        doc.querySelectorAll("img").forEach((img) =>
          img.addEventListener("load", fit),
        );
      }}
    />
  );
}

const transitionPause = () =>
  new Promise<void>((resolve) =>
    window.setTimeout(resolve, 3000 + Math.floor(Math.random() * 2001)),
  );

function LoadingScreen({ label }: { label: string }) {
  return (
    <div className="splash" role="status" aria-live="polite" aria-label={label}>
      <div className="splash-mark">I</div>
      <div className="splash-name">
        Mailbox <b>Unlimited</b>
      </div>
      <div className="splash-dots" aria-hidden>
        <i />
        <i />
        <i />
      </div>
      <small className="splash-status">{label}</small>
    </div>
  );
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    console.error("Mailbox interface failed", error);
  }
  render() {
    if (this.state.failed)
      return (
        <main className="fatal-error">
          <div className="brand-mark">I</div>
          <h1>Mailbox Unlimited needs to reload</h1>
          <p>Your stored messages are safe. Reload the interface to continue.</p>
          <button onClick={() => window.location.reload()}>Reload mailbox</button>
        </main>
      );
    return this.props.children;
  }
}

function Login({
  done,
  startLoading,
  stopLoading,
}: {
  done: () => void;
  startLoading: (label: string) => void;
  stopLoading: () => void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [notice, setNotice] = useState("");
  return (
    <main className="login">
      <div className="login-card">
        <div className="brand-mark">I</div>
        <h1>Welcome to Mailbox</h1>
        <p>Sign in with the email address and password you were given.</p>
        {!recovery ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setError("");
              startLoading("Signing in…");
              try {
                await Promise.all([
                  api("/api/login", {
                    method: "POST",
                    body: JSON.stringify({ password, email }),
                  }),
                  transitionPause(),
                ]);
                done();
              } catch (x) {
                stopLoading();
                setError((x as Error).message);
              }
            }}
          >
            <label>
              Email address
              <input
                autoFocus
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Your own email address"
              />
            </label>
            <label>
              Password
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
              />
            </label>
            {error && <div className="error">{error}</div>}
            <button>Sign in</button>
            <button
              type="button"
              className="link-button"
              onClick={async () => {
                setError("");
                try {
                  const d = await api("/api/recovery/request", {
                    method: "POST",
                    body: JSON.stringify({ email }),
                  });
                  setNotice(d.message);
                  setRecovery(true);
                } catch (x) {
                  setError((x as Error).message);
                }
              }}
            >
              Email me a login code
            </button>
          </form>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setError("");
              startLoading("Verifying and signing in…");
              try {
                await Promise.all([
                  api("/api/recovery/verify", {
                    method: "POST",
                    body: JSON.stringify({ code }),
                  }),
                  transitionPause(),
                ]);
                done();
              } catch (x) {
                stopLoading();
                setError((x as Error).message);
              }
            }}
          >
            <p className="recovery-notice">{notice}</p>
            <label>
              Six-digit login code
              <input
                autoFocus
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                placeholder="000000"
              />
            </label>
            {error && <div className="error">{error}</div>}
            <button>Verify and sign in</button>
            <button
              type="button"
              className="link-button"
              onClick={() => setRecovery(false)}
            >
              Back to password
            </button>
          </form>
        )}
      </div>
    </main>
  );
}

function StorageMeter({ domain }: { domain?: string }) {
  const [usage, setUsage] = useState({
    bytes: 0,
    messages: 0,
    limit: 500 * 1024 * 1024,
  });
  useEffect(() => {
    api(`/api/storage${domain ? `?domain=${encodeURIComponent(domain)}` : ""}`)
      .then(setUsage)
      .catch(() => {});
  }, [domain]);
  const percent = Math.min(100, (usage.bytes / usage.limit) * 100);
  return (
    <div className="storage">
      <div className="storage-label">
        <span>Storage</span>
        <b>{percent < 0.1 ? "<0.1" : percent.toFixed(1)}%</b>
      </div>
      <div className="storage-track">
        <i style={{ width: `${Math.max(percent, 0.5)}%` }} />
      </div>
      <small>
        {readable(usage.bytes)} of 500 MB · {usage.messages} messages
      </small>
    </div>
  );
}

function Compose({
  box,
  reply,
  forward,
  onClose,
  onSent,
}: {
  box: Box;
  reply?: Msg | null;
  forward?: Msg | null;
  onClose: () => void;
  onSent: () => void;
}) {
  const [to, setTo] = useState(reply?.from_address || "");
  const [subject, setSubject] = useState(
    reply
      ? `Re: ${reply.subject.replace(/^Re:\s*/i, "")}`
      : forward
        ? `Fwd: ${forward.subject.replace(/^Fwd:\s*/i, "")}`
        : "",
  );
  const [body, setBody] = useState(
    forward
      ? `\n\n---------- Forwarded message ----------\nFrom: ${forward.from_address}\nDate: ${new Date(forward.received_at).toLocaleString()}\nSubject: ${forward.subject}\nTo: ${JSON.parse(forward.to_addresses).join(", ")}\n\n${forward.text_body}`
      : "",
  );
  const [files, setFiles] = useState<Upload[]>([]);
  const [busy, setBusy] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [attachmentProgress, setAttachmentProgress] = useState(0);
  const [attachmentLabel, setAttachmentLabel] = useState("");
  const [error, setError] = useState("");
  const choose = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files || []);
    e.target.value = "";
    if (!selected.length) return;
    if (files.length + selected.length > 10) {
      setError("You can attach up to 10 files");
      return;
    }
    const selectedSize = selected.reduce((total, file) => total + file.size, 0);
    if (files.reduce((total, file) => total + file.size, 0) + selectedSize > 28 * 1024 * 1024) {
      setError("Attachments must total less than 28 MB");
      return;
    }
    setAttaching(true);
    setAttachmentProgress(0);
    setError("");
    try {
      const added: Upload[] = [];
      let completedBytes = 0;
      for (const file of selected) {
        setAttachmentLabel(
          selected.length > 1
            ? `Attaching ${file.name} (${added.length + 1} of ${selected.length})`
            : `Attaching ${file.name}`,
        );
        const upload = await new Promise<Upload>((resolve, reject) => {
          const reader = new FileReader();
          reader.onprogress = (event) => {
            if (event.lengthComputable && selectedSize > 0) {
              setAttachmentProgress(
                Math.round(((completedBytes + event.loaded) / selectedSize) * 100),
              );
            }
          };
          reader.onload = () =>
            resolve({
              filename: file.name,
              content: String(reader.result).split(",")[1],
              content_type: file.type || "application/octet-stream",
              size: file.size,
            });
          reader.onerror = () => reject(reader.error || new Error("Could not read the attachment"));
          reader.readAsDataURL(file);
        });
        added.push(upload);
        completedBytes += file.size;
        setAttachmentProgress(
          selectedSize > 0
            ? Math.round((completedBytes / selectedSize) * 100)
            : Math.round((added.length / selected.length) * 100),
        );
      }
      setFiles((current) => [...current, ...added]);
    } catch (attachmentError) {
      setError((attachmentError as Error).message || "Could not attach the selected file");
    } finally {
      setAttaching(false);
      setAttachmentLabel("");
    }
  };
  return (
    <div className="compose">
      <div className="compose-head">
        <b>{reply ? "Reply" : forward ? "Forward message" : "New message"}</b>
        <button onClick={onClose} aria-label="Close compose window">
          <X size={18} />
        </button>
      </div>
      <div className="field">
        <span>From</span>
        {box.display_name
          ? `${box.display_name} <${box.address}>`
          : box.address}
      </div>
      <div className="field">
        <span>To</span>
        <input
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder="recipient@example.com"
        />
      </div>
      <div className="field">
        <input
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder="Subject"
        />
      </div>
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="Write your message…"
        autoFocus={!!reply || !!forward}
      />
      {attaching && (
        <div className="attachment-progress" role="status" aria-live="polite">
          <div>
            <Paperclip size={15} />
            <span>{attachmentLabel}</span>
            <b>{attachmentProgress}%</b>
          </div>
          <div className="attachment-progress-track">
            <i style={{ width: `${attachmentProgress}%` }} />
          </div>
        </div>
      )}
      {files.length > 0 && (
        <div className="attachments">
          {files.map((f, i) => (
            <span key={`${f.filename}-${i}`}>
              <Paperclip size={13} /> {f.filename} <small>{readable(f.size)}</small>
              <button
                aria-label={`Remove ${f.filename}`}
                onClick={() => setFiles((x) => x.filter((_, n) => n !== i))}
              >
                <X size={13} />
              </button>
            </span>
          ))}
        </div>
      )}
      {error && <div className="error inline">{error}</div>}
      <div className="compose-foot">
        <button
          disabled={busy || attaching}
          onClick={async () => {
            setBusy(true);
            setError("");
            try {
              await api("/api/send", {
                method: "POST",
                body: JSON.stringify({
                  from: box.address,
                  to,
                  subject,
                  text: body,
                  inReplyTo: reply?.message_id,
                  attachments: files,
                }),
              });
              onSent();
              onClose();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Sending…" : "Send"}
        </button>
        <label className="attach-button" title="Attach files">
          <Paperclip size={18} />
          <input
            type="file"
            multiple
            onChange={choose}
            disabled={busy || attaching}
          />
        </label>
        <small>Up to 10 files · 28 MB total</small>
      </div>
    </div>
  );
}

// Numbered pages with Previous / Next. Long lists collapse to
// 1 … 4 5 6 … 20 so the bar never grows wider than the screen.
function Pager({
  page,
  pageCount,
  onPage,
  extra,
}: {
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
  extra?: React.ReactNode;
}) {
  if (pageCount <= 1 && !extra) return null;
  const shown = new Set<number>([1, pageCount, page - 1, page, page + 1]);
  if (page <= 3) [2, 3, 4].forEach((n) => shown.add(n));
  if (page >= pageCount - 2)
    [pageCount - 1, pageCount - 2, pageCount - 3].forEach((n) => shown.add(n));
  const numbers = [...shown]
    .filter((n) => n >= 1 && n <= pageCount)
    .sort((a, b) => a - b);
  return (
    <nav className="pager" aria-label="Pages">
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        ‹ Previous
      </button>
      {numbers.map((n, i) => (
        <React.Fragment key={n}>
          {i > 0 && n - numbers[i - 1] > 1 && (
            <span className="pager-gap" aria-hidden>
              …
            </span>
          )}
          <button
            type="button"
            className={n === page ? "active" : ""}
            aria-current={n === page ? "page" : undefined}
            onClick={() => onPage(n)}
          >
            {n}
          </button>
        </React.Fragment>
      ))}
      <button
        type="button"
        disabled={page >= pageCount}
        onClick={() => onPage(page + 1)}
      >
        Next ›
      </button>
      {extra}
    </nav>
  );
}

function MailboxCopies({ mailbox }: { mailbox: string }) {
  const [copies, setCopies] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const d = await api(
        `/api/mailbox-copies?mailbox=${encodeURIComponent(mailbox)}`,
      );
      setCopies(d.copies || []);
    } catch {
      /* copies are optional; the list stays empty */
    }
  };
  useEffect(() => {
    void load();
  }, [mailbox]);
  if (!open)
    return (
      <div className="mailbox-copies collapsed">
        <button type="button" onClick={() => setOpen(true)}>
          Copies ({copies.length}) ▾
        </button>
        {copies.length > 0 && <small>{copies.join(", ")}</small>}
      </div>
    );
  return (
    <div className="mailbox-copies">
      <button type="button" className="copies-hide" onClick={() => setOpen(false)}>
        Hide copies ▴
      </button>
      <small>Also send a copy of incoming mail to:</small>
      <div className="copy-chips">
        {copies.map((address) => (
          <span key={address}>
            {address}
            <button
              type="button"
              aria-label={`Stop copying to ${address}`}
              onClick={async () => {
                await api(
                  `/api/mailbox-copies?mailbox=${encodeURIComponent(mailbox)}&copyTo=${encodeURIComponent(address)}`,
                  { method: "DELETE" },
                );
                await load();
              }}
            >
              <X size={12} />
            </button>
          </span>
        ))}
        {!copies.length && <em>No copies. Mail stays in this inbox only.</em>}
      </div>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (!value.trim()) return;
          setBusy(true);
          setError("");
          try {
            await api("/api/mailbox-copies", {
              method: "POST",
              body: JSON.stringify({ mailbox, copyTo: value }),
            });
            setValue("");
            await load();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="name@gmail.com"
          aria-label={`Add a copy address for ${mailbox}`}
        />
        <button disabled={busy}>Add copy</button>
      </form>
      {error && <div className="error inline">{error}</div>}
      <small className="copy-note">
        Each address must be verified in Cloudflare: Email Routing → Destination addresses.
      </small>
    </div>
  );
}

function ChangeMyPassword() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  return (
    <form
      className="settings-card add"
      onSubmit={async (event) => {
        event.preventDefault();
        setError("");
        setMessage("");
        try {
          await api("/api/me/password", {
            method: "POST",
            body: JSON.stringify({ current, password: next }),
          });
          setCurrent("");
          setNext("");
          setMessage("Your password was changed.");
        } catch (e) {
          setError((e as Error).message);
        }
      }}
    >
      <h3>Change my password</h3>
      <label>
        Current password
        <input
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
      </label>
      <label>
        New password (at least 10 characters)
        <input
          type="password"
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
      </label>
      {error && <div className="error">{error}</div>}
      {message && <div className="success">{message}</div>}
      <button>Change password</button>
    </form>
  );
}

type TeamUser = {
  id: number;
  email: string;
  name: string;
  active: number;
  domains: string[];
};

function UsersAdmin({ domains }: { domains: MailDomain[] }) {
  const [users, setUsers] = useState<TeamUser[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [resetting, setResetting] = useState<number | null>(null);
  const [resetValue, setResetValue] = useState("");
  const load = async () => {
    try {
      setUsers((await api("/api/users")).users);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    void load();
  }, []);
  const patch = async (id: number, body: object, done?: string) => {
    setError("");
    setNotice("");
    try {
      await api(`/api/users/${id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      if (done) setNotice(done);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="settings-card users-card">
      <div className="mailbox-heading">
        <h3>Team access</h3>
        <span>
          {users.length} {users.length === 1 ? "person" : "people"}
        </span>
      </div>
      <p className="settings-help">
        Each person signs in with their own email and password and sees only the
        domains you assign. They can add mailboxes on those domains. Only you can
        add domains, manage people and change settings.
      </p>
      {users.map((person) => (
        <div
          className={`team-row ${person.active ? "" : "off"}`}
          key={person.id}
        >
          <div className="team-head">
            <div>
              <b>{person.name || person.email.split("@")[0]}</b>
              <small>
                {person.email}
                {person.active ? "" : " · disabled"}
              </small>
            </div>
            <div className="team-actions">
              <button
                type="button"
                onClick={() => {
                  setResetting(resetting === person.id ? null : person.id);
                  setResetValue("");
                }}
              >
                Reset password
              </button>
              <button
                type="button"
                onClick={() =>
                  patch(
                    person.id,
                    { active: !person.active },
                    person.active ? "Access disabled." : "Access restored.",
                  )
                }
              >
                {person.active ? "Disable" : "Enable"}
              </button>
              <button
                type="button"
                className="danger"
                onClick={async () => {
                  if (
                    !confirm(
                      `Remove ${person.email}? They will lose access. Mailboxes and messages are not deleted.`,
                    )
                  )
                    return;
                  await api(`/api/users/${person.id}`, { method: "DELETE" });
                  await load();
                }}
              >
                Remove
              </button>
            </div>
          </div>
          <div className="team-domains">
            <small>Can access:</small>
            {domains.map((domain) => (
              <label key={domain.id}>
                <input
                  type="checkbox"
                  checked={person.domains.includes(domain.name)}
                  onChange={(event) =>
                    patch(person.id, {
                      domains: event.target.checked
                        ? [...person.domains, domain.name]
                        : person.domains.filter((item) => item !== domain.name),
                    })
                  }
                />
                {domain.name}
              </label>
            ))}
            {!person.domains.length && (
              <em>No domains yet. They will see an empty mailbox.</em>
            )}
          </div>
          {resetting === person.id && (
            <form
              className="team-reset"
              onSubmit={async (event) => {
                event.preventDefault();
                await patch(person.id, { password: resetValue }, "Password updated.");
                setResetting(null);
                setResetValue("");
              }}
            >
              <input
                type="password"
                autoComplete="new-password"
                placeholder="New password (at least 10 characters)"
                value={resetValue}
                onChange={(event) => setResetValue(event.target.value)}
              />
              <button>Save</button>
            </form>
          )}
        </div>
      ))}
      <form
        className="team-add"
        onSubmit={async (event) => {
          event.preventDefault();
          setError("");
          setNotice("");
          try {
            await api("/api/users", {
              method: "POST",
              body: JSON.stringify({ name, email, password, domains: picked }),
            });
            setName("");
            setEmail("");
            setPassword("");
            setPicked([]);
            setNotice(
              "Person added. Share their email and password with them privately.",
            );
            await load();
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        <h4>Add a person</h4>
        <div className="team-fields">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name"
            aria-label="Name"
          />
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Their email address"
            aria-label="Email address"
            autoComplete="off"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password (at least 10 characters)"
            aria-label="Password"
            autoComplete="new-password"
          />
        </div>
        <div className="team-domains">
          <small>Give access to:</small>
          {domains.map((domain) => (
            <label key={domain.id}>
              <input
                type="checkbox"
                checked={picked.includes(domain.name)}
                onChange={(event) =>
                  setPicked(
                    event.target.checked
                      ? [...picked, domain.name]
                      : picked.filter((item) => item !== domain.name),
                  )
                }
              />
              {domain.name}
            </label>
          ))}
        </div>
        <button>Add person</button>
      </form>
      {error && <div className="error">{error}</div>}
      {notice && <div className="success">{notice}</div>}
    </div>
  );
}

function AccountSecurity() {
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [verified, setVerified] = useState(false);
  const [pendingEmail, setPendingEmail] = useState("");
  const [verificationCode, setVerificationCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    api("/api/account").then((d) => {
      setRecoveryEmail(
        d.account?.recovery_email || d.account?.pending_recovery_email || "",
      );
      setVerified(!!d.account?.recovery_verified);
      setPendingEmail(d.account?.pending_recovery_email || "");
    });
  }, []);
  return (
    <>
      <div className="settings-card recovery-identity">
        <h3>Recovery identity</h3>
        {recoveryEmail || pendingEmail ? (
          <div className="recovery-row">
            <div className="avatar">
              {(recoveryEmail || pendingEmail)[0].toUpperCase()}
            </div>
            <div>
              <b>{recoveryEmail || pendingEmail}</b>
              <small>Account recovery and email-code login</small>
            </div>
            {verified ? (
              <span className="verified-badge">Verified</span>
            ) : (
              <span className="pending-badge">Pending verification</span>
            )}
          </div>
        ) : (
          <p>No recovery email has been added.</p>
        )}
      </div>
      <form
        className="settings-card add security-card"
        onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          setNotice("");
          if (password !== confirmPassword) {
            setError("Passwords do not match");
            return;
          }
          try {
            const result = await api("/api/account", {
              method: "PUT",
              body: JSON.stringify({
                password: password || undefined,
                recoveryEmail,
              }),
            });
            setPassword("");
            setConfirmPassword("");
            if (result.verificationRequired) {
              setVerified(false);
              setPendingEmail(recoveryEmail);
              setNotice("Verification code sent to your recovery email");
            } else setNotice("Security settings saved");
          } catch (x) {
            setError((x as Error).message);
          }
        }}
      >
        <h3>Login & recovery</h3>
        <p>
          Set a recovery address for one-time login codes. Leave the password
          fields empty to keep your current password.
        </p>
        <label>
          <span className="field-label">
            Recovery email{" "}
            {verified ? (
              <b className="verified-badge">Verified</b>
            ) : pendingEmail ? (
              <b className="pending-badge">Pending verification</b>
            ) : null}
          </span>
          <input
            type="email"
            autoComplete="email"
            value={recoveryEmail}
            onChange={(e) => setRecoveryEmail(e.target.value)}
            placeholder="your-backup@gmail.com"
          />
        </label>
        {pendingEmail && (
          <div className="verify-recovery">
            <p>
              Enter the six-digit code sent to <b>{pendingEmail}</b>.
            </p>
            <input
              inputMode="numeric"
              maxLength={6}
              value={verificationCode}
              onChange={(e) =>
                setVerificationCode(e.target.value.replace(/\D/g, ""))
              }
              placeholder="000000"
            />
            <button
              type="button"
              onClick={async () => {
                setError("");
                try {
                  const d = await api("/api/account/recovery/verify", {
                    method: "POST",
                    body: JSON.stringify({ code: verificationCode }),
                  });
                  setRecoveryEmail(d.email);
                  setVerified(true);
                  setPendingEmail("");
                  setVerificationCode("");
                  setNotice("Recovery email verified");
                } catch (x) {
                  setError((x as Error).message);
                }
              }}
            >
              Verify recovery email
            </button>
          </div>
        )}
        <div className="password-grid">
          <label>
            New password
            <input
              type="password"
              autoComplete="new-password"
              minLength={10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 10 characters"
            />
          </label>
          <label>
            Confirm password
            <input
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Repeat new password"
            />
          </label>
        </div>
        {error && <div className="error">{error}</div>}
        {notice && <div className="success">{notice}</div>}
        <button>Save security settings</button>
      </form>
    </>
  );
}

function Settings({
  boxes,
  refresh,
  refreshDomains,
  role,
}: {
  boxes: Box[];
  refresh: () => Promise<void>;
  refreshDomains: () => Promise<void>;
  role: string;
}) {
  const isAdmin = role !== "user";
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [domains, setDomains] = useState<MailDomain[]>([]);
  const [mailboxDomain, setMailboxDomain] = useState("example.com");
  const [newDomain, setNewDomain] = useState("");
  const [domainNotice, setDomainNotice] = useState("");
  const [domainError, setDomainError] = useState("");
  const [checkingDomains, setCheckingDomains] = useState(false);
  const [routingAutomation, setRoutingAutomation] = useState(false);
  const [syncingDomain, setSyncingDomain] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [mailboxFilter, setMailboxFilter] = useState("all");
  const [mailboxSearch, setMailboxSearch] = useState("");
  const loadDomains = async () => {
    setCheckingDomains(true);
    try {
      const data = await api(`/api/domains?_=${Date.now()}`);
      setDomains(data.domains);
      setRoutingAutomation(Boolean(data.routing_automation));
      if (!data.domains.some((domain: MailDomain) => domain.name === mailboxDomain))
        setMailboxDomain(data.domains[0]?.name || "example.com");
    } finally {
      setCheckingDomains(false);
    }
  };
  useEffect(() => {
    loadDomains().catch((x) => setDomainError((x as Error).message));
  }, []);
  const MAILBOX_PAGE_SIZE = 6;
  const DOMAIN_PAGE_SIZE = 5;
  const [mailboxPage, setMailboxPage] = useState(1);
  const [domainPage, setDomainPage] = useState(1);
  useEffect(() => setMailboxPage(1), [mailboxFilter, mailboxSearch]);
  const domainPageCount = Math.max(1, Math.ceil(domains.length / DOMAIN_PAGE_SIZE));
  const currentDomainPage = Math.min(domainPage, domainPageCount);
  const pagedDomains = domains.slice(
    (currentDomainPage - 1) * DOMAIN_PAGE_SIZE,
    currentDomainPage * DOMAIN_PAGE_SIZE,
  );
  const { groupedBoxes, mailboxTotal, mailboxPageCount, currentMailboxPage } = useMemo(() => {
    const filtered = boxes
      .filter((mailbox) => {
        const domain = mailbox.address.split("@")[1];
        const matchesDomain = mailboxFilter === "all" || domain === mailboxFilter;
        const matchesSearch = `${mailbox.display_name} ${mailbox.address}`
          .toLowerCase()
          .includes(mailboxSearch.toLowerCase());
        return matchesDomain && matchesSearch;
      })
      .sort((a, b) => {
        const [aLocal, aDomain] = a.address.split("@");
        const [bLocal, bDomain] = b.address.split("@");
        return aDomain.localeCompare(bDomain) || aLocal.localeCompare(bLocal);
      });
    // Sorting by domain then name keeps each domain together, so slicing one page of
    // the flat list and then grouping it never splits a mailbox across pages.
    const pageCount = Math.max(1, Math.ceil(filtered.length / MAILBOX_PAGE_SIZE));
    const page = Math.min(mailboxPage, pageCount);
    const slice = filtered.slice(
      (page - 1) * MAILBOX_PAGE_SIZE,
      page * MAILBOX_PAGE_SIZE,
    );
    const groups = new Map<string, Box[]>();
    for (const mailbox of slice) {
      const domain = mailbox.address.split("@")[1];
      groups.set(domain, [...(groups.get(domain) || []), mailbox]);
    }
    return {
      groupedBoxes: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)),
      mailboxTotal: filtered.length,
      mailboxPageCount: pageCount,
      currentMailboxPage: page,
    };
  }, [boxes, mailboxFilter, mailboxSearch, mailboxPage]);
  return (
    <section className="settings">
      <h2>Mailboxes & domains</h2>
      <p>
        Create addresses after their domain is configured in Cloudflare Email
        Routing and onboarded for Email Sending.
      </p>
      <div className="settings-card domain-card">
        <div className="domain-heading">
          <h3>Authorized domains</h3>
          <button
            className="domain-refresh"
            type="button"
            disabled={checkingDomains}
            onClick={() => loadDomains().catch((x) => setDomainError((x as Error).message))}
          >
            <RefreshCw size={14} className={checkingDomains ? "spinning" : ""} />
            {checkingDomains ? "Checking" : "Check status"}
          </button>
        </div>
        <p className="settings-help">
          {isAdmin
            ? `The inbound Worker receives and stores mail 24/7, even while this website is closed. ${routingAutomation ? "New domains are automatically synced to the inbound Worker." : "Add the Cloudflare API secret to enable automatic routing sync."}`
            : "These are the domains you can use. Ask the administrator if you need another."}
        </p>
        <div className="domain-list">
          {pagedDomains.map((domain) => (
            <div className="domain-row" key={domain.id}>
              <span className="domain-dot" />
              <div className="domain-identity">
                <b>{domain.name}</b>
                <small>
                  Email Routing: {domain.routing_status === "missing" ? "MX not detected" : domain.routing_status === "unknown" ? "check unavailable" : domain.receiving_status === "confirmed" ? "receiving confirmed" : "MX ready, awaiting test email"}
                  {" · "}
                  Sending: {domain.resend_status === "verified" ? "verified" : domain.resend_status === "confirmed" ? "sending confirmed" : domain.resend_status === "not_added" ? "not added" : domain.resend_status}
                </small>
              </div>
              <span className={domain.connected ? "connected-badge" : "setup-badge"}>
                {domain.connected
                  ? "Connected"
                  : domain.routing_status === "connected" &&
                      domain.receiving_status === "untested"
                    ? "Awaiting test email"
                    : "Setup required"}
              </span>
              {isAdmin && (
                <>
              <button
                className="sync-domain"
                type="button"
                disabled={syncingDomain === domain.id}
                onClick={async () => {
                  setDomainError("");
                  setDomainNotice("");
                  setSyncingDomain(domain.id);
                  try {
                    const result = await api(`/api/domains/${domain.id}/sync-routing`, {
                      method: "POST",
                    });
                    const sync = result.routing_sync as RoutingSync;
                    if (sync.status === "configured") {
                      setDomainNotice(
                        `${domain.name} now receives through ${sync.worker}. The cloud Worker stays active when the mailbox website is closed.${sync.dns_warning ? " Cloudflare reported a DNS setup warning; check the domain status after DNS propagation." : ""}`,
                      );
                    } else {
                      setDomainError(sync.message || "Automatic routing is not configured yet.");
                    }
                    await loadDomains();
                  } catch (x) {
                    setDomainError((x as Error).message);
                  } finally {
                    setSyncingDomain(null);
                  }
                }}
              >
                <RefreshCw size={13} className={syncingDomain === domain.id ? "spinning" : ""} />
                {syncingDomain === domain.id ? "Syncing" : "Sync receiving"}
              </button>
              {domain.is_primary ? (
                <span className="primary-badge">Primary</span>
              ) : (
                <button
                  className="delete-box"
                  type="button"
                  onClick={async () => {
                    if (!confirm(`Remove ${domain.name} from this mailbox?`)) return;
                    setDomainError("");
                    try {
                      await api(`/api/domains/${domain.id}`, { method: "DELETE" });
                      setDomainNotice(`${domain.name} removed.`);
                      await loadDomains();
                      await refreshDomains();
                    } catch (x) {
                      setDomainError((x as Error).message);
                    }
                  }}
                >
                  Remove
                </button>
              )}
                </>
              )}
            </div>
          ))}
        </div>
        <Pager
          page={currentDomainPage}
          pageCount={domainPageCount}
          onPage={setDomainPage}
        />
        {isAdmin && (
        <form
          className="domain-add"
          onSubmit={async (event) => {
            event.preventDefault();
            setDomainError("");
            setDomainNotice("");
            try {
              const result = await api("/api/domains", {
                method: "POST",
                body: JSON.stringify({ domain: newDomain }),
              });
              setNewDomain("");
              setMailboxDomain(result.domain);
              const sync = result.routing_sync as RoutingSync;
              if (sync.status === "configured") {
                setDomainNotice(
                  `${result.domain} added and routed to ${sync.worker}. Receiving is active 24/7; verify the domain in Resend for sending, then send a test email.`,
                );
              } else {
                setDomainNotice(`${result.domain} added to the mailbox.`);
                setDomainError(
                  sync.message ||
                    "Routing sync failed. Use Sync receiving after checking the Cloudflare token.",
                );
              }
              await loadDomains();
              await refreshDomains();
            } catch (x) {
              setDomainError((x as Error).message);
            }
          }}
        >
          <input
            value={newDomain}
            onChange={(event) => setNewDomain(event.target.value)}
            placeholder="example.org"
            aria-label="Domain name"
          />
          <button>Add domain</button>
        </form>
        )}
        {domainError && <div className="error">{domainError}</div>}
        {domainNotice && <div className="success">{domainNotice}</div>}
      </div>
      <div className="settings-card">
        <div className="mailbox-heading">
          <h3>Active mailboxes</h3>
          <span>{boxes.length} total</span>
        </div>
        <div className="mailbox-filters">
          <select
            value={mailboxFilter}
            onChange={(event) => setMailboxFilter(event.target.value)}
            aria-label="Filter mailboxes by domain"
          >
            <option value="all">All domains</option>
            {domains.map((domain) => (
              <option key={domain.id} value={domain.name}>
                {domain.name}
              </option>
            ))}
          </select>
          <input
            value={mailboxSearch}
            onChange={(event) => setMailboxSearch(event.target.value)}
            placeholder="Search mailboxes"
            aria-label="Search mailboxes"
          />
        </div>
        {groupedBoxes.length ? (
          groupedBoxes.map(([domain, domainBoxes]) => (
            <div className="mailbox-domain-group" key={domain}>
              <div className="mailbox-domain-title">
                <b>{domain}</b>
                <span>{domainBoxes.length} mailbox{domainBoxes.length === 1 ? "" : "es"}</span>
              </div>
              {domainBoxes.map((b) => (
                <React.Fragment key={b.id}>
                <div className="box-row">
                  <div className="avatar">
                    {(b.display_name || b.address)[0].toUpperCase()}
                  </div>
                  <div>
                    <b>{b.display_name || b.address.split("@")[0]}</b>
                    <small>{b.address}</small>
                  </div>
                  <span className="active">Active</span>
                  {domains.find(
                    (domainStatus) =>
                      domainStatus.name === b.address.split("@")[1],
                  )?.connected ? (
                    <span className="sender-verified">Domain connected</span>
                  ) : (
                    <span className="pending-badge">Setup required</span>
                  )}
                  {isAdmin && (
                  <button
                    className="delete-box"
                    onClick={async () => {
                      if (
                        !confirm(
                          `Permanently delete ${b.address} and all of its messages and attachments? This cannot be undone.`,
                        )
                      )
                        return;
                      await api(`/api/mailboxes/${b.id}`, { method: "DELETE" });
                      await refresh();
                    }}
                  >
                    Delete
                  </button>
                  )}
                </div>
                  {isAdmin && <MailboxCopies mailbox={b.address} />}
                </React.Fragment>
              ))}
            </div>
          ))
        ) : (
          <div className="mailbox-empty">No matching mailboxes.</div>
        )}
        <Pager
          page={currentMailboxPage}
          pageCount={mailboxPageCount}
          onPage={setMailboxPage}
          extra={
            <span className="pager-count">
              {mailboxTotal} mailbox{mailboxTotal === 1 ? "" : "es"}
            </span>
          }
        />
      </div>
      <form
        className="settings-card add"
        onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          try {
            const mailboxAddress = address.includes("@")
              ? address
              : `${address}@${mailboxDomain}`;
            await api("/api/mailboxes", {
              method: "POST",
              body: JSON.stringify({
                address: mailboxAddress,
                displayName: name,
              }),
            });
            setAddress("");
            setName("");
            await refresh();
          } catch (x) {
            setError((x as Error).message);
          }
        }}
      >
        <h3>Add a mailbox</h3>
        <label>
          Display name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Admissions Team"
          />
        </label>
        <label>
          Email address
          <div className="email-builder">
            <input
              value={address}
              onChange={(e) => {
                const value = e.target.value.trim();
                if (value.includes("@")) {
                  const [local, enteredDomain] = value.split("@");
                  setAddress(local);
                  if (domains.some((domain) => domain.name === enteredDomain.toLowerCase()))
                    setMailboxDomain(enteredDomain.toLowerCase());
                } else {
                  setAddress(value);
                }
              }}
              autoComplete="username"
              placeholder="admissions"
            />
            <span>@</span>
            <select
              value={mailboxDomain}
              onChange={(event) => setMailboxDomain(event.target.value)}
              aria-label="Mailbox domain"
            >
              {domains.map((domain) => (
                <option key={domain.id} value={domain.name}>
                  {domain.name}
                </option>
              ))}
            </select>
          </div>
        </label>
        {error && <div className="error">{error}</div>}
        <button>Add mailbox</button>
      </form>
      {isAdmin ? (
        <>
          <UsersAdmin domains={domains} />
          <AccountSecurity />
        </>
      ) : (
        <ChangeMyPassword />
      )}
    </section>
  );
}

// Readable addresses: /{domain}/{mailbox}/{folder}/{message-id} and /settings.
const ROUTE_FOLDERS = ["inbox", "starred", "sent", "spam", "trash"];
type Route = {
  settings?: boolean;
  address?: string;
  folder?: string;
  messageId?: string;
};
function parseRoute(): Route | null {
  let parts: string[];
  try {
    parts = window.location.pathname
      .split("/")
      .filter(Boolean)
      .map(decodeURIComponent);
  } catch {
    return null;
  }
  if (!parts.length) return null;
  if (parts[0] === "settings") return { settings: true };
  const [domain, local, folder, messageId] = parts;
  if (!domain || !local || !domain.includes(".")) return null;
  return {
    address: `${local}@${domain}`.toLowerCase(),
    folder: ROUTE_FOLDERS.includes(folder) ? folder : "inbox",
    messageId,
  };
}
const initialRoute = parseRoute();

function App() {
  const deepLink = useRef<Route | null>(initialRoute);
  const pendingMessageId = useRef<string | undefined>(initialRoute?.messageId);
  const [auth, setAuth] = useState<boolean | null>(null),
    [me, setMe] = useState<{ role?: string; name?: string; email?: string }>({}),
    [boxes, setBoxes] = useState<Box[]>([]),
    [box, setBox] = useState<Box | null>(null),
    [folder, setFolder] = useState(
      initialRoute?.settings ? "settings" : initialRoute?.folder || "inbox",
    ),
    [messages, setMessages] = useState<Msg[]>([]),
    [selected, setSelected] = useState<Msg | null>(null),
    [compose, setCompose] = useState(false),
    [reply, setReply] = useState<Msg | null>(null),
    [forward, setForward] = useState<Msg | null>(null),
    [search, setSearch] = useState(""),
    [refreshing, setRefreshing] = useState(false),
    [messageFiles, setMessageFiles] = useState<ReceivedAttachment[]>([]);
  const [startupReady, setStartupReady] = useState(false);
  const [messageFilesLoading, setMessageFilesLoading] = useState(false);
  const [messageFilesError, setMessageFilesError] = useState("");
  const [attachmentReload, setAttachmentReload] = useState(0);
  const [plainMessageView, setPlainMessageView] = useState(false);
  const [authTransition, setAuthTransition] = useState("");
  const [toast, setToast] = useState("");
  const [appDomains, setAppDomains] = useState<MailDomain[]>([]);
  const [domainFilter, setDomainFilter] = useState("all");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [listFilter, setListFilter] = useState<
    "all" | "unread" | "starred" | "files"
  >("all");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const silentRefreshRunning = useRef(false);
  const loadRequestId = useRef(0);
  const PAGE_SIZE = 100;
  const messageLimit = useRef(PAGE_SIZE);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [menuOpen, setMenuOpen] = useState(() =>
    window.matchMedia("(min-width: 761px)").matches,
  );
  const loadBoxes = async () => {
    const d = await api("/api/mailboxes");
    setBoxes(d.mailboxes);
    const wanted = deepLink.current?.address;
    deepLink.current = null;
    setBox(
      (current) =>
        d.mailboxes.find((b: Box) => b.id === current?.id) ||
        d.mailboxes.find((b: Box) => b.address === wanted) ||
        d.mailboxes[0] ||
        null,
    );
  };
  const loadAppDomains = async () => {
    const data = await api("/api/domains");
    setAppDomains(data.domains);
    setDomainFilter((current) =>
      current === "all" ||
      data.domains.some((domain: MailDomain) => domain.name === current)
        ? current
        : "all",
    );
  };
  const load = async (silent = false) => {
    if (silent && silentRefreshRunning.current) return;
    const requestId = ++loadRequestId.current;
    const requestedBox = box;
    const requestedFolder = folder;
    if (!requestedBox || requestedFolder === "settings") {
      if (requestedFolder === "settings") pendingMessageId.current = undefined;
      if (!silent) {
        setMessages([]);
        setSelected(null);
        setSelectedIds(new Set());
      }
      return;
    }
    if (silent) silentRefreshRunning.current = true;
    if (!silent) {
      setRefreshing(true);
      setLoadError("");
      setSelected(null);
      setSelectedIds(new Set());
    }
    try {
      const d = await api(
        `/api/messages?mailbox=${encodeURIComponent(requestedBox.address)}&folder=${requestedFolder}&limit=${messageLimit.current}&_=${Date.now()}`,
      );
      if (requestId !== loadRequestId.current) return;
      setHasMore(!!d.hasMore);
      const list = d.messages.filter(
        (message: Msg) => message.mailbox === requestedBox.address,
      );
      setMessages(list);
      // Opened from a link: show that message once the list has loaded.
      if (pendingMessageId.current) {
        const wanted = list.find((m: Msg) => m.id === pendingMessageId.current);
        if (wanted) setSelected(wanted);
      }
    } catch (error) {
      if (!silent && requestId === loadRequestId.current)
        setLoadError((error as Error).message || "Messages could not be loaded");
    } finally {
      if (silent) silentRefreshRunning.current = false;
      if (!silent && requestId === loadRequestId.current) {
        setRefreshing(false);
        pendingMessageId.current = undefined;
      }
    }
  };
  useEffect(() => {
    api("/api/session")
      .then((d) => {
        setMe(d);
        setAuth(d.authenticated);
      })
      .catch(() => setAuth(false));
  }, []);
  useEffect(() => {
    const delay = 3000 + Math.floor(Math.random() * 2001);
    const timer = window.setTimeout(() => setStartupReady(true), delay);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (auth) {
      loadBoxes();
      loadAppDomains().catch(() => setAppDomains([]));
    }
  }, [auth]);
  useEffect(() => {
    messageLimit.current = PAGE_SIZE;
    setHasMore(false);
    load();
  }, [box, folder]);
  const loadOlder = async () => {
    setLoadingOlder(true);
    messageLimit.current += PAGE_SIZE;
    try {
      await load(true);
    } finally {
      setLoadingOlder(false);
    }
  };
  useEffect(() => {
    if (!auth || !box || folder === "settings") return;
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    const timer = window.setInterval(refreshWhenVisible, 20000);
    window.addEventListener("focus", refreshWhenVisible);
    window.addEventListener("online", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshWhenVisible);
      window.removeEventListener("online", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [auth, box, folder]);
  useEffect(() => {
    setSelectedIds(new Set());
  }, [search]);
  useEffect(() => {
    if (!selected) {
      setMessageFiles([]);
      setMessageFilesError("");
      setMessageFilesLoading(false);
      return;
    }
    setPlainMessageView(false);
    const controller = new AbortController();
    setMessageFiles([]);
    setMessageFilesError("");
    setMessageFilesLoading(true);
    api(`/api/messages/${selected.id}/attachments?_=${Date.now()}`, {
      signal: controller.signal,
    })
      .then((d) => setMessageFiles(d.attachments))
      .catch((error) => {
        if ((error as Error).name !== "AbortError")
          setMessageFilesError((error as Error).message || "Attachments could not be loaded");
      })
      .finally(() => {
        if (!controller.signal.aborted) setMessageFilesLoading(false);
      });
    return () => controller.abort();
  }, [selected, attachmentReload]);
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 761px)");
    const syncMenu = (event: MediaQueryListEvent) => setMenuOpen(event.matches);
    desktop.addEventListener("change", syncMenu);
    return () => desktop.removeEventListener("change", syncMenu);
  }, []);
  useEffect(() => {
    const closeWithEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", closeWithEscape);
    return () => window.removeEventListener("keydown", closeWithEscape);
  }, []);
  const closeMobileMenu = () => {
    if (window.matchMedia("(max-width: 760px)").matches) setMenuOpen(false);
  };
  const workspaceBoxes = useMemo(
    () =>
      domainFilter === "all"
        ? boxes
        : boxes.filter((mailbox) => mailbox.address.endsWith(`@${domainFilter}`)),
    [boxes, domainFilter],
  );
  useEffect(() => {
    if (!workspaceBoxes.length) {
      loadRequestId.current += 1;
      setMessages([]);
      setSelected(null);
      setSelectedIds(new Set());
      setBox(null);
      return;
    }
    if (!box || !workspaceBoxes.some((mailbox) => mailbox.id === box.id)) {
      loadRequestId.current += 1;
      setMessages([]);
      setSelected(null);
      setSelectedIds(new Set());
      setBox(workspaceBoxes[0]);
    }
  }, [domainFilter, boxes]);
  // Keep the address bar in step with what is on screen.
  const firstUrlSync = useRef(true);
  useEffect(() => {
    if (!auth || !startupReady) return;
    let path: string;
    if (folder === "settings") {
      path = "/settings";
    } else {
      // Wait for the mailbox (and a linked message) to load before rewriting.
      if (!box || pendingMessageId.current) return;
      const at = box.address.lastIndexOf("@");
      path =
        `/${box.address.slice(at + 1)}/${encodeURIComponent(box.address.slice(0, at))}/${folder}` +
        (selected ? `/${encodeURIComponent(selected.id)}` : "");
    }
    if (window.location.pathname === path) {
      firstUrlSync.current = false;
      return;
    }
    if (firstUrlSync.current) window.history.replaceState(null, "", path);
    else window.history.pushState(null, "", path);
    firstUrlSync.current = false;
  }, [auth, startupReady, box, folder, selected]);
  // Back / Forward buttons.
  useEffect(() => {
    const onPop = () => {
      const route = parseRoute();
      if (!route || route.settings) {
        setSelected(null);
        setFolder(route?.settings ? "settings" : "inbox");
        return;
      }
      const target = boxes.find((b) => b.address === route.address) || box;
      const nextFolder = route.folder || "inbox";
      if (target && (target.id !== box?.id || nextFolder !== folder)) {
        pendingMessageId.current = route.messageId;
        setBox(target);
        setFolder(nextFolder);
        return;
      }
      setSelected(
        route.messageId
          ? messages.find((m) => m.id === route.messageId) || null
          : null,
      );
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [boxes, box, folder, messages]);
  const visible = useMemo(
    () =>
      messages.filter(
        (m) =>
          `${m.from_address} ${m.subject} ${m.text_body}`
            .toLowerCase()
            .includes(search.toLowerCase()) &&
          (listFilter === "all" ||
            (listFilter === "unread" && !m.is_read) ||
            (listFilter === "starred" && !!m.is_starred) ||
            (listFilter === "files" && !!m.attachment_count)),
      ),
    [messages, search, listFilter],
  );
  const unreadCount = messages.filter((m) => !m.is_read).length;
  const MESSAGES_PER_PAGE = 12;
  const [messagePage, setMessagePage] = useState(1);
  useEffect(() => {
    setMessagePage(1);
  }, [box, folder, search, listFilter]);
  const messagePageCount = Math.max(1, Math.ceil(visible.length / MESSAGES_PER_PAGE));
  const currentMessagePage = Math.min(messagePage, messagePageCount);
  const pageMessages = visible.slice(
    (currentMessagePage - 1) * MESSAGES_PER_PAGE,
    currentMessagePage * MESSAGES_PER_PAGE,
  );
  const allVisibleSelected =
    pageMessages.length > 0 &&
    pageMessages.every((message) => selectedIds.has(message.id));
  const bulkDelete = async () => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    const permanent = folder === "trash";
    if (
      !window.confirm(
        permanent
          ? `Permanently delete ${ids.length} selected message${ids.length === 1 ? "" : "s"}? This cannot be undone.`
          : `Move ${ids.length} selected message${ids.length === 1 ? "" : "s"} to Trash?`,
      )
    )
      return;
    setBulkBusy(true);
    try {
      await api("/api/messages/bulk", {
        method: "POST",
        body: JSON.stringify({ ids, permanent }),
      });
      setToast(
        permanent
          ? `${ids.length} message${ids.length === 1 ? "" : "s"} permanently deleted`
          : `${ids.length} message${ids.length === 1 ? "" : "s"} moved to Trash`,
      );
      setTimeout(() => setToast(""), 4000);
      await load();
    } catch (error) {
      setToast((error as Error).message || "Bulk action failed");
      setTimeout(() => setToast(""), 4000);
    } finally {
      setBulkBusy(false);
    }
  };
  if (authTransition) return <LoadingScreen label={authTransition} />;
  if (auth === null || !startupReady)
    return <LoadingScreen label="Loading your mailbox…" />;
  if (!auth)
    return (
      <Login
        done={() => {
          api("/api/session")
            .then((d) => setMe(d))
            .catch(() => {});
          if (!deepLink.current) setFolder("inbox");
          setAuth(true);
          setAuthTransition("");
        }}
        startLoading={setAuthTransition}
        stopLoading={() => setAuthTransition("")}
      />
    );
  return (
    <div className={`app ${menuOpen ? "menu-open" : "menu-closed"}`}>
      {toast && (
        <div className="toast success-toast">
          <CheckCircle2 size={20} />
          <span>{toast}</span>
        </div>
      )}
      <header>
        <button
          className="ghost"
          type="button"
          aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
          aria-controls="mail-navigation"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <LucideIcon name="menu" />
        </button>
        <div className="logo">
          <div className="brand-mark small">I</div>
          <span>
            Mailbox <b>Unlimited</b>
          </span>
        </div>
        <div className="search">
          <LucideIcon name="search" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search mail"
          />
        </div>
        <div className="account">{box?.address[0].toUpperCase()}</div>
        <button
          className="logout"
          title="Log out"
          onClick={async () => {
            setAuthTransition("Signing out…");
            try {
              await Promise.all([
                api("/api/logout", { method: "POST", body: "{}" }),
                transitionPause(),
              ]);
              setAuth(false);
            } catch (error) {
              setToast((error as Error).message || "Could not sign out");
            } finally {
              setAuthTransition("");
            }
          }}
        >
          <LogOut size={18} />
          <span>Log out</span>
        </button>
      </header>
      <button
        className="sidebar-backdrop"
        type="button"
        aria-label="Close navigation menu"
        onClick={() => setMenuOpen(false)}
      />
      <aside id="mail-navigation" aria-label="Mailbox navigation">
        <button
          className="new"
          onClick={() => {
            setReply(null);
            setForward(null);
            setCompose(true);
            closeMobileMenu();
          }}
        >
          <LucideIcon name="compose" /> Compose
        </button>
        {[
          ["inbox", "Inbox"],
          ["starred", "Starred"],
          ["sent", "Sent"],
          ["spam", "Spam"],
          ["trash", "Trash"],
          ["settings", "Settings"],
        ].map(([f, l]) => (
          <button
            className={folder === f ? "nav active-nav" : "nav"}
            onClick={() => {
              setFolder(f);
              closeMobileMenu();
            }}
            key={f}
          >
            <LucideIcon name={f} />
            {l}
          </button>
        ))}
        <div className="domain-picker">
          <small>DOMAIN WORKSPACE</small>
          <select
            value={domainFilter}
            onChange={(event) => {
              setDomainFilter(event.target.value);
              setMessages([]);
              setSelected(null);
              setSelectedIds(new Set());
              closeMobileMenu();
            }}
          >
            <option value="all">All domains</option>
            {appDomains.map((domain) => (
              <option key={domain.id} value={domain.name}>
                {domain.name}
              </option>
            ))}
          </select>
        </div>
        <div className="mailbox-picker">
          <small>MAILBOX</small>
          <select
            value={box?.address || ""}
            onChange={(e) => {
              loadRequestId.current += 1;
              setMessages([]);
              setSelected(null);
              setSelectedIds(new Set());
              setBox(
                workspaceBoxes.find((b) => b.address === e.target.value) || null,
              );
              closeMobileMenu();
            }}
          >
            {workspaceBoxes.map((b) => (
              <option key={b.id}>{b.address}</option>
            ))}
          </select>
        </div>
        <StorageMeter domain={domainFilter === "all" ? undefined : domainFilter} />
        <div className="version-mark" aria-label="Mailbox Unlimited version 1.3.1 LTS">
          Mailbox Unlimited <span>v1.3.1 LTS</span>
        </div>
      </aside>
      <main className="content">
        {folder === "settings" ? (
          <Settings
            boxes={boxes}
            refresh={loadBoxes}
            refreshDomains={loadAppDomains}
            role={me.role || "admin"}
          />
        ) : selected ? (
          <article className="message">
            <button className="back" onClick={() => setSelected(null)}>
              <ArrowLeft size={17} />
              <span>Back to {folder}</span>
            </button>
            <h1>{selected.subject}</h1>
            <div className="sender">
              <div className="avatar">
                {senderInitials(selected)}
              </div>
              <div className="sender-details">
                <div className="sender-name-line">
                  <b>{selected.from_name?.trim() || friendlyAddress(selected.from_address) || selected.from_address}</b>
                  {selected.direction === "inbound" && <span className="received-badge">Received</span>}
                </div>
                <span className="sender-email">&lt;{selected.from_address}&gt;</span>
                <small>
                  to {addresses(selected.to_addresses).includes(selected.mailbox)
                    ? "me"
                    : addresses(selected.to_addresses).join(", ") || selected.mailbox}
                  {addresses(selected.cc_addresses).length
                    ? ` · cc ${addresses(selected.cc_addresses).join(", ")}`
                    : ""}
                </small>
              </div>
              <time>{new Date(selected.received_at).toLocaleString()}</time>
            </div>
            {!!selected.html_body && (
              <div className="message-view-switch" role="group" aria-label="Message view">
                <button
                  className={!plainMessageView ? "active" : ""}
                  type="button"
                  onClick={() => setPlainMessageView(false)}
                >
                  Original email
                </button>
                <button
                  className={plainMessageView ? "active" : ""}
                  type="button"
                  onClick={() => setPlainMessageView(true)}
                >
                  Plain text
                </button>
              </div>
            )}
            {selected.html_body && !plainMessageView ? (
              <div className="email-html-shell">
                <EmailFrame
                  html={selected.html_body}
                  title={`Email content: ${selected.subject}`}
                />
              </div>
            ) : (
              <div className={`mail-body plain ${selected.text_body ? "" : "empty-body"}`}>
                {selected.text_body || "This message has no readable content."}
              </div>
            )}
            {messageFilesLoading && (
              <div className="attachment-state">
                <Paperclip size={16} /> Loading attachments…
              </div>
            )}
            {messageFilesError && (
              <div className="attachment-state attachment-error">
                <span>{messageFilesError}</span>
                <button onClick={() => setAttachmentReload((value) => value + 1)}>
                  Try again
                </button>
              </div>
            )}
            {selected.attachment_notice && (
              <div className="attachment-state attachment-warning">
                {selected.attachment_notice}
              </div>
            )}
            {!messageFilesLoading &&
              !messageFilesError &&
              !!selected.attachment_count &&
              messageFiles.length === 0 && (
                <div className="attachment-state attachment-warning">
                  This message reports attachments, but their metadata is temporarily unavailable.
                  <button onClick={() => setAttachmentReload((value) => value + 1)}>
                    Reload
                  </button>
                </div>
              )}
            {messageFiles.length > 0 && (
              <div className="received-attachments">
                <b>Attachments</b>
                {messageFiles.map((file) => (
                  <a
                    key={file.id}
                    href={`/api/attachments/${file.id}`}
                    download={file.filename}
                  >
                    <Paperclip size={16} />
                    <span>
                      {file.filename}
                      <small>{readable(file.size)}</small>
                    </span>
                  </a>
                ))}
              </div>
            )}
            <div className="message-actions">
              {selected.direction === "inbound" && folder !== "trash" && (
                <button
                  className="reply"
                  onClick={() => {
                    setReply(selected);
                    setForward(null);
                    setCompose(true);
                  }}
                >
                  <ReplyIcon size={17} />
                  <span>Reply</span>
                </button>
              )}
              <button
                className="reply"
                onClick={() => {
                  setReply(null);
                  setForward(selected);
                  setCompose(true);
                }}
              >
                <ForwardIcon size={17} />
                <span>Forward</span>
              </button>
              {selected.direction === "inbound" && folder !== "trash" && (
                <button
                  className="reply"
                  onClick={async () => {
                    await api(`/api/messages/${selected.id}`, {
                      method: "PATCH",
                      body: JSON.stringify({ spam: !selected.is_spam }),
                    });
                    setToast(selected.is_spam ? "Moved to Inbox" : "Moved to Spam");
                    setSelected(null);
                    await load();
                  }}
                >
                  <ShieldAlert size={17} />
                  <span>{selected.is_spam ? "Not spam" : "Mark as spam"}</span>
                </button>
              )}
              <button
                className="delete-message"
                onClick={async () => {
                  if (folder === "trash") {
                    if (!window.confirm("Permanently delete this message? This cannot be undone.")) return;
                    await api(`/api/messages/${selected.id}`, {
                      method: "DELETE",
                    });
                  } else {
                    await api(`/api/messages/${selected.id}`, {
                      method: "PATCH",
                      body: JSON.stringify({ deleted: true }),
                    });
                  }
                  setSelected(null);
                  await load();
                }}
              >
                <Trash2 size={17} />
                {folder === "trash" ? "Delete permanently" : "Move to Trash"}
              </button>
            </div>
          </article>
        ) : (
          <>
            <div className="title">
              <div className="folder-identity">
                <h1>{folder[0].toUpperCase() + folder.slice(1)}</h1>
                <small>
                  {box?.address}
                  {messages.length > 0 &&
                    ` · ${messages.length} message${messages.length === 1 ? "" : "s"}`}
                  {unreadCount > 0 && ` · ${unreadCount} unread`}
                </small>
              </div>
              <div className="refresh-group">
                <span className="live-status" title="Checks for new mail every 20 seconds">
                  <i /> Live · 20s
                </span>
                <button
                  className="refresh"
                  disabled={refreshing}
                  onClick={() => load()}
                  title="Refresh inbox now"
                >
                  <RefreshCw size={19} />↻
                </button>
              </div>
            </div>
            {loadError && (
              <div className="inbox-error" role="alert">
                <span>{loadError}</span>
                <button type="button" onClick={() => load()}>Try again</button>
              </div>
            )}
            {messages.length > 0 && (
              <div className="list-filters" role="group" aria-label="Filter messages">
                {(
                  [
                    ["all", "All"],
                    ["unread", "Unread"],
                    ["starred", "Starred"],
                    ["files", "With files"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={listFilter === key ? "active" : ""}
                    onClick={() => setListFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {visible.length > 0 && (
              <div className="bulk-bar">
                <label>
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={() => {
                      if (allVisibleSelected) {
                        setSelectedIds(new Set());
                      } else {
                        setSelectedIds(new Set(pageMessages.map((message) => message.id)));
                      }
                    }}
                  />
                  Select all
                </label>
                {selectedIds.size > 0 && (
                  <>
                    <span>{selectedIds.size} selected</span>
                    <button disabled={bulkBusy} onClick={bulkDelete}>
                      <Trash2 size={15} />
                      {bulkBusy
                        ? "Working…"
                        : folder === "trash"
                          ? "Delete permanently"
                          : "Move to Trash"}
                    </button>
                  </>
                )}
              </div>
            )}
            <div className="list">
              {visible.length ? (
                pageMessages.map((m) => (
                  <div
                    className={`mail-row ${m.is_read ? "" : "unread"}`}
                    key={m.id}
                    onClick={async () => {
                      setSelected(m);
                      if (!m.is_read)
                        await api(`/api/messages/${m.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ read: true }),
                        });
                    }}
                  >
                    <input
                      className="row-check"
                      type="checkbox"
                      checked={selectedIds.has(m.id)}
                      aria-label={`Select ${m.subject}`}
                      onClick={(event) => event.stopPropagation()}
                      onChange={() => {
                        setSelectedIds((current) => {
                          const next = new Set(current);
                          if (next.has(m.id)) next.delete(m.id);
                          else next.add(m.id);
                          return next;
                        });
                      }}
                    />
                    <button
                      className={m.is_starred ? "star on" : "star"}
                      onClick={async (e) => {
                        e.stopPropagation();
                        await api(`/api/messages/${m.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ starred: !m.is_starred }),
                        });
                        load();
                      }}
                    >
                      <Star
                        size={18}
                        fill={m.is_starred ? "currentColor" : "none"}
                      />
                      ☆
                    </button>
                    <span className="from" title={m.direction === "sent" ? senderLabel(m) : `${senderLabel(m)} <${m.from_address}>`}>
                      <i
                        className="row-avatar"
                        aria-hidden
                        style={{
                          background: `hsl(${[...(m.direction === "sent" ? addresses(m.to_addresses)[0] || "?" : m.from_address)].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 360, 7)} 55% 90%)`,
                          color: `hsl(${[...(m.direction === "sent" ? addresses(m.to_addresses)[0] || "?" : m.from_address)].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 360, 7)} 45% 32%)`,
                        }}
                      >
                        {m.direction === "sent"
                          ? (addresses(m.to_addresses)[0] || "?")[0].toUpperCase()
                          : senderInitials(m)}
                      </i>
                      <span className="from-text">
                        <b>{senderLabel(m)}</b>
                        {m.direction === "inbound" && m.from_name?.trim() && (
                          <small>{m.from_address}</small>
                        )}
                      </span>
                    </span>
                    <span className="subject">
                      {m.attachment_count ? (
                        <Paperclip className="row-clip" size={13} />
                      ) : null}
                      {m.subject} <i>— {m.text_body.slice(0, 90)}</i>
                    </span>
                    <time>{listDate(m.received_at)}</time>
                    <button
                      className="row-delete"
                      title={folder === "trash" ? "Delete permanently" : "Move to Trash"}
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (folder === "trash") {
                          if (!window.confirm("Permanently delete this message? This cannot be undone.")) return;
                          await api(`/api/messages/${m.id}`, {
                            method: "DELETE",
                          });
                        } else {
                          await api(`/api/messages/${m.id}`, {
                            method: "PATCH",
                            body: JSON.stringify({ deleted: true }),
                          });
                        }
                        await load();
                      }}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))
              ) : (
                <div className="empty">
                  <Mail size={42} />
                  <div>✉</div>
                  <h2>
                    {messages.length && listFilter !== "all"
                      ? "Nothing matches this filter"
                      : folder === "sent"
                        ? "No sent messages yet"
                        : folder === "trash"
                          ? "Trash is empty"
                          : folder === "starred"
                            ? "No starred messages"
                            : "No messages here"}
                  </h2>
                  <p>
                    {messages.length && listFilter !== "all"
                      ? "Choose All to see every message again."
                      : folder === "sent"
                        ? "Messages you send will appear here."
                        : "New mail will appear automatically."}
                  </p>
                </div>
              )}
            </div>
            <Pager
              page={currentMessagePage}
              pageCount={messagePageCount}
              onPage={(next) => {
                setMessagePage(next);
                document
                  .querySelector(".list")
                  ?.scrollIntoView({ block: "start" });
              }}
              extra={
                hasMore && currentMessagePage === messagePageCount ? (
                  <button
                    type="button"
                    className="pager-older"
                    disabled={loadingOlder}
                    onClick={loadOlder}
                  >
                    {loadingOlder ? "Loading…" : "Load older messages"}
                  </button>
                ) : visible.length ? (
                  <span className="pager-count">
                    {(currentMessagePage - 1) * MESSAGES_PER_PAGE + 1}–
                    {(currentMessagePage - 1) * MESSAGES_PER_PAGE + pageMessages.length}{" "}
                    of {visible.length}
                    {hasMore ? "+" : ""}
                  </span>
                ) : null
              }
            />
          </>
        )}
      </main>
      {compose && box && (
        <Compose
          box={box}
          reply={reply}
          forward={forward}
          onClose={() => setCompose(false)}
          onSent={() => {
            setFolder("sent");
            setToast("Email sent successfully");
            setTimeout(() => setToast(""), 4000);
            load();
          }}
        />
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>,
);

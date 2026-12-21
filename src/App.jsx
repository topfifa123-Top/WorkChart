import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import {
  LayoutDashboard, Trello, ListChecks, CalendarDays,
  Settings as SettingsIcon, LogOut, Plus, X, Search, ChevronLeft, ChevronRight,
  Check, XCircle, Link2, Users, Clock, AlertCircle, CheckCircle2, Circle,
  ArrowUpDown, Trash2, Pencil, Wifi, WifiOff, ShieldCheck, Loader2, Menu, Download
} from "lucide-react";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer,
  Cell, CartesianGrid
} from "recharts";
import * as XLSX from "xlsx";

/* ---------------------------------------------------------------------- */
/* Constants                                                              */
/* ---------------------------------------------------------------------- */

const STORAGE_SHARED = true;
const APP_PREFIX = "gateflow";
// Baked-in default: every device connects to the team's shared Google Sheet
// automatically, unless that browser has explicitly saved its own settings.
const DEFAULT_SETTINGS = {
  useSheets: true,
  sheetsUrl: "https://script.google.com/macros/s/AKfycbyJFsukvheoP5_XDyfIdB2kJHA4N529djz6IOceLDtBjszC4K2Eg5UeyxgOi21daoR9/exec",
  ticketPrefix: "OPT",
  slaMinDays: 3,
  slaMaxDays: 10,
  maxFileSizeMB: 30,
  uploadTimeoutSec: 180,
  idleTimeoutMin: 60,
};

// "Pending Approval" and "Done" are fixed anchors the approval/completion
// workflow depends on — only the columns between them are customizable via
// Settings > App Configuration. getStatuses() builds the full list each time
// from whatever the admin has configured (or these defaults).
const DEFAULT_KANBAN_MIDDLE = [
  { key: "backlog", label: "Not Started", color: "var(--c-text-dim)" },
  { key: "todo", label: "To Do", color: "var(--c-info)" },
  { key: "inprogress", label: "In Progress", color: "var(--c-amber)" },
  { key: "followup", label: "Follow up", color: "var(--c-orange)" },
  { key: "review", label: "Review", color: "var(--c-purple)" },
];

function getStatuses(settings) {
  const middle = (settings && settings.kanbanColumns) || DEFAULT_KANBAN_MIDDLE;
  return [
    { key: "pending", label: "Pending Approval", color: "var(--c-rose)" },
    ...middle,
    { key: "done", label: "Done", color: "var(--c-accent)" },
  ];
}

const PRIORITIES = [
  { key: "low", label: "Low", color: "var(--c-info)" },
  { key: "medium", label: "Medium", color: "var(--c-amber)" },
  { key: "high", label: "High", color: "var(--c-danger)" },
];

const DEFAULT_PRODUCT_CATEGORIES = [
  { group: "Software", items: ["Smart 3", "DeepVision 3"] },
  { group: "Hardware", items: ["Smart Cameras", "Industrial Cameras", "Smart Code Readers", "3D Cameras", "Industrial Lenses", "Standard Light Source", "Light Source Controller", "Measurement Systems"] },
];

const DEFAULT_SUPPORT_TYPES = ["Onsite", "Office", "Training", "Test Report", "Collect image"];

// Support types that are scheduled at a specific time of day (start–end).
const TIMED_TYPES = ["Onsite", "Office", "Training"];

function timeLabel(task) {
  if (!TIMED_TYPES.includes(task.supportType) || !task.dueTime) return "";
  return task.endTime ? `${task.dueTime}–${task.endTime}` : task.dueTime;
}

// Onsite / Training can run for several days starting on the due date.
function taskDays(task) {
  if (!TIMED_TYPES.includes(task.supportType)) return 1;
  return Math.min(60, Math.max(1, parseInt(task.days, 10) || 1));
}

function addDaysStr(dateStr, n) {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// 1-based day number of `task` on calendar date `dateStr`.
function dayNumber(task, dateStr) {
  return Math.round((new Date(dateStr + "T00:00:00") - new Date(task.dueDate + "T00:00:00")) / 86400000) + 1;
}

// "Aug 11, 2026" for a single day, "Aug 11 → Aug 13 (3d)" for a multi-day task.
function dateLabel(task) {
  if (!task.dueDate) return "—";
  const n = taskDays(task);
  if (n <= 1) return fmtDate(task.dueDate);
  const short = (s) => new Date(s + "T00:00:00").toLocaleDateString("en-US", { day: "2-digit", month: "short" });
  return `${short(task.dueDate)} → ${short(addDaysStr(task.dueDate, n - 1))} (${n}d)`;
}

function slugifyKey(label, existingKeys) {
  let base = label.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 20) || "column";
  let key = base, i = 2;
  while (existingKeys.includes(key)) { key = base + i; i++; }
  return key;
}

const COLUMN_COLOR_OPTIONS = [
  { label: "Grey", value: "var(--c-text-dim)" },
  { label: "Blue", value: "var(--c-info)" },
  { label: "Amber", value: "var(--c-amber)" },
  { label: "Orange", value: "var(--c-orange)" },
  { label: "Purple", value: "var(--c-purple)" },
  { label: "Rose", value: "var(--c-rose)" },
  { label: "Teal", value: "var(--c-accent)" },
];


const PERMISSIONS = [
  { key: "approve", label: "Approve / reject requests" },
  { key: "assign", label: "Assign tasks" },
  { key: "export", label: "Export to Excel" },
  { key: "settings", label: "Access Settings" },
];
const DEFAULT_ROLES = [
  { key: "admin", label: "Admin", locked: true, approve: true, assign: true, export: true, settings: true },
  { key: "sales", label: "Sales", needsApproval: true },
  { key: "lead", label: "Technical Leader", approve: true, assign: true, export: true, settings: true, emailRequests: true, emailWeekly: true },
  { key: "member", label: "Technical" },
];
const getRoles = (settings) => (settings && settings.roles && settings.roles.length ? settings.roles : DEFAULT_ROLES);
const roleLabel = (settings, key) => (getRoles(settings).find((r) => r.key === key) || {}).label || key;
const can = (user, perm, settings) => {
  if (!user) return false;
  if (user.role === "admin") return true;
  const r = getRoles(settings).find((x) => x.key === user.role);
  return !!(r && r[perm]);
};
const needsApprovalRole = (user, settings) => {
  if (!user || user.role === "admin") return false;
  const r = getRoles(settings).find((x) => x.key === user.role);
  return !!(r && r.needsApproval);
};

const DEFAULT_USERS = [
  { id: "u1", username: "admin", password: "admin123", name: "Admin", role: "admin", email: "admin@example.com" },
  { id: "u2", username: "sales", password: "sales123", name: "Sales Team", role: "sales", email: "sales@example.com" },
  { id: "u3", username: "lead", password: "lead123", name: "Tech Lead", role: "lead", email: "lead@example.com" },
];

const uid = () => Math.random().toString(36).slice(2, 10);

function nextTicket(items, key, prefix) {
  let max = 0;
  items.forEach((it) => {
    const m = (it[key] || "").match(/(\d+)$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  });
  return `${prefix}-${String(max + 1).padStart(3, "0")}`;
}

function fmtDate(d) {
  if (!d) return "—";
  const dt = new Date(d + "T00:00:00");
  if (isNaN(dt)) return d;
  return dt.toLocaleDateString("en-US", { day: "2-digit", month: "short", year: "numeric" });
}

function isOverdue(task) {
  if (!task.dueDate || task.status === "done") return false;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return new Date(addDaysStr(task.dueDate, taskDays(task) - 1) + "T00:00:00") < today;
}

function slaInfo(task, minDays, maxDays) {
  if (task.supportType !== "Test Report" || !task.createdAt || task.status === "done" || task.status === "pending") return null;
  const daysElapsed = Math.floor((new Date() - new Date(task.createdAt)) / 86400000);
  const level = daysElapsed > maxDays ? "overdue" : daysElapsed >= minDays ? "warning" : "ontrack";
  return { daysElapsed, level, minDays, maxDays };
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/* ---------------------------------------------------------------------- */
/* Data layer — local shared storage, or Google Sheets bridge             */
/* ---------------------------------------------------------------------- */

// NOTE: this build runs as a real deployed website (not inside a Claude
// artifact), so it uses the browser's own localStorage instead of the
// Claude-only window.storage API. localStorage is per-browser/per-device —
// each teammate's data stays on their own machine until Google Sheets sync
// is turned on in Settings, at which point everyone reads/writes the same Sheet.

async function loadCollection(key, settings) {
  if (settings.useSheets && settings.sheetsUrl) {
    const res = await fetch(`${settings.sheetsUrl}?action=load&key=${key}`);
    if (!res.ok) throw new Error("Sheets load failed");
    const json = await res.json();
    return Array.isArray(json.data) ? json.data : [];
  }
  try {
    const raw = localStorage.getItem(`${APP_PREFIX}:${key}`);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

async function saveCollection(key, data, settings, extra) {
  if (settings.useSheets && settings.sheetsUrl) {
    const res = await fetch(settings.sheetsUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "save", key, data, ...(extra || {}) }),
    });
    if (!res.ok) throw new Error("Sheets save failed");
    // Apps Script answers HTTP 200 even when the save itself failed, so the
    // body has to be checked too — otherwise a failed save looks successful.
    const json = await res.json();
    if (json.error) throw new Error(json.error);
    return;
  }
  localStorage.setItem(`${APP_PREFIX}:${key}`, JSON.stringify(data));
}

async function loadSettings() {
  try {
    const raw = localStorage.getItem(`${APP_PREFIX}:settings`);
    return raw ? JSON.parse(raw) : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}
async function saveSettings(s) {
  localStorage.setItem(`${APP_PREFIX}:settings`, JSON.stringify(s));
  if (s.useSheets && s.sheetsUrl) {
    // Everything except the connection itself is shared with the whole team,
    // so every browser shows the same Kanban columns, products, SLA, etc.
    const { useSheets, sheetsUrl, ...shared } = s;
    await saveCollection("config", [{ id: "config", ...shared }], s);
  }
}

// Session: which user is currently logged in on this browser. Personal to
// this device only — never shared, unlike the team data above.
async function loadSession() {
  try {
    const raw = localStorage.getItem(`${APP_PREFIX}:session`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
async function saveSession(userId) {
  localStorage.setItem(`${APP_PREFIX}:session`, JSON.stringify(userId));
}

/* ---------------------------------------------------------------------- */
/* Small UI atoms                                                         */
/* ---------------------------------------------------------------------- */

function Badge({ color, children, mono }) {
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium"
      style={{
        background: `color-mix(in srgb, ${color} 16%, transparent)`,
        color,
        border: `1px solid color-mix(in srgb, ${color} 40%, transparent)`,
        fontFamily: mono ? "var(--f-mono)" : "inherit",
      }}
    >
      {children}
    </span>
  );
}

function Ticket({ id }) {
  return (
    <span
      className="text-xs px-1.5 py-0.5 rounded"
      style={{ fontFamily: "var(--f-mono)", background: "var(--c-surface-2)", color: "var(--c-text-dim)", border: "1px solid var(--c-border)" }}
    >
      {id}
    </span>
  );
}

function Button({ children, variant = "primary", onClick, type = "button", disabled, className = "", size = "md" }) {
  const base = {
    primary: { background: "var(--c-accent)", color: "#06251c", border: "1px solid var(--c-accent)" },
    ghost: { background: "transparent", color: "var(--c-text)", border: "1px solid var(--c-border)" },
    danger: { background: "transparent", color: "var(--c-danger)", border: "1px solid color-mix(in srgb, var(--c-danger) 50%, transparent)" },
    subtle: { background: "var(--c-surface-2)", color: "var(--c-text)", border: "1px solid var(--c-border)" },
  }[variant];
  const pad = size === "sm" ? "6px 10px" : "9px 14px";
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-lg font-medium transition-opacity hover:opacity-85 disabled:opacity-40 ${className}`}
      style={{ ...base, padding: pad, fontSize: size === "sm" ? 13 : 14 }}
    >
      {children}
    </button>
  );
}

function Field({ label, children }) {
  return (
    <label className="block mb-3">
      <span className="block text-xs font-medium mb-1" style={{ color: "var(--c-text-dim)" }}>{label}</span>
      {children}
    </label>
  );
}

const inputStyle = {
  width: "100%", background: "var(--c-surface-2)", border: "1px solid var(--c-border)",
  borderRadius: 8, padding: "8px 10px", color: "var(--c-text)", fontSize: 14, outline: "none",
};

function Input(props) { return <input {...props} style={{ ...inputStyle, ...(props.style || {}) }} />; }
function TextArea(props) { return <textarea {...props} style={{ ...inputStyle, resize: "vertical", minHeight: 70, ...(props.style || {}) }} />; }
function Select({ children, ...props }) { return <select {...props} style={{ ...inputStyle, ...(props.style || {}) }}>{children}</select>; }

function Toast({ toast }) {
  if (!toast) return null;
  const color = toast.type === "error" ? "var(--c-danger)" : toast.type === "info" ? "var(--c-info)" : "var(--c-accent)";
  return (
    <div className="fixed bottom-5 right-5 z-50 px-4 py-3 rounded-xl shadow-lg flex items-center gap-2"
      style={{ background: "var(--c-surface)", border: `1px solid ${color}`, color: "var(--c-text)" }}>
      {toast.type === "error" ? <AlertCircle size={16} color={color} /> : <CheckCircle2 size={16} color={color} />}
      <span className="text-sm">{toast.msg}</span>
    </div>
  );
}

function Modal({ title, onClose, children, wide }) {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4" style={{ background: "rgba(6,9,14,0.65)" }}>
      <div onClick={(e) => e.stopPropagation()} className="w-full rounded-2xl overflow-hidden"
        style={{ maxWidth: wide ? 640 : 460, background: "var(--c-surface)", border: "1px solid var(--c-border)" }}>
        <div className="flex items-center justify-between px-5 py-4" style={{ borderBottom: "1px solid var(--c-border)" }}>
          <h3 className="font-semibold" style={{ fontFamily: "var(--f-display)", fontSize: 17 }}>{title}</h3>
          <button onClick={onClose} style={{ color: "var(--c-text-dim)" }}><X size={18} /></button>
        </div>
        <div className="p-5 max-h-[75vh] overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Login                                                                  */
/* ---------------------------------------------------------------------- */

function LoginScreen({ users, onLogin, notify }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const tryLogin = (u, p) => {
    const user = users.find((x) => x.username === u && x.password === p);
    if (user) onLogin(user);
    else notify("Invalid username or password", "error");
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center px-4" style={{ background: "var(--c-bg)", color: "var(--c-text)" }}>
      <div className="w-full" style={{ maxWidth: 380 }}>
        <div className="flex items-center gap-2 mb-8 justify-center">
          <div className="w-9 h-9 rounded-lg flex items-center justify-center" style={{ background: "var(--c-accent)" }}>
            <ShieldCheck size={20} color="#06251c" />
          </div>
          <span style={{ fontFamily: "var(--f-display)", fontSize: 22, fontWeight: 700, letterSpacing: -0.5, color: "var(--c-text)" }}>GateFlow</span>
        </div>
        <div className="rounded-2xl p-6" style={{ background: "var(--c-surface)", border: "1px solid var(--c-border)" }}>
          <p className="text-sm mb-5" style={{ color: "var(--c-text-dim)" }}>Sign in to manage tasks and approval requests</p>
          <Field label="Username">
            <Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="username" />
          </Field>
          <Field label="Password">
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && tryLogin(username, password)} placeholder="••••••••" />
          </Field>
          <Button className="w-full justify-center mt-2" onClick={() => tryLogin(username, password)}>Sign in</Button>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Sidebar + Topbar                                                       */
/* ---------------------------------------------------------------------- */

function Sidebar({ page, setPage, pendingCount, connected, mobileOpen, onClose, canSeeSettings }) {
  const items = [
    { key: "dashboard", label: "Dashboard", icon: LayoutDashboard },
    { key: "board", label: "Kanban Board", icon: Trello, badge: pendingCount },
    { key: "tasks", label: "Task List", icon: ListChecks },
    { key: "calendar", label: "Calendar", icon: CalendarDays },
    ...(canSeeSettings ? [{ key: "settings", label: "Settings", icon: SettingsIcon }] : []),
  ];
  return (
    <>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden" style={{ background: "rgba(6,9,14,0.65)" }} onClick={onClose} />
      )}
      <aside
        className={`fixed md:static inset-y-0 left-0 z-50 flex flex-col shrink-0 transition-transform duration-200 md:translate-x-0 ${mobileOpen ? "translate-x-0" : "-translate-x-full"}`}
        style={{ width: 220, height: "100vh", background: "var(--c-surface)", borderRight: "1px solid var(--c-border)" }}
      >
        <div className="flex items-center gap-2 px-5 py-5">
          <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: "var(--c-accent)" }}>
            <ShieldCheck size={17} color="#06251c" />
          </div>
          <span style={{ fontFamily: "var(--f-display)", fontSize: 18, fontWeight: 700 }}>GateFlow</span>
          <button onClick={onClose} className="ml-auto md:hidden" style={{ color: "var(--c-text-dim)" }}>
            <X size={18} />
          </button>
        </div>
        <nav className="flex-1 px-3 space-y-1 overflow-y-auto">
          {items.map((it) => {
            const Icon = it.icon;
            const active = page === it.key;
            return (
              <button key={it.key} onClick={() => { setPage(it.key); onClose(); }}
                className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm transition-colors"
                style={{
                  background: active ? "var(--c-surface-2)" : "transparent",
                  color: active ? "var(--c-text)" : "var(--c-text-dim)",
                  fontWeight: active ? 600 : 500,
                }}>
                <Icon size={17} />
                <span className="flex-1 text-left">{it.label}</span>
                {!!it.badge && (
                  <span className="text-xs rounded-full px-1.5 py-0.5" style={{ background: "var(--c-amber)", color: "#241703" }}>{it.badge}</span>
                )}
              </button>
            );
          })}
        </nav>
        <div className="px-5 py-4 text-xs flex items-center gap-1.5" style={{ color: "var(--c-text-dim)", borderTop: "1px solid var(--c-border)" }}>
          {connected ? <Wifi size={13} color="var(--c-accent)" /> : <WifiOff size={13} />}
          {connected ? "Google Sheets" : "Local storage"}
        </div>
      </aside>
    </>
  );
}

function Topbar({ title, user, roleName, onLogout, onMenuClick, onOpenAccount }) {
  return (
    <div className="flex items-center justify-between px-4 sm:px-5 md:px-8 py-4" style={{ borderBottom: "1px solid var(--c-border)" }}>
      <div className="flex items-center gap-3 min-w-0">
        <button onClick={onMenuClick} className="md:hidden shrink-0" style={{ color: "var(--c-text-dim)" }}>
          <Menu size={22} />
        </button>
        <h1 className="truncate" style={{ fontFamily: "var(--f-display)", fontSize: 20, fontWeight: 700 }}>{title}</h1>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        <div className="text-right hidden sm:block">
          <div className="text-sm font-medium">{user.name}</div>
          <div className="text-xs" style={{ color: "var(--c-text-dim)" }}>{roleName}</div>
        </div>
        <button onClick={onOpenAccount} title="My Account" className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-semibold"
          style={{ background: "var(--c-surface-2)", border: "1px solid var(--c-border)" }}>
          {user.name?.[0]?.toUpperCase()}
        </button>
        <button onClick={onLogout} title="Sign out" style={{ color: "var(--c-text-dim)" }}><LogOut size={18} /></button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Task Modal                                                             */
/* ---------------------------------------------------------------------- */

function SpecGroup({ label, prefix, form, set }) {
  return (
    <div className="mb-3">
      <div className="text-xs font-medium mb-1" style={{ color: "var(--c-text-dim)" }}>{label}</div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <Input placeholder="Model" value={form[prefix + "Model"] || ""} onChange={(e) => set(prefix + "Model", e.target.value)} />
        <Input placeholder="Specification" value={form[prefix + "Spec"] || ""} onChange={(e) => set(prefix + "Spec", e.target.value)} />
        <Input placeholder="Others" value={form[prefix + "Others"] || ""} onChange={(e) => set(prefix + "Others", e.target.value)} />
      </div>
    </div>
  );
}

function TaskModal({ task, users, tasks, currentUser, settings, onClose, onSave, onDelete, onAddComment, onToggleArchive, notify }) {
  const [form, setForm] = useState(
    task || {
      title: "", description: "", project: "", status: "backlog", priority: "medium", assignee: "", assignee2: "", dueDate: "",
      ticket: nextTicket(tasks, "ticket", settings.ticketPrefix || "OPT"),
      supportType: "", products: [], dueTime: "", endTime: "", days: 1, locationLink: "",
      objName: "", objSize: "", objType: "", objColour: "", objMaterial: "", objReturn: "",
      mainPurpose: "", movingSpeed: "", fov: "", accuracy: "", background: "",
      cameraModel: "", cameraSpec: "", cameraOthers: "",
      lensModel: "", lensSpec: "", lensOthers: "",
      lightModel: "", lightSpec: "", lightOthers: "",
      spaceMin: "", spaceMax: "", cameraWD: "", lensWD: "", lightWD: "", lightDimension: "",
      attachments: [], comments: [],
    }
  );
  const [showTech, setShowTech] = useState(false);
  const [pendingDone, setPendingDone] = useState(false);
  const [pendingResubmit, setPendingResubmit] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [linkName, setLinkName] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const canAssign = can(currentUser, "assign", settings);
  const needsApproval = !task?.id && needsApprovalRole(currentUser, settings);
  const isRejected = !!(task?.id && task.rejected);
  const STATUSES = getStatuses(settings);
  const PRODUCT_CATEGORIES = settings.productCategories || DEFAULT_PRODUCT_CATEGORIES;
  const SUPPORT_TYPES = settings.supportTypes || DEFAULT_SUPPORT_TYPES;
  const salesEditingExisting = !!(task?.id && needsApprovalRole(currentUser, settings) && !isRejected);
  const sheetsConnected = settings.useSheets && !!settings.sheetsUrl;

  const handleFileUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setUploading(true);
    for (const file of files) {
      const maxFileSizeMB = settings.maxFileSizeMB || 30;
      if (file.size > maxFileSizeMB * 1024 * 1024) {
        notify(`${file.name} is over ${maxFileSizeMB}MB — skipped`, "error");
        continue;
      }
      const controller = new AbortController();
      const uploadTimeoutSec = settings.uploadTimeoutSec || 180;
      const timeoutId = setTimeout(() => controller.abort(), uploadTimeoutSec * 1000);
      try {
        const dataUrl = await fileToDataUrl(file);
        const res = await fetch(settings.sheetsUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({ action: "uploadFile", name: file.name, mimeType: file.type, data: dataUrl.split(",")[1], folder: form.ticket || "Unfiled" }),
          signal: controller.signal,
        });
        const json = await res.json();
        if (json.url) {
          setForm((f) => ({ ...f, attachments: [...(f.attachments || []), { name: file.name, url: json.url }] }));
        } else {
          notify(`Failed to upload ${file.name}`, "error");
        }
      } catch (err) {
        notify(
          err.name === "AbortError" ? `Uploading ${file.name} timed out after ${uploadTimeoutSec}s` : `Failed to upload ${file.name}`,
          "error"
        );
      } finally {
        clearTimeout(timeoutId);
      }
    }
    setUploading(false);
    e.target.value = "";
  };

  const removeAttachment = (idx) => {
    setForm((f) => ({ ...f, attachments: f.attachments.filter((_, i) => i !== idx) }));
  };

  const addAttachmentLink = () => {
    if (!linkUrl.trim()) return;
    setForm((f) => ({ ...f, attachments: [...(f.attachments || []), { name: linkName.trim() || "Linked file", url: linkUrl.trim() }] }));
    setLinkName("");
    setLinkUrl("");
  };

  const postComment = () => {
    if (!commentText.trim() || !task?.id) return;
    const updated = [...(form.comments || []), {
      id: uid(), author: currentUser.name, text: commentText.trim(), createdAt: new Date().toISOString(),
    }];
    set("comments", updated);
    onAddComment(task.id, updated);
    setCommentText("");
  };

  const toggleProduct = (item) => {
    setForm((f) => ({
      ...f,
      products: f.products.includes(item) ? f.products.filter((p) => p !== item) : [...f.products, item],
    }));
  };

  const handleStatusChange = (e) => {
    const val = e.target.value;
    if (val === "done" && form.status !== "done") {
      setPendingDone(true);
    } else {
      set("status", val);
    }
  };

  const submit = () => {
    if (!form.title.trim()) return;
    if (TIMED_TYPES.includes(form.supportType) && form.endTime && !form.dueTime) {
      notify("Please set a start time as well as the end time", "error");
      return;
    }
    if (TIMED_TYPES.includes(form.supportType) && form.dueTime && form.endTime && form.endTime <= form.dueTime) {
      notify("End time must be later than the start time", "error");
      return;
    }
    if (form.supportType === "Onsite" && !(form.locationLink || "").trim()) {
      notify("Please add a Google Maps link for this Onsite visit", "error");
      return;
    }
    if (TIMED_TYPES.includes(form.supportType)) {
      const n = parseInt(form.days, 10);
      if (!n || n < 1 || n > 60) {
        notify("Number of days must be between 1 and 60", "error");
        return;
      }
    }
    const clean = TIMED_TYPES.includes(form.supportType) ? { ...form, days: parseInt(form.days, 10) } : form;
    if (needsApproval || salesEditingExisting) { onSave({ ...clean, status: "pending" }); return; }
    onSave(clean);
  };

  return (
    <Modal title={task?.id ? `Edit task ${task.ticket || ""}` : `New task (${form.ticket})`} onClose={onClose} wide>
      {task?.id && task.createdBy && (
        <div className="text-xs mb-3" style={{ color: "var(--c-text-dim)" }}>
          Opened by <b style={{ color: "var(--c-text)" }}>{task.createdBy}</b>{task.createdAt ? ` · ${fmtDate(task.createdAt.slice(0, 10))}` : ""}
        </div>
      )}
      {task?.id && task.archived && (
        <div className="mb-4 p-3 rounded-lg text-xs" style={{ background: "var(--c-surface-2)", border: "1px solid var(--c-border)", color: "var(--c-text-dim)" }}>
          This task is archived — hidden from the Kanban Board. Click "Unarchive" below to bring it back.
        </div>
      )}
      {isRejected && (
        <div className="mb-4 p-3 rounded-lg text-xs leading-relaxed" style={{ background: "color-mix(in srgb, var(--c-danger) 12%, transparent)", border: "1px solid var(--c-danger)", color: "var(--c-danger)" }}>
          This request was rejected. Edit the details below, then confirm to resubmit for review.
        </div>
      )}
      {!task?.id && (
        <div className="mb-4 p-3 rounded-lg text-xs leading-relaxed" style={{ background: "color-mix(in srgb, var(--c-amber) 14%, transparent)", border: "1px solid var(--c-amber)", color: "var(--c-text)" }}>
          <div className="font-semibold mb-1.5" style={{ color: "var(--c-amber)" }}>⚠ ก่อนส่งคำขอ กรุณากรอกให้ครบถ้วน</div>
          <div className="mb-1"><b>หัวข้องาน:</b> ให้ใช้ฟอร์ม ชื่อลูกค้า / ชื่องานที่ทำ / Task ที่ให้ทำ เช่น "Onsite Test Report"</div>
          <div className="mb-1"><b>รายละเอียด:</b> ระบุให้ละเอียดว่างานเป็นอะไร ต้องการเทสอะไรบ้าง เพื่อให้การติดตามงานย้อนหลังมีประสิทธิภาพ</div>
          <div><b>หากกรอกข้อมูลไม่ครบ คำขอจะถูก Reject กลับมาให้แก้ไขก่อน</b> จะยังไม่สามารถดำเนินการต่อได้จนกว่าจะเติมข้อมูลส่วนที่ขาดให้ครบ</div>
        </div>
      )}
      <Field label="Task title"><Input value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Set up API for client X" /></Field>
      <Field label="Description"><TextArea value={form.description} onChange={(e) => set("description", e.target.value)} /></Field>
      <Field label="Project / Company"><Input value={form.project} onChange={(e) => set("project", e.target.value)} placeholder="Project / client / company name" /></Field>
      <Field label="Products">
        <div className="rounded-lg p-3" style={{ background: "var(--c-surface-2)", border: "1px solid var(--c-border)" }}>
          {PRODUCT_CATEGORIES.map((cat) => (
            <div key={cat.group} className="mb-2 last:mb-0">
              <div className="text-xs font-semibold mb-1.5" style={{ color: "var(--c-text-dim)" }}>{cat.group}</div>
              <div className="flex flex-wrap gap-2">
                {cat.items.map((item) => {
                  const checked = form.products.includes(item);
                  return (
                    <label key={item} className="flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-md cursor-pointer"
                      style={{
                        background: checked ? "color-mix(in srgb, var(--c-accent) 18%, transparent)" : "var(--c-surface)",
                        border: `1px solid ${checked ? "var(--c-accent)" : "var(--c-border)"}`,
                        color: checked ? "var(--c-accent)" : "var(--c-text)",
                      }}>
                      <input type="checkbox" checked={checked} onChange={() => toggleProduct(item)} className="hidden" />
                      {item}
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </Field>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Support Type">
          <Select value={form.supportType} onChange={(e) => set("supportType", e.target.value)}>
            <option value="">Select support type</option>
            {SUPPORT_TYPES.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
          {form.supportType === "Test Report" && (
            <p className="text-xs mt-1.5" style={{ color: "var(--c-amber)" }}>Test report processing takes 3-10 days depending on available hardware.</p>
          )}
        </Field>
        {needsApproval ? (
          <Field label="Status">
            <div style={{ ...inputStyle, opacity: 0.7 }}>Pending Approval (sent to Technical Leader)</div>
          </Field>
        ) : salesEditingExisting ? (
          <Field label="Status">
            <div style={{ ...inputStyle, opacity: 0.7 }}>Will return to Pending Approval on save</div>
          </Field>
        ) : (
          <Field label="Status">
            <Select value={form.status} onChange={handleStatusChange}>
              {STATUSES.filter((s) => s.key !== "pending").map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </Select>
            {pendingDone && (
              <div className="mt-2 p-2 rounded-lg flex items-center justify-between gap-2" style={{ background: "var(--c-surface)", border: "1px solid var(--c-accent)" }}>
                <span className="text-xs">Mark as Done?</span>
                <div className="flex gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => setPendingDone(false)}>Cancel</Button>
                  <Button size="sm" onClick={() => { setPendingDone(false); onSave({ ...form, status: "done" }); }}>Confirm</Button>
                </div>
              </div>
            )}
          </Field>
        )}
        <Field label="Priority">
          <Select value={form.priority} onChange={(e) => set("priority", e.target.value)}>
            {PRIORITIES.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </Select>
        </Field>
        <Field label="Due date"><Input type="date" value={form.dueDate} onChange={(e) => set("dueDate", e.target.value)} /></Field>
        {TIMED_TYPES.includes(form.supportType) && (
          <>
            <Field label="Start time"><Input type="time" value={form.dueTime || ""} onChange={(e) => set("dueTime", e.target.value)} /></Field>
            <Field label="End time"><Input type="time" value={form.endTime || ""} onChange={(e) => set("endTime", e.target.value)} /></Field>
            <Field label="Number of days">
              <Input type="number" min="1" max="60" value={form.days || 1} onChange={(e) => set("days", e.target.value)} />
              {form.dueDate && taskDays(form) > 1 && (
                <p className="text-xs mt-1" style={{ color: "var(--c-text-dim)" }}>
                  Runs {fmtDate(form.dueDate)} → {fmtDate(addDaysStr(form.dueDate, taskDays(form) - 1))}
                </p>
              )}
            </Field>
          </>
        )}
        {form.supportType === "Onsite" && (
          <Field label={<span>Location — Google Maps link <span style={{ color: "var(--c-danger)" }}>*</span></span>}>
            <Input value={form.locationLink} onChange={(e) => set("locationLink", e.target.value)} placeholder="https://maps.google.com/..." />
          </Field>
        )}
        {task?.id && (
          <Field label="Assignees">
            {canAssign ? (
              <div className="grid grid-cols-2 gap-2">
                <Select value={form.assignee} onChange={(e) => set("assignee", e.target.value)}>
                  <option value="">Unassigned</option>
                  {users.filter((u) => u.name !== form.assignee2).map((u) => <option key={u.id} value={u.name}>{u.name}</option>)}
                </Select>
                <Select value={form.assignee2} onChange={(e) => set("assignee2", e.target.value)}>
                  <option value="">(optional 2nd person)</option>
                  {users.filter((u) => u.name !== form.assignee).map((u) => <option key={u.id} value={u.name}>{u.name}</option>)}
                </Select>
              </div>
            ) : (
              <div style={{ ...inputStyle, opacity: 0.7, cursor: "not-allowed" }}>
                {[form.assignee, form.assignee2].filter(Boolean).join(", ") || "Unassigned"}
              </div>
            )}
          </Field>
        )}
      </div>

      <Button variant="ghost" size="sm" className="w-full justify-center mb-3 mt-1" onClick={() => setShowTech((s) => !s)}>
        {showTech ? "\u2212 Hide technical details" : "+ Add technical details (optional)"}
      </Button>

      {showTech && (
        <div className="rounded-lg p-3 mb-3" style={{ background: "var(--c-surface-2)", border: "1px solid var(--c-border)" }}>
          <div className="text-xs font-semibold mb-2" style={{ color: "var(--c-text-dim)" }}>Object Characteristics</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-3">
            <Input placeholder="Object name" value={form.objName} onChange={(e) => set("objName", e.target.value)} />
            <Input placeholder="Object size" value={form.objSize} onChange={(e) => set("objSize", e.target.value)} />
            <Input placeholder="Object type" value={form.objType} onChange={(e) => set("objType", e.target.value)} />
            <Input placeholder="Object colour" value={form.objColour} onChange={(e) => set("objColour", e.target.value)} />
            <Input placeholder="Object material" value={form.objMaterial} onChange={(e) => set("objMaterial", e.target.value)} />
            <Select value={form.objReturn} onChange={(e) => set("objReturn", e.target.value)}>
              <option value="">Needs to return object?</option>
              <option value="Yes">Yes, needs to return</option>
              <option value="No">No, does not need to return</option>
            </Select>
          </div>

          <div className="text-xs font-semibold mb-2" style={{ color: "var(--c-text-dim)" }}>Detection Requirement</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-3">
            <Input placeholder="Main purpose" value={form.mainPurpose} onChange={(e) => set("mainPurpose", e.target.value)} />
            <Input placeholder="Moving speed (mm/s)" value={form.movingSpeed} onChange={(e) => set("movingSpeed", e.target.value)} />
            <Input placeholder="FOV" value={form.fov} onChange={(e) => set("fov", e.target.value)} />
            <Input placeholder="Accuracy (mm/pixel)" value={form.accuracy} onChange={(e) => set("accuracy", e.target.value)} />
            <Input placeholder="Background" value={form.background} onChange={(e) => set("background", e.target.value)} />
          </div>

          <div className="text-xs font-semibold mb-2" style={{ color: "var(--c-text-dim)" }}>Hardware Specifications</div>
          <SpecGroup label="Camera" prefix="camera" form={form} set={set} />
          <SpecGroup label="Lens" prefix="lens" form={form} set={set} />
          <SpecGroup label="Light source" prefix="light" form={form} set={set} />

          <div className="text-xs font-semibold mb-2 mt-1" style={{ color: "var(--c-text-dim)" }}>Space Limitation</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Input placeholder="Minimum (mm)" value={form.spaceMin} onChange={(e) => set("spaceMin", e.target.value)} />
            <Input placeholder="Maximum (mm)" value={form.spaceMax} onChange={(e) => set("spaceMax", e.target.value)} />
            <Input placeholder="Camera WD" value={form.cameraWD} onChange={(e) => set("cameraWD", e.target.value)} />
            <Input placeholder="Lens WD" value={form.lensWD} onChange={(e) => set("lensWD", e.target.value)} />
            <Input placeholder="Light source WD" value={form.lightWD} onChange={(e) => set("lightWD", e.target.value)} />
            <Input placeholder="Light source dimension" value={form.lightDimension} onChange={(e) => set("lightDimension", e.target.value)} />
          </div>
        </div>
      )}

      <Field label="Attachments">
        {sheetsConnected ? (
          <>
            <input type="file" multiple onChange={handleFileUpload} disabled={uploading}
              className="text-xs w-full" style={{ color: "var(--c-text-dim)" }} />
            <p className="text-xs mt-1" style={{ color: "var(--c-text-dim)" }}>Files over {settings.maxFileSizeMB || 30}MB — upload to the "GateFlow Attachments" Drive folder yourself and paste the share link below instead.</p>
            {uploading && <p className="text-xs mt-1" style={{ color: "var(--c-text-dim)" }}>Uploading...</p>}
          </>
        ) : (
          <p className="text-xs" style={{ color: "var(--c-text-dim)" }}>Connect Google Sheets in Settings to upload files directly — pasting a link below always works.</p>
        )}
        <div className="flex flex-col sm:flex-row gap-2 mt-2">
          <Input placeholder="File name (optional)" value={linkName} onChange={(e) => setLinkName(e.target.value)} style={{ flex: "0 0 auto", width: "100%", maxWidth: 180 }} />
          <Input placeholder="Paste a Google Drive (or any) link" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addAttachmentLink()} />
          <Button size="sm" variant="subtle" onClick={addAttachmentLink}>Add link</Button>
        </div>
        {(form.attachments || []).length > 0 && (
          <div className="flex flex-wrap gap-2 mt-2">
            {form.attachments.map((a, i) => (
              <div key={i} className="flex items-center gap-1.5 text-xs pl-2.5 pr-1.5 py-1 rounded-md"
                style={{ background: "var(--c-surface-2)", border: "1px solid var(--c-border)" }}>
                <a href={a.url} target="_blank" rel="noreferrer" style={{ color: "var(--c-info)" }}>{a.name}</a>
                <button onClick={() => removeAttachment(i)} style={{ color: "var(--c-text-dim)" }}><X size={12} /></button>
              </div>
            ))}
          </div>
        )}
      </Field>

      {task?.id && (
        <div className="mt-2 pt-3" style={{ borderTop: "1px solid var(--c-border)" }}>
          <div className="text-xs font-semibold mb-2" style={{ color: "var(--c-text-dim)" }}>Comments</div>
          <div className="space-y-2 mb-2" style={{ maxHeight: 160, overflowY: "auto" }}>
            {(form.comments || []).length === 0 && (
              <p className="text-xs" style={{ color: "var(--c-text-dim)" }}>No comments yet.</p>
            )}
            {(form.comments || []).map((cm) => (
              <div key={cm.id} className="text-xs p-2 rounded-md" style={{ background: "var(--c-surface-2)" }}>
                <div className="flex items-center justify-between mb-0.5">
                  <span className="font-medium">{cm.author}</span>
                  <span style={{ color: "var(--c-text-dim)" }}>{fmtDate(cm.createdAt ? cm.createdAt.slice(0, 10) : "")}</span>
                </div>
                <div>{cm.text}</div>
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <Input value={commentText} onChange={(e) => setCommentText(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && postComment()} placeholder="Write a comment..." />
            <Button size="sm" onClick={postComment}>Post</Button>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between mt-4">
        <div className="flex items-center gap-2">
          {task?.id && (
            <>
              {confirmingDelete ? (
                <>
                  <span className="text-xs" style={{ color: "var(--c-danger)" }}>Delete permanently?</span>
                  <Button variant="danger" size="sm" onClick={() => onDelete(task.id)}>Yes, delete</Button>
                  <Button variant="ghost" size="sm" onClick={() => setConfirmingDelete(false)}>No</Button>
                </>
              ) : (
                <Button variant="danger" size="sm" onClick={() => setConfirmingDelete(true)}><Trash2 size={14} /> Delete</Button>
              )}
              {canAssign && (
                <Button variant="subtle" size="sm" onClick={() => onToggleArchive(task.id)}>
                  {task.archived ? "Unarchive" : "Archive"}
                </Button>
              )}
            </>
          )}
        </div>
        <div className="flex items-center gap-2">
          {isRejected && pendingResubmit ? (
            <>
              <span className="text-xs" style={{ color: "var(--c-text-dim)" }}>Confirm resubmission?</span>
              <Button variant="ghost" onClick={() => setPendingResubmit(false)}>Cancel</Button>
              <Button onClick={() => onSave({ ...form, rejected: false })}>Confirm</Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              <Button onClick={isRejected ? () => setPendingResubmit(true) : submit}>
                {needsApproval ? "Submit for approval" : isRejected ? "Resubmit for approval" : salesEditingExisting ? "Save & send for re-approval" : "Save"}
              </Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

/* ---------------------------------------------------------------------- */
/* Dashboard                                                              */
/* ---------------------------------------------------------------------- */

function StatCard({ icon: Icon, label, value, color }) {
  return (
    <div className="rounded-xl p-4 flex items-center gap-3" style={{ background: "var(--c-surface)", border: "1px solid var(--c-border)" }}>
      <div className="w-10 h-10 rounded-lg flex items-center justify-center" style={{ background: `color-mix(in srgb, ${color} 16%, transparent)` }}>
        <Icon size={18} color={color} />
      </div>
      <div>
        <div className="text-xl font-bold" style={{ fontFamily: "var(--f-display)" }}>{value}</div>
        <div className="text-xs" style={{ color: "var(--c-text-dim)" }}>{label}</div>
      </div>
    </div>
  );
}

function DashboardView({ tasks, settings }) {
  const STATUSES = getStatuses(settings);
  const statusData = STATUSES.map((s) => ({ name: s.label, value: tasks.filter((t) => t.status === s.key).length, color: s.color }));
  const pending = tasks.filter((t) => t.status === "pending").length;
  const overdue = tasks.filter(isOverdue).length;
  const COLORS = STATUSES.map((s) => s.color);

  return (
    <div className="p-5 md:p-8 space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <StatCard icon={ListChecks} label="Total tasks" value={tasks.length} color="var(--c-info)" />
        <StatCard icon={Clock} label="Pending Approval" value={pending} color="var(--c-rose)" />
        <StatCard icon={AlertCircle} label="Follow up" value={tasks.filter((t) => t.status === "followup").length} color="var(--c-orange)" />
        <StatCard icon={CheckCircle2} label="Completed" value={tasks.filter((t) => t.status === "done").length} color="var(--c-accent)" />
        <StatCard icon={AlertCircle} label="Overdue" value={overdue} color="var(--c-danger)" />
      </div>

      <div className="rounded-xl p-5" style={{ background: "var(--c-surface)", border: "1px solid var(--c-border)" }}>
        <h3 className="text-sm font-semibold mb-4">Tasks by status</h3>
        <ResponsiveContainer width="100%" height={260}>
          <BarChart data={statusData}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--c-border)" />
            <XAxis dataKey="name" tick={{ fill: "var(--c-text-dim)", fontSize: 11 }} axisLine={{ stroke: "var(--c-border)" }} />
            <YAxis allowDecimals={false} tick={{ fill: "var(--c-text-dim)", fontSize: 11 }} axisLine={{ stroke: "var(--c-border)" }} />
            <Tooltip contentStyle={{ background: "var(--c-surface-2)", border: "1px solid var(--c-border)", borderRadius: 8, fontSize: 12 }} />
            <Bar dataKey="value" radius={[6, 6, 0, 0]}>
              {statusData.map((d, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Kanban Board                                                           */
/* ---------------------------------------------------------------------- */

function TaskCard({ task, onDragStart, onClick, canDecide, onApprove, onReject, settings }) {
  const pr = PRIORITIES.find((p) => p.key === task.priority);
  const overdue = isOverdue(task);
  const sla = slaInfo(task, settings.slaMinDays, settings.slaMaxDays);
  const [confirmingReject, setConfirmingReject] = useState(false);
  const isPending = task.status === "pending";
  return (
    <div draggable onDragStart={(e) => onDragStart(e, task.id)}
      className="rounded-lg p-3 mb-2 hover:opacity-90"
      style={{ background: "var(--c-surface-2)", border: "1px solid var(--c-border)" }}>
      <div onClick={() => onClick(task)} className="cursor-pointer">
        <div className="flex items-center justify-between mb-1.5">
          <Ticket id={task.ticket} />
          <Badge color={pr?.color}>{pr?.label}</Badge>
        </div>
        <div className="text-sm font-medium mb-1.5">{task.title}</div>
        {task.rejected && (
          <div className="mb-1.5">
            <Badge color="var(--c-danger)">Rejected — needs edits</Badge>
          </div>
        )}
        {task.project && <div className="text-xs mb-1.5" style={{ color: "var(--c-text-dim)" }}>{task.project}</div>}
        {task.createdBy && (
          <div className="text-xs mb-1.5 flex items-center gap-1" style={{ color: "var(--c-text-dim)" }}>
            <Users size={11} /> Opened by <span style={{ color: "var(--c-text)" }}>{task.createdBy}</span>
          </div>
        )}
        {task.supportType === "Onsite" && task.locationLink && (
          <a href={task.locationLink} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}
            className="text-xs mb-1.5 flex items-center gap-1" style={{ color: "var(--c-info)" }}>
            <Link2 size={11} /> Location
          </a>
        )}
        {sla && (
          <div className="mb-1.5">
            <Badge color={sla.level === "overdue" ? "var(--c-danger)" : sla.level === "warning" ? "var(--c-amber)" : "var(--c-info)"}>
              Day {sla.daysElapsed} / {sla.minDays}-{sla.maxDays} (Test report)
            </Badge>
          </div>
        )}
        <div className="flex items-center justify-between text-xs" style={{ color: overdue ? "var(--c-danger)" : "var(--c-text-dim)" }}>
          <span>{[task.assignee, task.assignee2].filter(Boolean).join(", ") || "Unassigned"}</span>
          <span>{dateLabel(task)}{timeLabel(task) ? ` ${timeLabel(task)}` : ""}</span>
        </div>
      </div>
      {isPending && canDecide && (
        <div className="flex gap-1.5 mt-2 pt-2" style={{ borderTop: "1px solid var(--c-border)" }} onClick={(e) => e.stopPropagation()}>
          {confirmingReject ? (
            <>
              <Button size="sm" variant="danger" className="flex-1 justify-center" onClick={() => onReject(task.id)}>Confirm reject?</Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmingReject(false)}><X size={13} /></Button>
            </>
          ) : (
            <>
              <Button size="sm" className="flex-1 justify-center" onClick={() => onApprove(task.id)}><Check size={13} /> Approve</Button>
              <Button size="sm" variant="danger" className="flex-1 justify-center" onClick={() => setConfirmingReject(true)}><XCircle size={13} /> Reject</Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function BoardView({ tasks, onMove, onOpen, onNew, canDecide, onApprove, onReject, settings }) {
  const STATUSES = getStatuses(settings);
  const [dragOver, setDragOver] = useState(null);
  const onDragStart = (e, id) => e.dataTransfer.setData("text/plain", id);
  const onDrop = (e, status) => {
    e.preventDefault();
    const id = e.dataTransfer.getData("text/plain");
    onMove(id, status);
    setDragOver(null);
  };
  return (
    <div className="p-5 md:p-8">
      <div className="flex justify-end mb-4">
        <Button onClick={onNew}><Plus size={15} /> New task</Button>
      </div>
      <div className="flex gap-4 overflow-x-auto pb-4">
        {STATUSES.map((s) => {
          const items = tasks.filter((t) => t.status === s.key && !t.archived);
          return (
            <div key={s.key} onDragOver={(e) => { e.preventDefault(); setDragOver(s.key); }}
              onDragLeave={() => setDragOver(null)} onDrop={(e) => onDrop(e, s.key)}
              className="rounded-xl p-3 shrink-0" style={{
                width: 270, background: "var(--c-surface)",
                border: `1px solid ${dragOver === s.key ? s.color : "var(--c-border)"}`,
                transition: "border-color .1s",
              }}>
              <div className="flex items-center gap-2 mb-3 px-1">
                <span className="w-2 h-2 rounded-full" style={{ background: s.color }} />
                <span className="text-sm font-semibold">{s.label}</span>
                <span className="text-xs ml-auto" style={{ color: "var(--c-text-dim)" }}>{items.length}</span>
              </div>
              <div style={{ minHeight: 40 }}>
                {items.map((t) => <TaskCard key={t.id} task={t} onDragStart={onDragStart} onClick={onOpen} canDecide={canDecide} onApprove={onApprove} onReject={onReject} settings={settings} />)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Task List                                                              */
/* ---------------------------------------------------------------------- */

function TaskListView({ tasks, onOpen, onNew, currentUser, settings }) {
  const STATUSES = getStatuses(settings);
  const [search, setSearch] = useState("");
  const [statusF, setStatusF] = useState("");
  const [prF, setPrF] = useState("");
  const [hideArchived, setHideArchived] = useState(false);
  const [sortKey, setSortKey] = useState("dueDate");
  const [sortDir, setSortDir] = useState(1);
  const canExport = can(currentUser, "export", settings);

  const filtered = useMemo(() => {
    let list = tasks.filter((t) =>
      (!search || `${t.title} ${t.project} ${t.assignee} ${t.assignee2 || ""} ${t.createdBy || ""}`.toLowerCase().includes(search.toLowerCase())) &&
      (!statusF || t.status === statusF) &&
      (!prF || t.priority === prF) &&
      (!hideArchived || !t.archived)
    );
    list.sort((a, b) => {
      const av = a[sortKey] || "", bv = b[sortKey] || "";
      return av > bv ? sortDir : av < bv ? -sortDir : 0;
    });
    return list;
  }, [tasks, search, statusF, prF, hideArchived, sortKey, sortDir]);

  const exportToExcel = () => {
    const rows = filtered.map((t) => ({
      ID: t.ticket,
      Title: t.title,
      Status: STATUSES.find((s) => s.key === t.status)?.label || t.status,
      Priority: PRIORITIES.find((p) => p.key === t.priority)?.label || t.priority,
      "Opened by": t.createdBy || "",
      Assignee: [t.assignee, t.assignee2].filter(Boolean).join(", ") || "Unassigned",
      "Due date": t.dueDate || "",
      Days: taskDays(t),
      Project: t.project || "",
      "Support type": t.supportType || "",
      Products: (t.products || []).join(", "),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Tasks");
    XLSX.writeFile(wb, "gateflow-tasks.xlsx");
  };

  const toggleSort = (k) => { if (sortKey === k) setSortDir((d) => -d); else { setSortKey(k); setSortDir(1); } };
  const Th = ({ k, children }) => (
    <th onClick={() => toggleSort(k)} className="text-left px-3 py-2 text-xs font-semibold cursor-pointer select-none" style={{ color: "var(--c-text-dim)" }}>
      <span className="inline-flex items-center gap-1">{children}<ArrowUpDown size={11} /></span>
    </th>
  );

  return (
    <div className="p-5 md:p-8">
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="relative flex-1 min-w-[180px]">
          <Search size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2" color="var(--c-text-dim)" />
          <Input style={{ paddingLeft: 30 }} placeholder="Search tasks..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Select style={{ width: 150 }} value={statusF} onChange={(e) => setStatusF(e.target.value)}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </Select>
        <Select style={{ width: 150 }} value={prF} onChange={(e) => setPrF(e.target.value)}>
          <option value="">All priorities</option>
          {PRIORITIES.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
        </Select>
        <label className="flex items-center gap-1.5 text-xs" style={{ color: "var(--c-text-dim)" }}>
          <input type="checkbox" checked={hideArchived} onChange={(e) => setHideArchived(e.target.checked)} />
          Hide archived
        </label>
        {canExport && <Button variant="subtle" onClick={exportToExcel}><Download size={15} /> Export</Button>}
        <Button onClick={onNew}><Plus size={15} /> New task</Button>
      </div>

      <div className="rounded-xl overflow-x-auto" style={{ border: "1px solid var(--c-border)" }}>
        <table className="w-full text-sm" style={{ minWidth: 640 }}>
          <thead style={{ background: "var(--c-surface-2)" }}>
            <tr>
              <Th k="ticket">ID</Th>
              <Th k="title">Task</Th>
              <Th k="status">Status</Th>
              <Th k="priority">Priority</Th>
              <Th k="createdBy">Opened by</Th>
              <Th k="assignee">Assignee</Th>
              <Th k="dueDate">Due date</Th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((t) => {
              const s = STATUSES.find((x) => x.key === t.status);
              const p = PRIORITIES.find((x) => x.key === t.priority);
              return (
                <tr key={t.id} onClick={() => onOpen(t)} className="cursor-pointer hover:opacity-80"
                  style={{ background: "var(--c-surface)", borderTop: "1px solid var(--c-border)" }}>
                  <td className="px-3 py-2.5"><Ticket id={t.ticket} /></td>
                  <td className="px-3 py-2.5 font-medium">{t.title}</td>
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-1.5">
                      <Badge color={s?.color}>{s?.label}</Badge>
                      {t.archived && <Badge color="var(--c-text-dim)">Archived</Badge>}
                    </div>
                  </td>
                  <td className="px-3 py-2.5"><Badge color={p?.color}>{p?.label}</Badge></td>
                  <td className="px-3 py-2.5" style={{ color: "var(--c-text-dim)" }}>{t.createdBy || "—"}</td>
                  <td className="px-3 py-2.5" style={{ color: "var(--c-text-dim)" }}>{[t.assignee, t.assignee2].filter(Boolean).join(", ") || "—"}</td>
                  <td className="px-3 py-2.5" style={{ color: isOverdue(t) ? "var(--c-danger)" : "var(--c-text-dim)" }}>{dateLabel(t)}</td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr><td colSpan={7} className="text-center py-10" style={{ color: "var(--c-text-dim)" }}>No tasks found</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Calendar                                                               */
/* ---------------------------------------------------------------------- */

function CalendarView({ tasks, users, onOpen, settings }) {
  const STATUSES = getStatuses(settings);
  const [cursor, setCursor] = useState(() => { const d = new Date(); d.setDate(1); return d; });
  const [userFilter, setUserFilter] = useState("");
  const year = cursor.getFullYear(), month = cursor.getMonth();
  const firstDay = new Date(year, month, 1);
  const startOffset = firstDay.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < startOffset; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);

  const filteredTasks = useMemo(() => {
    return userFilter ? tasks.filter((t) => t.assignee === userFilter || t.assignee2 === userFilter) : tasks;
  }, [tasks, userFilter]);

  const tasksByDay = useMemo(() => {
    const map = {};
    filteredTasks.forEach((t) => {
      if (!t.dueDate) return;
      for (let i = 0; i < taskDays(t); i++) {
        const key = addDaysStr(t.dueDate, i);
        (map[key] = map[key] || []).push(t);
      }
    });
    return map;
  }, [filteredTasks]);

  const monthLabel = cursor.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const weekdays = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

  return (
    <div className="p-5 md:p-8">
      <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
        <h2 className="font-semibold" style={{ fontFamily: "var(--f-display)", fontSize: 18 }}>{monthLabel}</h2>
        <div className="flex items-center gap-2 flex-wrap">
          <Select style={{ width: 170 }} value={userFilter} onChange={(e) => setUserFilter(e.target.value)}>
            <option value="">All users</option>
            {users.map((u) => <option key={u.id} value={u.name}>{u.name}</option>)}
          </Select>
          <Button variant="ghost" size="sm" onClick={() => setCursor(new Date(year, month - 1, 1))}><ChevronLeft size={15} /></Button>
          <Button variant="ghost" size="sm" onClick={() => setCursor(new Date())}>Today</Button>
          <Button variant="ghost" size="sm" onClick={() => setCursor(new Date(year, month + 1, 1))}><ChevronRight size={15} /></Button>
        </div>
      </div>
      <div className="grid grid-cols-7 gap-px rounded-xl overflow-hidden" style={{ background: "var(--c-border)" }}>
        {weekdays.map((w) => (
          <div key={w} className="text-center text-xs py-2 font-semibold" style={{ background: "var(--c-surface-2)", color: "var(--c-text-dim)" }}>{w}</div>
        ))}
        {cells.map((d, i) => {
          const dateStr = d ? `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
          const dayTasks = dateStr ? tasksByDay[dateStr] || [] : [];
          const today = new Date(); today.setHours(0, 0, 0, 0);
          const isToday = dateStr && new Date(dateStr + "T00:00:00").getTime() === today.getTime();
          return (
            <div key={i} className="p-1 sm:p-1.5 min-h-[64px] sm:min-h-[86px]" style={{ background: "var(--c-surface)", opacity: d ? 1 : 0.4 }}>
              {d && (
                <>
                  <div className="text-xs mb-1 w-5 h-5 flex items-center justify-center rounded-full"
                    style={{ background: isToday ? "var(--c-accent)" : "transparent", color: isToday ? "#06251c" : "var(--c-text-dim)", fontWeight: isToday ? 700 : 400 }}>
                    {d}
                  </div>
                  <div className="space-y-1">
                    {dayTasks.slice(0, 3).map((t) => {
                      const s = STATUSES.find((x) => x.key === t.status);
                      return (
                        <div key={t.id} onClick={() => onOpen(t)} className="text-[11px] px-1.5 py-0.5 rounded truncate cursor-pointer"
                          style={{ background: `color-mix(in srgb, ${s?.color} 18%, transparent)`, color: s?.color }}>
                          {taskDays(t) > 1 ? `[${dayNumber(t, dateStr)}/${taskDays(t)}] ` : ""}{timeLabel(t) ? `${timeLabel(t)} ` : ""}{t.title}
                        </div>
                      );
                    })}
                    {dayTasks.length > 3 && <div className="text-[10px]" style={{ color: "var(--c-text-dim)" }}>+{dayTasks.length - 3} more</div>}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Settings                                                                */
/* ---------------------------------------------------------------------- */

function AccountModal({ currentUser, roleName, onClose, onSave, notify }) {
  const [name, setName] = useState(currentUser.name);
  const [email, setEmail] = useState(currentUser.email || "");
  const [password, setPassword] = useState("");

  const save = () => {
    if (!name.trim() || !email.trim()) { notify("Please fill in name and email", "error"); return; }
    onSave({ ...currentUser, name: name.trim(), email: email.trim(), password: password.trim() || currentUser.password });
  };

  return (
    <Modal title="My Account" onClose={onClose}>
      <Field label="Username"><div style={{ ...inputStyle, opacity: 0.7 }}>{currentUser.username}</div></Field>
      <Field label="Role"><div style={{ ...inputStyle, opacity: 0.7 }}>{roleName}</div></Field>
      <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label="New password"><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Leave blank to keep current password" /></Field>
      <div className="flex justify-end gap-2 mt-2">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={save}>Save</Button>
      </div>
    </Modal>
  );
}

function SettingsView({ settings, setSettings, users, setUsers, currentUser, notify }) {
  const [url, setUrl] = useState(settings.sheetsUrl);
  const [useSheets, setUseSheets] = useState(settings.useSheets);
  const [testing, setTesting] = useState(false);
  const [newUser, setNewUser] = useState({ username: "", password: "", name: "", email: "", role: "member" });
  const [editingId, setEditingId] = useState(null);
  const [cfgPrefix, setCfgPrefix] = useState(settings.ticketPrefix || "OPT");
  const [cfgSlaMin, setCfgSlaMin] = useState(settings.slaMinDays ?? 3);
  const [cfgSlaMax, setCfgSlaMax] = useState(settings.slaMaxDays ?? 10);
  const [cfgMaxFile, setCfgMaxFile] = useState(settings.maxFileSizeMB ?? 30);
  const [cfgTimeout, setCfgTimeout] = useState(settings.uploadTimeoutSec ?? 180);
  const [cfgIdle, setCfgIdle] = useState(settings.idleTimeoutMin ?? 60);
  const [columns, setColumns] = useState(settings.kanbanColumns || DEFAULT_KANBAN_MIDDLE);
  const [newColumnLabel, setNewColumnLabel] = useState("");
  const [supportTypes, setSupportTypes] = useState(settings.supportTypes || DEFAULT_SUPPORT_TYPES);
  const [newSupportType, setNewSupportType] = useState("");
  const [categories, setCategories] = useState(settings.productCategories || DEFAULT_PRODUCT_CATEGORIES);
  const [reminderDay, setReminderDay] = useState(settings.reminderDay ?? 1);
  const [reminderHour, setReminderHour] = useState(settings.reminderHour ?? 9);
  const [applyingSchedule, setApplyingSchedule] = useState(false);
  const canConfig = can(currentUser, "settings", settings);
  const [roles, setRoles] = useState(settings.roles || DEFAULT_ROLES);
  const roleList = getRoles({ roles });
  const persistRoles = (next) => { setRoles(next); commitSettings({ ...settings, roles: next }); };
  const updateRole = (key, patch) => setRoles(roles.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const commitRoles = () => persistRoles(roles);
  const toggleRole = (key, patch) => persistRoles(roles.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const [newRoleName, setNewRoleName] = useState("");
  const addRole = () => {
    const name = newRoleName.trim(); if (!name) return;
    let key = slugifyKey(name) || "role"; while (roles.some((x) => x.key === key)) key += "_";
    persistRoles([...roles, { key, label: name }]); setNewRoleName("");
  };
  const removeRole = (key) => {
    if (key === "admin") return;
    if (users.some((u) => u.role === key)) { notify("Move its members to another role first", "error"); return; }
    persistRoles(roles.filter((x) => x.key !== key));
  };
  const commitSettings = async (s) => {
    setSettings(s);
    try { await saveSettings(s); }
    catch { notify("Saved on this device only — could not reach Google Sheets, so others won't see it", "error"); }
  };
  const sheetsConnected = settings.useSheets && !!settings.sheetsUrl;

  const testConnection = async () => {
    if (!url.trim()) { notify("Please enter the Web App URL", "error"); return; }
    setTesting(true);
    try {
      const res = await fetch(`${url}?action=load&key=tasks`);
      if (!res.ok) throw new Error();
      await res.json();
      notify("Connected to Google Sheets successfully", "success");
    } catch {
      notify("Connection failed — check the URL and deployment again", "error");
    }
    setTesting(false);
  };

  const save = async () => {
    const s = { ...settings, useSheets, sheetsUrl: url.trim() };
    await commitSettings(s);
    notify("Settings saved", "success");
  };

  const saveAppConfig = async () => {
    const s = {
      ...settings,
      ticketPrefix: cfgPrefix.trim() || "OPT",
      slaMinDays: Number(cfgSlaMin) || 3,
      slaMaxDays: Number(cfgSlaMax) || 10,
      maxFileSizeMB: Number(cfgMaxFile) || 30,
      uploadTimeoutSec: Number(cfgTimeout) || 180,
      idleTimeoutMin: Number(cfgIdle) || 60,
    };
    await commitSettings(s);
    notify("App configuration saved", "success");
  };

  const persistColumns = async (list) => {
    setColumns(list);
    const s = { ...settings, kanbanColumns: list };
    await commitSettings(s);
  };
  const addColumn = () => {
    if (!newColumnLabel.trim()) return;
    const existingKeys = ["pending", "done", ...columns.map((c) => c.key)];
    const key = slugifyKey(newColumnLabel, existingKeys);
    persistColumns([...columns, { key, label: newColumnLabel.trim(), color: COLUMN_COLOR_OPTIONS[0].value }]);
    setNewColumnLabel("");
    notify("Column added", "success");
  };
  const updateColumn = (idx, patch) => {
    persistColumns(columns.map((c, i) => (i === idx ? { ...c, ...patch } : c)));
  };
  const removeColumn = (idx) => {
    persistColumns(columns.filter((_, i) => i !== idx));
    notify("Column removed — existing tasks keep their status but won't show a column on the board", "info");
  };
  const moveColumn = (idx, dir) => {
    const next = [...columns];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    persistColumns(next);
  };

  const persistSupportTypes = async (list) => {
    setSupportTypes(list);
    const s = { ...settings, supportTypes: list };
    await commitSettings(s);
  };
  const addSupportType = () => {
    if (!newSupportType.trim() || supportTypes.includes(newSupportType.trim())) return;
    persistSupportTypes([...supportTypes, newSupportType.trim()]);
    setNewSupportType("");
  };
  const removeSupportType = (idx) => persistSupportTypes(supportTypes.filter((_, i) => i !== idx));

  const persistCategories = async (list) => {
    setCategories(list);
    const s = { ...settings, productCategories: list };
    await commitSettings(s);
  };
  const addCategory = () => persistCategories([...categories, { group: "New group", items: [] }]);
  const updateCategoryGroup = (idx, group) => persistCategories(categories.map((c, i) => (i === idx ? { ...c, group } : c)));
  const updateCategoryItems = (idx, itemsText) => {
    const items = itemsText.split(",").map((s) => s.trim()).filter(Boolean);
    persistCategories(categories.map((c, i) => (i === idx ? { ...c, items } : c)));
  };
  const removeCategory = (idx) => persistCategories(categories.filter((_, i) => i !== idx));

  const applyReminderSchedule = async () => {
    if (!sheetsConnected) { notify("Connect Google Sheets first", "error"); return; }
    setApplyingSchedule(true);
    try {
      const res = await fetch(settings.sheetsUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "updateReminderSchedule", day: Number(reminderDay), hour: Number(reminderHour) }),
      });
      const json = await res.json();
      if (json.ok) {
        const s = { ...settings, reminderDay: Number(reminderDay), reminderHour: Number(reminderHour) };
        await commitSettings(s);
        notify("Reminder schedule updated", "success");
      } else {
        notify("Failed to update schedule — check the Apps Script is the latest version", "error");
      }
    } catch {
      notify("Failed to update schedule", "error");
    }
    setApplyingSchedule(false);
  };

  const addUser = () => {
    if (!newUser.username || !newUser.password || !newUser.name || !newUser.email) { notify("Please fill in all fields", "error"); return; }
    setUsers([...users, { id: uid(), ...newUser }]);
    setNewUser({ username: "", password: "", name: "", email: "", role: "member" });
    notify("Member added", "success");
  };

  const startEdit = (u) => {
    setEditingId(u.id);
    setNewUser({ username: u.username, password: u.password, name: u.name, email: u.email || "", role: u.role });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setNewUser({ username: "", password: "", name: "", email: "", role: "member" });
  };

  const saveEditedUser = () => {
    if (!newUser.username || !newUser.password || !newUser.name || !newUser.email) { notify("Please fill in all fields", "error"); return; }
    setUsers(users.map((u) => (u.id === editingId ? { ...u, ...newUser } : u)));
    cancelEdit();
    notify("Member updated", "success");
  };

  const deleteUser = (id) => {
    if (id === currentUser.id) { notify("You can't delete your own account while logged in", "error"); return; }
    const target = users.find((u) => u.id === id);
    if (target?.role === "admin" && users.filter((u) => u.role === "admin").length <= 1) {
      notify("Can't delete the last admin account", "error");
      return;
    }
    setUsers(users.filter((u) => u.id !== id));
    if (editingId === id) cancelEdit();
    notify("Member removed", "success");
  };

  if (!canConfig) {
    return (
      <div className="p-5 md:p-8">
        <p className="text-sm" style={{ color: "var(--c-text-dim)" }}>You don't have access to this page.</p>
      </div>
    );
  }

  return (
    <div className="p-5 md:p-8 max-w-2xl space-y-6">
      <div className="rounded-xl p-5" style={{ background: "var(--c-surface)", border: "1px solid var(--c-border)" }}>
        <h3 className="font-semibold mb-1 flex items-center gap-2"><Link2 size={16} /> Connect Google Sheets</h3>
        <p className="text-xs mb-4" style={{ color: "var(--c-text-dim)" }}>
          Uses a Google Apps Script Web App as a secure bridge to your Google Sheet (see the setup steps shared in chat). When connected, GateFlow also emails Technical Leaders on new requests, emails Sales on approval decisions, and syncs task due dates to the assignee's Google Calendar — this needs each team member's email set below.
        </p>
        <Field label="Apps Script Web App URL">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://script.google.com/macros/s/xxxx/exec" />
        </Field>
        <div className="flex items-center gap-2 mb-4">
          <input type="checkbox" checked={useSheets} onChange={(e) => setUseSheets(e.target.checked)} id="useSheets" />
          <label htmlFor="useSheets" className="text-sm">Use Google Sheets as the primary database (off = use built-in local storage)</label>
        </div>
        <div className="flex gap-2">
          <Button variant="subtle" onClick={testConnection} disabled={testing}>
            {testing ? <Loader2 size={14} className="animate-spin" /> : <Wifi size={14} />} Test connection
          </Button>
          <Button onClick={save}>Save settings</Button>
        </div>
      </div>

      <div className="rounded-xl p-5" style={{ background: "var(--c-surface)", border: "1px solid var(--c-border)" }}>
        <h3 className="font-semibold mb-3 flex items-center gap-2"><SettingsIcon size={16} /> App Configuration</h3>
        <Field label="Ticket ID Prefix"><Input value={cfgPrefix} onChange={(e) => setCfgPrefix(e.target.value)} placeholder="OPT" /></Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="SLA minimum days (Test Report)"><Input type="number" min="0" value={cfgSlaMin} onChange={(e) => setCfgSlaMin(e.target.value)} /></Field>
          <Field label="SLA maximum days (Test Report)"><Input type="number" min="0" value={cfgSlaMax} onChange={(e) => setCfgSlaMax(e.target.value)} /></Field>
          <Field label="Max attachment size (MB)"><Input type="number" min="1" value={cfgMaxFile} onChange={(e) => setCfgMaxFile(e.target.value)} /></Field>
          <Field label="Upload timeout (seconds)"><Input type="number" min="10" value={cfgTimeout} onChange={(e) => setCfgTimeout(e.target.value)} /></Field>
          <Field label="Auto sign-out (minutes)"><Input type="number" min="1" value={cfgIdle} onChange={(e) => setCfgIdle(e.target.value)} /></Field>
        </div>
        <Button onClick={saveAppConfig}>Save configuration</Button>
      </div>

      <div className="rounded-xl p-5" style={{ background: "var(--c-surface)", border: "1px solid var(--c-border)" }}>
        <h3 className="font-semibold mb-1 flex items-center gap-2"><Trello size={16} /> Kanban Columns</h3>
        <p className="text-xs mb-3" style={{ color: "var(--c-text-dim)" }}>
          "Pending Approval" and "Done" are fixed. Manage the stages in between.
        </p>
        <div className="space-y-2 mb-3">
          {columns.map((col, idx) => (
            <div key={col.key} className="flex items-center gap-2 p-2 rounded-lg" style={{ background: "var(--c-surface-2)" }}>
              <div className="flex flex-col gap-0.5">
                <button onClick={() => moveColumn(idx, -1)} disabled={idx === 0} style={{ color: "var(--c-text-dim)", opacity: idx === 0 ? 0.3 : 1 }}><ChevronLeft size={12} style={{ transform: "rotate(90deg)" }} /></button>
                <button onClick={() => moveColumn(idx, 1)} disabled={idx === columns.length - 1} style={{ color: "var(--c-text-dim)", opacity: idx === columns.length - 1 ? 0.3 : 1 }}><ChevronRight size={12} style={{ transform: "rotate(90deg)" }} /></button>
              </div>
              <Input value={col.label} onChange={(e) => updateColumn(idx, { label: e.target.value })} style={{ flex: 1 }} />
              <Select value={col.color} onChange={(e) => updateColumn(idx, { color: e.target.value })} style={{ width: 110 }}>
                {COLUMN_COLOR_OPTIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </Select>
              <button onClick={() => removeColumn(idx)} style={{ color: "var(--c-danger)" }}><Trash2 size={15} /></button>
            </div>
          ))}
          {columns.length === 0 && <p className="text-xs" style={{ color: "var(--c-text-dim)" }}>No middle columns — tasks go straight from Pending Approval to Done.</p>}
        </div>
        <div className="flex gap-2">
          <Input placeholder="New column name" value={newColumnLabel} onChange={(e) => setNewColumnLabel(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addColumn()} />
          <Button size="sm" onClick={addColumn}><Plus size={14} /> Add column</Button>
        </div>
      </div>

      <div className="rounded-xl p-5" style={{ background: "var(--c-surface)", border: "1px solid var(--c-border)" }}>
        <h3 className="font-semibold mb-3">Support Types</h3>
        <div className="flex flex-wrap gap-2 mb-3">
          {supportTypes.map((s, idx) => (
            <div key={s} className="flex items-center gap-1.5 text-xs pl-2.5 pr-1.5 py-1 rounded-md" style={{ background: "var(--c-surface-2)", border: "1px solid var(--c-border)" }}>
              {s}
              <button onClick={() => removeSupportType(idx)} style={{ color: "var(--c-text-dim)" }}><X size={12} /></button>
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <Input placeholder="New support type" value={newSupportType} onChange={(e) => setNewSupportType(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addSupportType()} />
          <Button size="sm" onClick={addSupportType}><Plus size={14} /> Add</Button>
        </div>
      </div>

      <div className="rounded-xl p-5" style={{ background: "var(--c-surface)", border: "1px solid var(--c-border)" }}>
        <h3 className="font-semibold mb-3">Product Categories</h3>
        <div className="space-y-3 mb-3">
          {categories.map((cat, idx) => (
            <div key={idx} className="p-3 rounded-lg" style={{ background: "var(--c-surface-2)" }}>
              <div className="flex items-center gap-2 mb-2">
                <Input value={cat.group} onChange={(e) => updateCategoryGroup(idx, e.target.value)} placeholder="Group name" style={{ flex: 1 }} />
                <button onClick={() => removeCategory(idx)} style={{ color: "var(--c-danger)" }}><Trash2 size={15} /></button>
              </div>
              <TextArea defaultValue={cat.items.join(", ")} onBlur={(e) => updateCategoryItems(idx, e.target.value)} placeholder="Items, separated by commas" />
            </div>
          ))}
        </div>
        <Button size="sm" onClick={addCategory}><Plus size={14} /> Add category</Button>
      </div>

      <div className="rounded-xl p-5" style={{ background: "var(--c-surface)", border: "1px solid var(--c-border)" }}>
        <h3 className="font-semibold mb-1">Weekly Reminder Schedule</h3>
        <p className="text-xs mb-3" style={{ color: "var(--c-text-dim)" }}>
          Requires Google Sheets to be connected. Changing this re-schedules the reminder in Apps Script — no need to touch the code.
        </p>
        <div className="grid grid-cols-2 gap-3 mb-3">
          <Field label="Day">
            <Select value={reminderDay} onChange={(e) => setReminderDay(e.target.value)}>
              <option value="0">Sunday</option>
              <option value="1">Monday</option>
              <option value="2">Tuesday</option>
              <option value="3">Wednesday</option>
              <option value="4">Thursday</option>
              <option value="5">Friday</option>
              <option value="6">Saturday</option>
            </Select>
          </Field>
          <Field label="Hour (24h)"><Input type="number" min="0" max="23" value={reminderHour} onChange={(e) => setReminderHour(e.target.value)} /></Field>
        </div>
        <Button onClick={applyReminderSchedule} disabled={applyingSchedule || !sheetsConnected}>
          {applyingSchedule ? <Loader2 size={14} className="animate-spin" /> : null} Apply schedule
        </Button>
        {!sheetsConnected && <p className="text-xs mt-2" style={{ color: "var(--c-text-dim)" }}>Connect Google Sheets above first.</p>}
      </div>

      {currentUser.role === "admin" && (
        <div className="rounded-xl p-5" style={{ background: "var(--c-surface)", border: "1px solid var(--c-border)" }}>
          <h3 className="font-semibold mb-1 flex items-center gap-2"><Users size={16} /> Roles &amp; Email Triggers</h3>
          <p className="text-xs mb-3" style={{ color: "var(--c-text-dim)" }}>Rename roles, choose what each can do, and which roles receive emails. Admin always has full access.</p>
          <div className="space-y-3 mb-3">
            {roles.map((rl) => (
              <div key={rl.key} className="rounded-lg p-3" style={{ background: "var(--c-surface-2)" }}>
                <div className="flex items-center gap-2 mb-2">
                  <Input value={rl.label} disabled={rl.key === "admin"} onChange={(e) => updateRole(rl.key, { label: e.target.value })} onBlur={commitRoles} />
                  {rl.key !== "admin" && <button onClick={() => removeRole(rl.key)} title="Delete role" style={{ color: "var(--c-danger)" }}><Trash2 size={14} /></button>}
                </div>
                {rl.key === "admin" ? <p className="text-xs" style={{ color: "var(--c-text-dim)" }}>Full access (locked)</p> : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-sm">
                    {PERMISSIONS.map((pm) => (
                      <label key={pm.key} className="flex items-center gap-2"><input type="checkbox" checked={!!rl[pm.key]} onChange={(e) => toggleRole(rl.key, { [pm.key]: e.target.checked })} /> {pm.label}</label>
                    ))}
                    <label className="flex items-center gap-2"><input type="checkbox" checked={!!rl.needsApproval} onChange={(e) => toggleRole(rl.key, { needsApproval: e.target.checked })} /> Their requests need approval</label>
                    <label className="flex items-center gap-2"><input type="checkbox" checked={!!rl.emailRequests} onChange={(e) => toggleRole(rl.key, { emailRequests: e.target.checked })} /> Email: new / resubmitted requests</label>
                    <label className="flex items-center gap-2"><input type="checkbox" checked={!!rl.emailWeekly} onChange={(e) => toggleRole(rl.key, { emailWeekly: e.target.checked })} /> Email: weekly team summary</label>
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <Input placeholder="New role name" value={newRoleName} onChange={(e) => setNewRoleName(e.target.value)} />
            <Button size="sm" onClick={addRole}><Plus size={14} /> Add role</Button>
          </div>
        </div>
      )}

      {currentUser.role === "admin" && (
        <div className="rounded-xl p-5" style={{ background: "var(--c-surface)", border: "1px solid var(--c-border)" }}>
          <h3 className="font-semibold mb-3 flex items-center gap-2"><Users size={16} /> Team members</h3>
          <div className="space-y-2 mb-4">
            {users.map((u) => (
              <div key={u.id} className="flex items-center justify-between text-sm px-3 py-2 rounded-lg" style={{ background: editingId === u.id ? "var(--c-surface)" : "var(--c-surface-2)", border: editingId === u.id ? "1px solid var(--c-accent)" : "1px solid transparent" }}>
                <div className="min-w-0">
                  <div>{u.name} <span style={{ color: "var(--c-text-dim)" }}>({u.username})</span></div>
                  {u.email && <div className="text-xs" style={{ color: "var(--c-text-dim)" }}>{u.email}</div>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge color="var(--c-info)">{roleLabel({ roles }, u.role)}</Badge>
                  <button onClick={() => startEdit(u)} title="Edit" style={{ color: "var(--c-text-dim)" }}><Pencil size={14} /></button>
                  <button onClick={() => deleteUser(u.id)} title="Delete" style={{ color: "var(--c-danger)" }}><Trash2 size={14} /></button>
                </div>
              </div>
            ))}
          </div>
          {editingId && (
            <p className="text-xs mb-2" style={{ color: "var(--c-amber)" }}>Editing {newUser.name}</p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Input placeholder="Name" value={newUser.name} onChange={(e) => setNewUser({ ...newUser, name: e.target.value })} />
            <Input placeholder="Email (for notifications)" type="email" value={newUser.email} onChange={(e) => setNewUser({ ...newUser, email: e.target.value })} />
            <Input placeholder="username" value={newUser.username} onChange={(e) => setNewUser({ ...newUser, username: e.target.value })} />
            <Input placeholder="password" value={newUser.password} onChange={(e) => setNewUser({ ...newUser, password: e.target.value })} />
            <Select value={newUser.role} onChange={(e) => setNewUser({ ...newUser, role: e.target.value })}>
              {roleList.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </Select>
          </div>
          <div className="flex gap-2 mt-3">
            {editingId && <Button variant="ghost" size="sm" onClick={cancelEdit}>Cancel</Button>}
            <Button size="sm" onClick={editingId ? saveEditedUser : addUser}>
              {editingId ? (<><Pencil size={14} /> Save changes</>) : (<><Plus size={14} /> Add member</>)}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Root App                                                               */
/* ---------------------------------------------------------------------- */

export default function App() {
  const [ready, setReady] = useState(false);
  const [currentUser, setCurrentUser] = useState(null);
  const [users, setUsers] = useState(DEFAULT_USERS);
  const [tasks, setTasks] = useState([]);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [page, setPage] = useState("dashboard");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [taskModal, setTaskModal] = useState(null); // {} new, {task} edit, null closed
  const [accountModalOpen, setAccountModalOpen] = useState(false);

  const notify = useCallback((msg, type = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  }, []);

  useEffect(() => {
    (async () => {
      let s = await loadSettings();
      if (s.useSheets && s.sheetsUrl) {
        try {
          const cfg = await loadCollection("config", s);
          if (cfg[0]) { const { id, ...shared } = cfg[0]; s = { ...s, ...shared }; }
        } catch { /* fall back to this device's copy */ }
      }
      setSettings(s);
      let loadedUsers = DEFAULT_USERS;
      try {
        const [u, t] = await Promise.all([
          loadCollection("users", s), loadCollection("tasks", s),
        ]);
        loadedUsers = u.length ? u : DEFAULT_USERS;
        setUsers(loadedUsers);
        setTasks(t);
        if (!u.length) await saveCollection("users", DEFAULT_USERS, s);
      } catch (e) {
        notify("Failed to load data from Google Sheets — using local data instead", "error");
        setUsers(DEFAULT_USERS);
      }
      const sessionId = await loadSession();
      if (sessionId) {
        const match = loadedUsers.find((u) => u.id === sessionId);
        if (match) setCurrentUser(match);
      }
      setReady(true);
    })();
  }, [notify]);

  const handleLogin = (user) => {
    setCurrentUser(user);
    saveSession(user.id);
  };
  const handleLogout = () => {
    setCurrentUser(null);
    saveSession(null);
  };

  useEffect(() => {
    if (!currentUser) return;
    let timer;
    const idleMs = (settings.idleTimeoutMin || 60) * 60 * 1000;
    const resetTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        setCurrentUser(null);
        saveSession(null);
        notify(`Signed out after ${settings.idleTimeoutMin || 60} minute(s) of inactivity`, "info");
      }, idleMs);
    };
    const events = ["mousemove", "mousedown", "keydown", "touchstart", "scroll"];
    events.forEach((ev) => window.addEventListener(ev, resetTimer));
    resetTimer();
    return () => {
      clearTimeout(timer);
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
    };
  }, [currentUser, notify, settings.idleTimeoutMin]);

  const pendingSaves = useRef(0);
  const persist = async (key, data, extra) => {
    pendingSaves.current += 1;
    try { await saveCollection(key, data, settings, extra); }
    catch { notify("Failed to save — this change was NOT stored. Please try again.", "error"); }
    finally { pendingSaves.current -= 1; }
  };

  const updateUsers = (list) => { setUsers(list); persist("users", list); };
  const updateTasks = (list) => {
    // Stamp changed tasks so the server can keep the newest copy, and tell it
    // which tasks were deliberately deleted (everything else it keeps).
    const stamp = Date.now();
    const prevById = {};
    tasks.forEach((t) => { prevById[t.id] = t; });
    const stamped = list.map((t) => (prevById[t.id] === t ? t : { ...t, updatedAt: stamp }));
    const keptIds = new Set(stamped.map((t) => t.id));
    const deletedIds = tasks.filter((t) => !keptIds.has(t.id)).map((t) => t.id);
    setTasks(stamped);
    persist("tasks", stamped, { deletedIds });
  };

  // Pick up tasks other people created while this tab was in the background.
  useEffect(() => {
    if (!currentUser || !(settings.useSheets && settings.sheetsUrl)) return;
    const refresh = async () => {
      if (document.visibilityState !== "visible" || taskModal !== null || pendingSaves.current > 0) return;
      try { setTasks(await loadCollection("tasks", settings)); } catch { /* keep what's on screen */ }
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [currentUser, settings, taskModal]);

  const saveTask = (form) => {
    if (form.id) {
      updateTasks(tasks.map((t) => (t.id === form.id ? { ...form } : t)));
      notify("Task saved");
    } else {
      const ticket = form.ticket || nextTicket(tasks, "ticket", settings.ticketPrefix || "OPT");
      updateTasks([...tasks, { ...form, id: uid(), ticket, createdBy: currentUser.name, createdAt: new Date().toISOString() }]);
      notify(form.status === "pending" ? "Request submitted for approval" : "Task saved");
    }
    setTaskModal(null);
  };
  const deleteTask = (id) => { updateTasks(tasks.filter((t) => t.id !== id)); setTaskModal(null); notify("Task deleted"); };
  const moveTask = (id, status) => updateTasks(tasks.map((t) => (t.id === id ? { ...t, status } : t)));

  const approveTask = (id) => {
    updateTasks(tasks.map((t) => (t.id === id ? { ...t, status: "backlog" } : t)));
    notify("Approved — moved to Not Started");
  };
  const rejectTask = (id) => {
    updateTasks(tasks.map((t) => (t.id === id ? { ...t, rejected: true } : t)));
    notify("Marked as rejected — sent back for edits", "info");
  };
  const addComment = (taskId, comments) => {
    updateTasks(tasks.map((t) => (t.id === taskId ? { ...t, comments } : t)));
  };
  const toggleArchive = (id) => {
    const t = tasks.find((x) => x.id === id);
    if (!t) return;
    updateTasks(tasks.map((x) => (x.id === id ? { ...x, archived: !x.archived } : x)));
    notify(t.archived ? "Unarchived — visible on the board again" : "Archived — hidden from the board");
    setTaskModal(null);
  };

  const pendingCount = tasks.filter((t) => t.status === "pending").length;
  const canDecide = can(currentUser, "approve", settings);

  const pageTitles = {
    dashboard: "Dashboard", board: "Kanban Board", tasks: "Task List",
    calendar: "Calendar", settings: "Settings",
  };

  if (!ready) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: "var(--c-bg)", color: "var(--c-text-dim)" }}>
        <GlobalStyle /><Loader2 className="animate-spin" size={22} />
      </div>
    );
  }

  if (!currentUser) {
    return <><GlobalStyle /><LoginScreen users={users} onLogin={handleLogin} notify={notify} /><Toast toast={toast} /></>;
  }

  return (
    <div className="min-h-screen flex" style={{ background: "var(--c-bg)", color: "var(--c-text)" }}>
      <GlobalStyle />
      <Sidebar page={page} setPage={setPage} pendingCount={pendingCount} connected={settings.useSheets && !!settings.sheetsUrl} mobileOpen={mobileNavOpen} onClose={() => setMobileNavOpen(false)} canSeeSettings={can(currentUser, "settings", settings)} />
      <div className="flex-1 min-w-0 flex flex-col">
        <Topbar title={pageTitles[page]} user={currentUser} roleName={roleLabel(settings, currentUser.role)} onLogout={handleLogout} onMenuClick={() => setMobileNavOpen(true)} onOpenAccount={() => setAccountModalOpen(true)} />
        <div className="flex-1 overflow-y-auto">
          {page === "dashboard" && <DashboardView tasks={tasks} settings={settings} />}
          {page === "board" && (
            <BoardView tasks={tasks} onMove={moveTask} onOpen={(t) => setTaskModal({ task: t })} onNew={() => setTaskModal({})}
              canDecide={canDecide} onApprove={approveTask} onReject={rejectTask} settings={settings} />
          )}
          {page === "tasks" && <TaskListView tasks={tasks} onOpen={(t) => setTaskModal({ task: t })} onNew={() => setTaskModal({})} currentUser={currentUser} settings={settings} />}
          {page === "calendar" && <CalendarView tasks={tasks} users={users} onOpen={(t) => setTaskModal({ task: t })} settings={settings} />}
          {page === "settings" && (
            <SettingsView settings={settings} setSettings={setSettings} users={users} setUsers={updateUsers} currentUser={currentUser} notify={notify} />
          )}
        </div>
      </div>

      {taskModal !== null && (
        <TaskModal task={taskModal.task} users={users} tasks={tasks} currentUser={currentUser} settings={settings} onClose={() => setTaskModal(null)} onSave={saveTask} onDelete={deleteTask} onAddComment={addComment} onToggleArchive={toggleArchive} notify={notify} />
      )}
      {accountModalOpen && (
        <AccountModal
          currentUser={currentUser}
          roleName={roleLabel(settings, currentUser.role)}
          notify={notify}
          onClose={() => setAccountModalOpen(false)}
          onSave={(updated) => {
            updateUsers(users.map((u) => (u.id === updated.id ? updated : u)));
            setCurrentUser(updated);
            setAccountModalOpen(false);
            notify("Account updated");
          }}
        />
      )}
      <Toast toast={toast} />
    </div>
  );
}

function GlobalStyle() {
  return (
    <style>{`
      @import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;700&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap');
      :root {
        --c-bg: #0E1420;
        --c-surface: #161D2B;
        --c-surface-2: #1E2738;
        --c-border: #2A3447;
        --c-text: #E8ECF3;
        --c-text-dim: #8994A8;
        --c-accent: #34D3A0;
        --c-amber: #F2A93B;
        --c-danger: #F16565;
        --c-info: #5B8DEF;
        --c-purple: #A78BFA;
        --c-rose: #F472B6;
        --c-orange: #FB923C;
        --f-display: 'Space Grotesk', sans-serif;
        --f-mono: 'JetBrains Mono', monospace;
      }
      * { font-family: 'Inter', sans-serif; box-sizing: border-box; }
      body { margin: 0; }
      ::-webkit-scrollbar { width: 8px; height: 8px; }
      ::-webkit-scrollbar-thumb { background: var(--c-border); border-radius: 4px; }
      select { -webkit-appearance: none; appearance: none; }
      input[type="date"]::-webkit-calendar-picker-indicator { filter: invert(0.7); }
    `}</style>
  );
}

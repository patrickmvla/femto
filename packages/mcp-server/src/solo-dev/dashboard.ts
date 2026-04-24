type Phase =
  | "reads_pending"
  | "probe_active"
  | "grader_pending"
  | "graded"
  | "failed";

interface SessionSummary {
  session_id: string;
  pack_id: string;
  pack_version: string;
  started_at: string;
  phase: Phase;
  failure_reason?: string;
  allowed_to_emit: boolean;
}

interface ParsedEvent {
  event?: string;
  time?: string;
  [key: string]: unknown;
}

interface SessionDetail {
  state: {
    session_id: string;
    pack_id: string;
    pack_version: string;
    phase: Phase;
    failure_reason?: string;
    coverage: Record<string, { turns_so_far: number; min_required: number }>;
  };
  events: ParsedEvent[];
  files: { probe_log_present: boolean; grader_md_present: boolean; reads: string[] };
}

interface MasteryTrend {
  pack_id: string;
  kc_id: string;
  points: Array<{
    session_id: string;
    started_at: string;
    mastery_probability: number;
    threshold: number;
  }>;
}

interface CostSummary {
  reaper_window_days: number;
  total_input_tokens: number;
  total_output_tokens: number;
  by_model: Record<string, { input_tokens: number; output_tokens: number }>;
  sessions_counted: number;
  note: string;
}

const $ = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing from DOM`);
  return el;
};

function setText(el: HTMLElement, text: string): void {
  el.textContent = text;
}

function clear(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  children: Array<Node | string> = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "className") node.className = v;
    else node.setAttribute(k, v);
  }
  for (const child of children) {
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

function svgEl(
  tag: string,
  attrs: Record<string, string | number> = {},
): SVGElement {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

function fmtIsoShort(iso: string): string {
  // 2026-04-23T10:00:00Z -> 2026-04-23 10:00 UTC
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
}

function shortId(id: string): string {
  return id.slice(0, 8);
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  return (await res.json()) as T;
}

function renderCurrentSession(
  data: { session: SessionSummary | null; detail: SessionDetail | null },
): void {
  const target = $("current-session-body");
  clear(target);
  if (!data.session) {
    setText(target, "No sessions yet. Run `femto_start_session` from your skill.");
    return;
  }
  const { session, detail } = data;
  const phasePill = el("span", {
    className: "phase-pill",
    "data-phase": session.phase,
  }, [session.phase]);

  const dl = el("dl", { className: "kv" });
  dl.appendChild(el("dt", {}, ["session id"]));
  dl.appendChild(el("dd", {}, [session.session_id]));
  dl.appendChild(el("dt", {}, ["pack"]));
  dl.appendChild(el("dd", {}, [`${session.pack_id}@${session.pack_version}`]));
  dl.appendChild(el("dt", {}, ["started"]));
  dl.appendChild(el("dd", {}, [fmtIsoShort(session.started_at)]));
  dl.appendChild(el("dt", {}, ["phase"]));
  const phaseDd = el("dd");
  phaseDd.appendChild(phasePill);
  if (session.failure_reason) {
    phaseDd.appendChild(el("span", { className: "danger" }, [` · ${session.failure_reason}`]));
  }
  dl.appendChild(phaseDd);
  dl.appendChild(el("dt", {}, ["allowed to emit"]));
  dl.appendChild(
    el("dd", { className: session.allowed_to_emit ? "ok" : "danger" }, [
      session.allowed_to_emit ? "yes" : "no",
    ]),
  );
  if (detail) {
    dl.appendChild(el("dt", {}, ["files"]));
    const files: string[] = [];
    files.push(detail.files.probe_log_present ? "probe-log.md" : "(no probe-log.md)");
    files.push(detail.files.grader_md_present ? "grader.md" : "(no grader.md)");
    if (detail.files.reads.length) files.push(`reads: ${detail.files.reads.join(", ")}`);
    dl.appendChild(el("dd", {}, [files.join(" · ")]));
  }
  target.appendChild(dl);
}

function renderPhaseTimeline(detail: SessionDetail | null): void {
  const target = $("phase-timeline-body");
  clear(target);
  if (!detail) {
    setText(target, "No session data.");
    return;
  }
  const transitions = detail.events.filter(
    (e) => e.event === "phase.transitioned",
  );
  if (transitions.length === 0) {
    setText(target, "No phase transitions yet.");
    return;
  }
  const wrapper = el("div", { className: "timeline" });
  for (let i = 0; i < transitions.length; i++) {
    const t = transitions[i];
    const step = el("div", { className: "timeline-step" });
    step.appendChild(
      el("span", { className: "step-name" }, [
        `${t.from_phase ?? "?"} → ${t.to_phase ?? "?"}`,
      ]),
    );
    if (t.time) {
      step.appendChild(
        el("span", { className: "step-time" }, [fmtIsoShort(String(t.time))]),
      );
    }
    wrapper.appendChild(step);
    if (i < transitions.length - 1) {
      wrapper.appendChild(el("span", { className: "timeline-arrow" }, ["→"]));
    }
  }
  target.appendChild(wrapper);
}

function renderKcMastery(detail: SessionDetail | null): void {
  const target = $("kc-mastery-body");
  clear(target);
  if (!detail) {
    setText(target, "No session data.");
    return;
  }
  const grader = detail.events.findLast?.((e) => e.event === "grader.succeeded") ??
    detail.events.filter((e) => e.event === "grader.succeeded").pop();
  const perKc = (grader?.per_kc_mastery ?? null) as
    | Record<string, { mastery_probability?: number; contributing_turns?: number[] }>
    | null;
  const coverage = detail.state.coverage ?? {};
  const kcs = new Set<string>();
  for (const k of Object.keys(coverage)) kcs.add(k);
  if (perKc) for (const k of Object.keys(perKc)) kcs.add(k);
  if (kcs.size === 0) {
    setText(target, "No KCs tracked yet.");
    return;
  }
  for (const kc of [...kcs].sort()) {
    const row = el("div", { className: "kc-row" });
    row.appendChild(el("div", { className: "kc-id" }, [kc]));

    const mastery = perKc?.[kc]?.mastery_probability ?? null;
    const threshold = mastery !== null ? 0.6 : 0.6; // server-side threshold, displayed inline only
    const bar = el("div", { className: "bar" });
    if (mastery !== null) {
      const fillPct = Math.max(0, Math.min(100, mastery * 100));
      const fill = el("div", { className: "fill" });
      fill.setAttribute("style", `width: ${fillPct}%`);
      bar.appendChild(fill);
      const thr = el("div", { className: "threshold" });
      thr.setAttribute("style", `left: ${threshold * 100}%`);
      bar.appendChild(thr);
      if (mastery < threshold) bar.classList.add("below");
    }
    row.appendChild(bar);
    const text = mastery !== null
      ? `${(mastery * 100).toFixed(0)}%`
      : `${coverage[kc]?.turns_so_far ?? 0}/${coverage[kc]?.min_required ?? "?"} turns`;
    row.appendChild(el("div", {}, [text]));
    target.appendChild(row);
  }
}

function renderRecentSessions(sessions: SessionSummary[]): void {
  const target = $("recent-sessions-body");
  clear(target);
  if (sessions.length === 0) {
    setText(target, "No sessions in retention window.");
    return;
  }
  const table = el("table", { className: "sessions" });
  const thead = el("thead");
  const headRow = el("tr");
  for (const h of ["started", "session", "pack", "phase", "emit"]) {
    headRow.appendChild(el("th", {}, [h]));
  }
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = el("tbody");
  for (const s of sessions.slice(0, 10)) {
    const row = el("tr");
    row.appendChild(el("td", {}, [fmtIsoShort(s.started_at)]));
    row.appendChild(el("td", {}, [shortId(s.session_id)]));
    row.appendChild(el("td", {}, [`${s.pack_id}@${s.pack_version}`]));
    const phaseTd = el("td");
    phaseTd.appendChild(
      el("span", { className: "phase-pill", "data-phase": s.phase }, [s.phase]),
    );
    row.appendChild(phaseTd);
    row.appendChild(
      el("td", { className: s.allowed_to_emit ? "allowed-true" : "allowed-false" }, [
        s.allowed_to_emit ? "yes" : "no",
      ]),
    );
    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  target.appendChild(table);
}

function buildSparkline(points: number[], threshold: number): SVGElement {
  const w = 220;
  const h = 40;
  const pad = 4;
  const svg = svgEl("svg", { width: w, height: h, viewBox: `0 0 ${w} ${h}` });
  const innerW = w - pad * 2;
  const innerH = h - pad * 2;
  // Background threshold line
  const thrY = pad + (1 - threshold) * innerH;
  const thrLine = svgEl("line", {
    x1: pad,
    x2: w - pad,
    y1: thrY,
    y2: thrY,
    stroke: "#4a4a4a",
    "stroke-width": 1,
    "stroke-dasharray": "3 2",
  });
  svg.appendChild(thrLine);
  if (points.length === 0) return svg;
  const stepX = points.length === 1 ? 0 : innerW / (points.length - 1);
  const coords = points.map((p, i) => {
    const x = pad + i * stepX;
    const y = pad + (1 - Math.max(0, Math.min(1, p))) * innerH;
    return [x, y] as [number, number];
  });
  const polyline = svgEl("polyline", {
    points: coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" "),
    fill: "none",
    stroke: "#f59e0b",
    "stroke-width": 1.5,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  svg.appendChild(polyline);
  for (const [x, y] of coords) {
    const dot = svgEl("circle", { cx: x, cy: y, r: 2, fill: "#f59e0b" });
    svg.appendChild(dot);
  }
  return svg;
}

async function renderMasteryTrends(currentSession: SessionSummary | null): Promise<void> {
  const target = $("mastery-trends-body");
  clear(target);
  if (!currentSession) {
    setText(target, "No session data; trends require at least one graded session.");
    return;
  }
  // For v1: render trend for any KC referenced in a grader.succeeded event of the current session.
  const detail = await fetchJson<SessionDetail>(
    `/api/sessions/${encodeURIComponent(currentSession.session_id)}`,
  );
  const grader = detail.events
    .filter((e) => e.event === "grader.succeeded")
    .pop();
  const perKc = (grader?.per_kc_mastery ?? null) as
    | Record<string, { mastery_probability?: number }>
    | null;
  if (!perKc) {
    setText(target, "Grading hasn't completed for the current session.");
    return;
  }
  for (const kc of Object.keys(perKc)) {
    const trend = await fetchJson<MasteryTrend>(
      `/api/mastery-trend/${encodeURIComponent(currentSession.pack_id)}/${encodeURIComponent(kc)}`,
    );
    const row = el("div", { className: "trend-row" });
    row.appendChild(
      el("div", { className: "kc-id" }, [`${currentSession.pack_id} · ${kc}`]),
    );
    const points = trend.points.map((p) => p.mastery_probability);
    const threshold = trend.points[0]?.threshold ?? 0.6;
    row.appendChild(buildSparkline(points, threshold) as unknown as Node);
    target.appendChild(row);
  }
  if (Object.keys(perKc).length === 0) {
    setText(target, "Grader.succeeded event found but no per-KC entries.");
  }
}

function renderCostSummary(cost: CostSummary): void {
  const target = $("cost-summary-body");
  clear(target);
  const grid = el("div", { className: "cost-grid" });
  for (const h of ["model", "input tokens", "output tokens"]) {
    grid.appendChild(el("div", { className: "header" }, [h]));
  }
  const models = Object.keys(cost.by_model).sort();
  if (models.length === 0) {
    target.appendChild(grid);
    target.appendChild(
      el("p", { className: "muted" }, [
        `0 sessions with cost estimates in the last ${cost.reaper_window_days} days.`,
      ]),
    );
    return;
  }
  for (const m of models) {
    const v = cost.by_model[m];
    grid.appendChild(el("div", {}, [m]));
    grid.appendChild(el("div", {}, [v.input_tokens.toLocaleString()]));
    grid.appendChild(el("div", {}, [v.output_tokens.toLocaleString()]));
  }
  grid.appendChild(el("div", { className: "header" }, ["TOTAL"]));
  grid.appendChild(el("div", {}, [cost.total_input_tokens.toLocaleString()]));
  grid.appendChild(el("div", {}, [cost.total_output_tokens.toLocaleString()]));
  target.appendChild(grid);
  target.appendChild(
    el("p", { className: "muted" }, [
      `${cost.sessions_counted} sessions counted in the last ${cost.reaper_window_days} days.`,
    ]),
  );
}

async function loadAll(): Promise<void> {
  try {
    const [current, sessionsResp, cost] = await Promise.all([
      fetchJson<{ session: SessionSummary | null; detail: SessionDetail | null }>(
        "/api/session/current",
      ),
      fetchJson<{ sessions: SessionSummary[]; retention_days: number }>(
        "/api/sessions",
      ),
      fetchJson<CostSummary>("/api/cost-summary"),
    ]);
    renderCurrentSession(current);
    renderPhaseTimeline(current.detail);
    renderKcMastery(current.detail);
    renderRecentSessions(sessionsResp.sessions);
    renderCostSummary(cost);
    await renderMasteryTrends(current.session);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    for (const id of [
      "current-session-body",
      "phase-timeline-body",
      "kc-mastery-body",
      "recent-sessions-body",
      "mastery-trends-body",
      "cost-summary-body",
    ]) {
      const el = document.getElementById(id);
      if (el) el.textContent = `error: ${msg}`;
    }
  }
}

document.getElementById("refresh")?.addEventListener("click", () => {
  void loadAll();
});

void loadAll();

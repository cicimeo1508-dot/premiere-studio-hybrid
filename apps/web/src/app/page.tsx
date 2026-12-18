"use client";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { apiFetch, getApiUrl, openRealtimeSocket, previewFullUrl, setApiUrl, setStoredToken } from "@/lib/api";
import { SceneBeat, SceneOption, ScenePreviewStage } from "@/components/ScenePreviewStage";

type TabId = "scene" | "devices" | "projects" | "ai" | "tasks";

export default function HybridStudioApp() {
  const [user, setUser] = useState<any>(null);
  const [connectErr, setConnectErr] = useState("");
  const [apiUrlInput, setApiUrlInput] = useState("");
  const [loading, setLoading] = useState(true);

  const [tab, setTab] = useState<TabId>("scene");
  const [devices, setDevices] = useState<any[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [projects, setProjects] = useState<any[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [styles, setStyles] = useState<any[]>([]);
  const [tasks, setTasks] = useState<any[]>([]);
  const [presets, setPresets] = useState<any[]>([]);
  const [aiConfig, setAiConfig] = useState<any>(null);

  // Scene Design 2-Phase state
  const [sceneData, setSceneData] = useState<any>(null);
  const [previewBeatId, setPreviewBeatId] = useState<string | null>(null);
  const [previewOptId, setPreviewOptId] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [buildError, setBuildError] = useState("");
  const [notice, setNotice] = useState("");
  const [presetPickerBeat, setPresetPickerBeat] = useState<string | null>(null);

  // Pairing & Creation forms
  const [pairingInfo, setPairingInfo] = useState<{ code: string; expiresAt: string } | null>(null);
  const [newProjName, setNewProjName] = useState("");
  const [chatInput, setChatInput] = useState("");
  const [chatMessages, setChatMessages] = useState<{ role: string; text: string }[]>([]);
  const [byokKey, setByokKey] = useState("");
  const [renameMap, setRenameMap] = useState<Record<string, string>>({});

  const refreshAll = useCallback(async () => {
    const [dRes, pRes, sRes, tRes, prRes, aiRes] = await Promise.all([
      apiFetch<{ devices: any[] }>("/api/devices"),
      apiFetch<{ projects: any[] }>("/api/projects"),
      apiFetch<{ styles: any[] }>("/api/styles"),
      apiFetch<{ tasks: any[] }>("/api/tasks"),
      apiFetch<{ presets: any[] }>("/api/presets/scene-options"),
      apiFetch<{ config: any }>("/api/ai-config"),
    ]);
    setDevices(dRes.devices);
    setProjects(pRes.projects);
    setStyles(sRes.styles);
    setTasks(tRes.tasks);
    setPresets(prRes.presets);
    setAiConfig(aiRes.config);
    setSelectedDeviceId((cur) => cur || (dRes.devices.find((d) => d.status === "online") || dRes.devices[0])?.id || "");
    setSelectedProjectId((cur) => cur || pRes.projects[0]?.id || "");
  }, []);

  const loadSceneDesign = useCallback(async (projId: string) => {
    if (!projId) return;
    const sd = await apiFetch<any>(`/api/projects/${projId}/scene-design`);
    setSceneData(sd);
    if (sd.beats?.length) {
      setPreviewBeatId((cur) => (sd.beats.some((b: SceneBeat) => b.id === cur) ? cur : sd.beats[0].id));
    }
  }, []);

  // Zero-Login Auto-Bootstrap: opens straight into workspace without any login screen!
  const bootstrapWorkspace = useCallback(async () => {
    setLoading(true);
    setConnectErr("");
    try {
      const sess = await apiFetch<{ user: any; token: string }>("/api/workspace/session");
      setStoredToken(sess.token);
      setUser(sess.user);
      await refreshAll();
    } catch (err: any) {
      setUser(null);
      setConnectErr(err?.message || "Chưa kết nối được Premiere Studio Desktop Agent.");
    } finally {
      setLoading(false);
    }
  }, [refreshAll]);

  useEffect(() => {
    setApiUrlInput(getApiUrl());
    bootstrapWorkspace();
  }, [bootstrapWorkspace]);

  // Load Scene Design whenever selected project changes
  useEffect(() => {
    if (user && selectedProjectId) loadSceneDesign(selectedProjectId).catch(() => {});
  }, [user, selectedProjectId, loadSceneDesign]);

  // Realtime WebSocket subscription
  useEffect(() => {
    if (!user) return;
    const ws = openRealtimeSocket((evt) => {
      if (evt.event === "device:updated" && evt.data?.device) {
        const dev = evt.data.device;
        setDevices((prev) => {
          if (dev.revokedAt) return prev.filter((x) => x.id !== dev.id);
          const idx = prev.findIndex((x) => x.id === dev.id);
          if (idx >= 0) { const next = [...prev]; next[idx] = dev; return next; }
          return [dev, ...prev];
        });
      } else if (evt.event === "task:updated" && evt.data?.task) {
        const tk = evt.data.task;
        setTasks((prev) => {
          const idx = prev.findIndex((x) => x.id === tk.id);
          if (idx >= 0) { const next = [...prev]; next[idx] = tk; return next; }
          return [tk, ...prev];
        });
      } else if (evt.event === "scene:updated" && evt.data?.sceneData) {
        if (evt.data.projectId === selectedProjectId) setSceneData(evt.data.sceneData);
      } else if (evt.event === "style:updated" && Array.isArray(evt.data?.styles)) {
        setStyles(evt.data.styles);
      }
    });
    return () => { try { ws?.close(); } catch {} };
  }, [user, selectedProjectId]);

  const handleReconnectServer = async (e: React.FormEvent) => {
    e.preventDefault();
    setApiUrl(apiUrlInput);
    await bootstrapWorkspace();
  };

  const selectedDevice = useMemo(() => devices.find((d) => d.id === selectedDeviceId) || null, [devices, selectedDeviceId]);
  const selectedProject = useMemo(() => projects.find((p) => p.id === selectedProjectId) || null, [projects, selectedProjectId]);
  const beats: SceneBeat[] = sceneData?.beats || [];
  const validation = sceneData?.validation || { ok: false, total: 0, selectedCount: 0, missing: [] };

  const activePreviewBeat = useMemo(() => beats.find((b) => b.id === previewBeatId) || beats[0] || null, [beats, previewBeatId]);
  const activePreviewOpt: SceneOption | null = useMemo(() => {
    if (!activePreviewBeat) return null;
    return (
      activePreviewBeat.options.find((o) => o.id === previewOptId) ||
      activePreviewBeat.options.find((o) => o.id === activePreviewBeat.selectedOptionId) ||
      activePreviewBeat.options[0] ||
      null
    );
  }, [activePreviewBeat, previewOptId]);

  const triggerAnalyzeSequence = async () => {
    if (!selectedProjectId || !selectedDeviceId) {
      setNotice("⚠ Hãy kết nối và chọn 1 Desktop Agent đang hoạt động trước khi đọc Sequence.");
      return;
    }
    setNotice("Đang gửi lệnh Đọc & Phân tích Sequence tới Desktop Agent…");
    try {
      await apiFetch(`/api/projects/${selectedProjectId}/scene-design/analyze-sequence`, {
        method: "POST",
        body: JSON.stringify({ deviceId: selectedDeviceId, useWhisper: true }),
      });
      setNotice("✓ Đã gửi tác vụ phân tích Sequence (chỉ-đọc). Ảnh thật & Beat sẽ cập nhật tự động!");
    } catch (e: any) {
      setNotice(`Lỗi: ${e.message}`);
    }
  };

  const triggerCaptureFrames = async (beatId?: string) => {
    if (!selectedProjectId || !selectedDeviceId) return setNotice("⚠ Hãy chọn Desktop Agent trước.");
    try {
      await apiFetch(`/api/projects/${selectedProjectId}/scene-design/capture-frames`, {
        method: "POST",
        body: JSON.stringify({ deviceId: selectedDeviceId, beatId: beatId || null, singlePlayhead: !!beatId }),
      });
      setNotice(beatId ? "Đang chụp khung hình tại Playhead từ Premiere…" : "Đang chụp ảnh thật Sequence cho toàn bộ các Beat…");
    } catch (e: any) {
      setNotice(`Lỗi: ${e.message}`);
    }
  };

  const patchBeat = async (beatId: string, body: any) => {
    setBuildError("");
    const sd = await apiFetch<any>(`/api/scene-beats/${beatId}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
    setSceneData(sd);
  };

  // PHASE 2 GATE: SAVE & START BUILD TIMELINE
  const executeConfirmedBuild = async () => {
    setBuildError("");
    if (!selectedDeviceId) return setBuildError("Chưa chọn máy tính (Desktop Agent) để dựng Timeline.");
    try {
      await apiFetch(`/api/projects/${selectedProjectId}/scene-design/confirm-build`, {
        method: "POST",
        body: JSON.stringify({ deviceId: selectedDeviceId }),
      });
      setConfirmOpen(false);
      setNotice("✓ Đã khoá Manifest & gửi lệnh dựng Timeline thực tế xuống Desktop Agent! Xem tiến trình tại tab Tác vụ.");
      await loadSceneDesign(selectedProjectId);
    } catch (e: any) {
      setConfirmOpen(false);
      setBuildError(e.message);
    }
  };

  if (loading) return <div className="auth-wrap"><div className="muted">Đang mở Premiere Studio…</div></div>;

  if (!user) {
    return (
      <div className="auth-wrap">
        <form className="card auth-card" onSubmit={handleReconnectServer}>
          <div className="brand" style={{ marginBottom: 12 }}>
            <span className="brand-dot" />
            <span>Premiere Studio · Không cần đăng nhập</span>
          </div>
          <p className="muted" style={{ marginTop: 0, lineHeight: 1.55 }}>
            Ứng dụng hoạt động trực tiếp không cần tài khoản. Hãy mở <b>Premiere Studio Desktop Agent</b> trên máy tính Windows của bạn (tự khởi chạy cục bộ tại <code>http://127.0.0.1:8787</code>), rồi nhấn <b>Kết nối ngay</b>.
          </p>
          <label className="muted" style={{ display: "block", marginBottom: 6 }}>Địa chỉ Desktop Agent / Server URL</label>
          <input
            className="input"
            style={{ marginBottom: 10 }}
            value={apiUrlInput}
            onChange={(e) => setApiUrlInput(e.target.value)}
            placeholder="http://127.0.0.1:8787"
          />
          {connectErr && <div style={{ color: "#fca5a5", fontSize: 12.5, marginBottom: 10 }}>Không thể kết nối: {connectErr}</div>}
          <button className="btn primary" style={{ width: "100%" }} type="submit">
            🔄 Kết nối lại Premiere Studio
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="shell">
      {/* TOP BAR WITH GLOBAL MULTI-DEVICE SELECTOR */}
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" />
          <span>Premiere Studio Hybrid</span>
        </div>

        <nav className="nav-tabs">
          <button className={`tab-btn ${tab === "scene" ? "active" : ""}`} onClick={() => setTab("scene")}>Scene Design (2-Phase)</button>
          <button className={`tab-btn ${tab === "devices" ? "active" : ""}`} onClick={() => setTab("devices")}>
            Đa thiết bị ({devices.filter((d) => d.status === "online" || d.status === "busy").length}/{devices.length})
          </button>
          <button className={`tab-btn ${tab === "projects" ? "active" : ""}`} onClick={() => setTab("projects")}>Dự án &amp; Style</button>
          <button className={`tab-btn ${tab === "ai" ? "active" : ""}`} onClick={() => setTab("ai")}>AI Workflow</button>
          <button className={`tab-btn ${tab === "tasks" ? "active" : ""}`} onClick={() => setTab("tasks")}>
            Tác vụ ({tasks.filter((t) => t.status === "running" || t.status === "queued").length})
          </button>
        </nav>

        <div className="row">
          <select
            className="select"
            style={{ width: 230, padding: "6px 10px" }}
            value={selectedDeviceId}
            onChange={(e) => setSelectedDeviceId(e.target.value)}
            title="Chọn máy tính (Desktop Agent) thực thi tác vụ Premiere Pro"
          >
            <option value="">-- Chọn máy tính thực thi --</option>
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.status === "online" ? "🟢" : d.status === "busy" ? "🔵" : d.status === "premiere_not_found" ? "🔴" : "⚪"} {d.name} ({d.status})
              </option>
            ))}
          </select>
          <span className="badge online">✓ Không cần đăng nhập</span>
          <button className="btn" onClick={() => refreshAll()} title="Làm mới dữ liệu">🔄 Làm mới</button>
        </div>
      </header>

      <main className="main">
        {notice && (
          <div className="card between" style={{ padding: "10px 14px", borderColor: "rgba(56,189,248,0.45)" }}>
            <span style={{ fontSize: 13 }}>{notice}</span>
            <button className="btn" onClick={() => setNotice("")}>✕</button>
          </div>
        )}

        {/* ==================== TAB 1: 2-PHASE SCENE DESIGN STUDIO ==================== */}
        {tab === "scene" && (
          <>
            <div className="card between">
              <div>
                <div className="row">
                  <strong style={{ fontSize: 15 }}>Dự án:</strong>
                  <select className="select" style={{ width: 240, padding: "6px 10px" }} value={selectedProjectId} onChange={(e) => setSelectedProjectId(e.target.value)}>
                    {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <span className={`badge ${sceneData?.session?.phase === "completed" ? "completed" : sceneData?.session?.phase === "building" ? "running" : "online"}`}>
                    {sceneData?.session?.phase === "building" ? "⚡ Giai đoạn 2: Đang dựng Premiere" : sceneData?.session?.phase === "completed" ? "✓ Giai đoạn 2: Hoàn tất" : "👁 Giai đoạn 1: Preview & Lựa chọn"}
                  </span>
                </div>
                <div className="muted" style={{ marginTop: 6 }}>
                  {sceneData?.session?.sequenceName
                    ? `Sequence: ${sceneData.session.sequenceName} (${sceneData.session.sequenceMeta?.width || 1080}×${sceneData.session.sequenceMeta?.height || 1920} · ${sceneData.session.sequenceMeta?.fps || 30}fps)`
                    : "Chưa đọc Sequence. Hãy mở Premiere trên máy đã chọn rồi bấm Đọc & Phân tích Sequence."}
                </div>
              </div>
              <div className="row">
                {beats.length > 0 && (
                  <button className="btn" onClick={() => triggerCaptureFrames()}>📸 Lấy ảnh Sequence</button>
                )}
                <button className="btn primary" onClick={triggerAnalyzeSequence}>🔍 Đọc &amp; Phân tích Sequence</button>
              </div>
            </div>

            {activePreviewBeat && activePreviewOpt ? (
              <ScenePreviewStage
                beat={activePreviewBeat}
                option={activePreviewOpt}
                onSwitchOption={(oid) => setPreviewOptId(oid)}
                onSelectOption={(bid, oid) => patchBeat(bid, { selectedOptionId: oid })}
                onClearOption={(bid) => patchBeat(bid, { selectedOptionId: null })}
                onSnapPlayhead={(bid) => triggerCaptureFrames(bid)}
              />
            ) : (
              <div className="card" style={{ textAlign: "center", padding: 34, borderStyle: "dashed" }}>
                <h3 style={{ margin: "0 0 8px" }}>Chưa có Scene Design — Hãy đọc &amp; phân tích Sequence trước</h3>
                <p className="muted" style={{ maxWidth: 520, margin: "0 auto 14px" }}>
                  Hệ thống không tự tạo Scene Design ảo. Chọn máy tính đang mở Adobe Premiere Pro ở góc trên phải rồi nhấn nút bên dưới để đọc Sequence, chụp ảnh thật và tạo phương án thiết kế cho từng Beat.
                </p>
                <button className="btn primary" onClick={triggerAnalyzeSequence}>🔍 Đọc &amp; Phân tích Sequence đang mở</button>
              </div>
            )}

            {beats.map((beat) => {
              const isSel = !!(beat.selectedOptionId && beat.options.some((o) => o.id === beat.selectedOptionId));
              const frameUrl = previewFullUrl(beat.previewFrameUrl);
              return (
                <section key={beat.id} className={`card ${!isSel ? "dashed-warn" : ""}`}>
                  <div className="between" style={{ marginBottom: 10 }}>
                    <div className="row">
                      <strong style={{ fontSize: 15 }}>{beat.title}</strong>
                      <span className="muted">{beat.timeRange}</span>
                      {isSel ? (
                        <span className="badge online">✓ Đã chọn Option {beat.selectedOptionId}</span>
                      ) : (
                        <span className="badge warn">⚠ Chưa chọn Scene Design</span>
                      )}
                    </div>
                    <div className="row">
                      <button className="btn" onClick={() => { setPreviewBeatId(beat.id); setPreviewOptId(beat.selectedOptionId || beat.options[0]?.id || null); }}>
                        👁 Xem Preview
                      </button>
                      <button className="btn" onClick={() => setPresetPickerBeat(presetPickerBeat === beat.id ? null : beat.id)}>
                        + Thêm mẫu Ref
                      </button>
                      {isSel && <button className="btn" onClick={() => patchBeat(beat.id, { selectedOptionId: null })}>Bỏ chọn</button>}
                    </div>
                  </div>

                  {beat.transcript && (
                    <div style={{ borderLeft: "3px solid #4ade80", paddingLeft: 10, fontSize: 12.5, color: "#cbd5e1", marginBottom: 10 }}>
                      🎙 {beat.transcript}
                    </div>
                  )}

                  {presetPickerBeat === beat.id && (
                    <div className="card" style={{ marginBottom: 12, borderColor: "rgba(74,222,128,0.45)" }}>
                      <div className="between" style={{ marginBottom: 8 }}>
                        <strong style={{ fontSize: 12.5 }}>Thư viện Ref Minimal Style (MAU#1–#6)</strong>
                        <button className="btn" onClick={() => setPresetPickerBeat(null)}>Đóng</button>
                      </div>
                      <div className="grid-3">
                        {presets.map((pr, idx) => (
                          <button
                            key={idx}
                            className="btn"
                            style={{ textAlign: "left" }}
                            onClick={async () => { await patchBeat(beat.id, { addOption: pr }); setPresetPickerBeat(null); }}
                          >
                            <div>{pr.title}</div>
                            <div className="muted" style={{ fontSize: 10.5 }}>{pr.refCode}</div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid-3">
                    {beat.options.map((opt) => {
                      const chosen = beat.selectedOptionId === opt.id;
                      const viewing = activePreviewBeat?.id === beat.id && activePreviewOpt?.id === opt.id;
                      return (
                        <div key={opt.id} className={`opt-card ${chosen ? "selected" : ""} ${viewing ? "previewing" : ""}`}>
                          <div className="row" style={{ alignItems: "flex-start" }}>
                            <div style={{ width: 52, height: 92, borderRadius: 8, overflow: "hidden", background: "#0b1412", border: "1px solid rgba(74,222,128,0.4)", flex: "none", position: "relative" }}>
                              {frameUrl && <img src={frameUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", opacity: 0.65 }} />}
                              <div style={{ position: "absolute", bottom: 3, left: 3, right: 3, fontSize: 8, textAlign: "center", background: "rgba(0,0,0,0.65)", borderRadius: 4, padding: "1px 2px" }}>{opt.id}</div>
                            </div>
                            <div style={{ flex: 1 }}>
                              <div style={{ fontWeight: 700, fontSize: 13 }}>{opt.id} · {opt.title}</div>
                              <div className="muted" style={{ fontSize: 11, color: "#7dd3fc" }}>{opt.refCode || opt.category}</div>
                              <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>{opt.description}</div>
                            </div>
                          </div>
                          <div className="row" style={{ justifyContent: "flex-end" }}>
                            <button className="btn" onClick={() => { setPreviewBeatId(beat.id); setPreviewOptId(opt.id); }}>
                              {viewing ? "👁 Đang xem" : "👁 Preview"}
                            </button>
                            <button className={`btn ${chosen ? "primary" : ""}`} onClick={() => patchBeat(beat.id, { selectedOptionId: opt.id })}>
                              {chosen ? "Selected ✓" : "Chọn Option"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}

            {/* STICKY PHASE 2 CONFIRMATION FOOTER */}
            <div className="sticky-build-bar">
              {buildError && <div style={{ color: "#fde68a", fontSize: 12.5, marginBottom: 8 }}>⚠ {buildError}</div>}
              {confirmOpen && (
                <div className="card between" style={{ marginBottom: 10, borderColor: "rgba(10,132,255,0.6)", background: "rgba(10,132,255,0.14)" }}>
                  <span style={{ fontSize: 13 }}>
                    <b>Xác nhận Giai đoạn 2:</b> Lưu khoá <b>{validation.selectedCount}/{validation.total} Beat</b> và gửi lệnh dựng thực tế lên máy <b>{selectedDevice?.name || "?"}</b>?
                  </span>
                  <div className="row">
                    <button className="btn" onClick={() => setConfirmOpen(false)}>Huỷ</button>
                    <button className="btn primary" onClick={executeConfirmedBuild}>✓ Xác nhận &amp; Bắt đầu dựng</button>
                  </div>
                </div>
              )}
              <div className="between">
                <div style={{ flex: 1, minWidth: 220 }}>
                  <div style={{ fontWeight: 700, fontSize: 13, color: validation.ok ? "#86efac" : "#fde68a" }}>
                    {validation.total === 0
                      ? "Chưa có Beat · Hãy bấm Đọc & Phân tích Sequence"
                      : validation.ok
                        ? `✓ Đã chọn đủ ${validation.selectedCount}/${validation.total} Beat · Sẵn sàng dựng trên ${selectedDevice?.name || "chưa chọn máy"}`
                        : `⚠ Đã chọn ${validation.selectedCount}/${validation.total} Beat · Còn ${validation.missing.length} Beat chưa chọn`}
                  </div>
                  <div className="progress-track" style={{ maxWidth: 280, marginTop: 6 }}>
                    <div className="progress-fill" style={{ width: `${validation.total ? Math.round((validation.selectedCount / validation.total) * 100) : 0}%` }} />
                  </div>
                </div>
                <button
                  className="btn cta-build"
                  disabled={!validation.total}
                  onClick={() => {
                    if (!validation.ok) {
                      setBuildError(`Còn ${validation.missing.length} Beat chưa chọn: ${validation.missing.map((m: any) => m.title).join(", ")}.`);
                      return;
                    }
                    if (!selectedDeviceId) {
                      setBuildError("Hãy chọn máy tính (Desktop Agent) ở góc trên phải trước khi dựng.");
                      return;
                    }
                    setBuildError("");
                    setConfirmOpen(true);
                  }}
                >
                  SAVE &amp; START BUILD TIMELINE
                </button>
              </div>
            </div>
          </>
        )}

        {/* ==================== TAB 2: MULTI-DEVICE MANAGEMENT ==================== */}
        {tab === "devices" && (
          <>
            <div className="card between">
              <div>
                <strong style={{ fontSize: 16 }}>Quản lý Đa máy tính (Desktop Agents)</strong>
                <div className="muted">Cùng một tài khoản có thể ghép nối nhiều PC/Laptop Windows (Máy nhà, Máy công ty, Laptop) và chọn máy thực thi ngay trên Web.</div>
              </div>
              <button
                className="btn primary"
                onClick={async () => setPairingInfo(await apiFetch("/api/devices/pairing-code", { method: "POST" }))}
              >
                + Tạo mã ghép nối máy mới (Pairing Code)
              </button>
            </div>

            {pairingInfo && (
              <div className="card" style={{ borderColor: "rgba(74,222,128,0.55)" }}>
                <div className="between">
                  <div>
                    <div className="muted">Nhập mã ghép nối 6 ký tự này vào ứng dụng <b>Premiere Studio Desktop Agent</b> trên máy Windows mới:</div>
                    <div style={{ fontSize: 28, fontWeight: 900, letterSpacing: 6, color: "#4ade80", marginTop: 6 }}>{pairingInfo.code}</div>
                    <div className="muted">Hết hạn lúc: {new Date(pairingInfo.expiresAt).toLocaleTimeString()}</div>
                  </div>
                  <button className="btn" onClick={() => setPairingInfo(null)}>Đóng</button>
                </div>
              </div>
            )}

            <div className="grid-2">
              {devices.map((d) => (
                <div key={d.id} className="card">
                  <div className="between">
                    <strong style={{ fontSize: 15 }}>{d.name}</strong>
                    <span className={`badge ${d.status}`}>{String(d.status).replace(/_/g, " ")}</span>
                  </div>
                  <div className="muted" style={{ marginTop: 8, lineHeight: 1.65 }}>
                    <div><b>Device ID:</b> <code>{d.id.slice(0, 12)}…</code> · <b>Hostname:</b> {d.hostname || "—"}</div>
                    <div><b>Agent Version:</b> v{d.agentVersion} · <b>OS:</b> {d.osVersion || "Windows"}</div>
                    <div><b>Premiere Pro:</b> {d.premiereStatus?.connected ? `✓ ${d.premiereStatus.activeVersion} (${d.premiereStatus.adapter?.toUpperCase()})` : ((d.premiereStatus?.installedVersions || []).join(", ") || d.premiereStatus?.error || "Chưa phát hiện")}</div>
                    <div><b>Project / Sequence:</b> {d.premiereStatus?.activeProject || "—"} / {d.premiereStatus?.activeSequence || "—"}</div>
                    <div><b>Kết nối gần nhất:</b> {d.lastSeenAt ? new Date(d.lastSeenAt).toLocaleString() : "—"}</div>
                  </div>
                  <div className="row" style={{ marginTop: 12 }}>
                    <input
                      className="input"
                      style={{ flex: 1, minWidth: 140 }}
                      placeholder="Đổi tên thiết bị…"
                      value={renameMap[d.id] ?? ""}
                      onChange={(e) => setRenameMap((m) => ({ ...m, [d.id]: e.target.value }))}
                    />
                    <button
                      className="btn"
                      onClick={async () => {
                        if (!renameMap[d.id]?.trim()) return;
                        await apiFetch(`/api/devices/${d.id}`, { method: "PATCH", body: JSON.stringify({ name: renameMap[d.id] }) });
                        setRenameMap((m) => ({ ...m, [d.id]: "" }));
                        await refreshAll();
                      }}
                    >
                      Đổi tên
                    </button>
                    <button className="btn primary" onClick={() => { setSelectedDeviceId(d.id); setNotice(`Đã chọn "${d.name}" làm máy thực thi mặc định.`); }}>
                      {selectedDeviceId === d.id ? "Đang chọn ✓" : "Chọn máy này"}
                    </button>
                    <button
                      className="btn danger"
                      onClick={async () => {
                        await apiFetch(`/api/devices/${d.id}/revoke`, { method: "POST" });
                        await refreshAll();
                      }}
                    >
                      Thu hồi quyền
                    </button>
                  </div>
                </div>
              ))}
              {!devices.length && (
                <div className="card muted">Chưa có thiết bị nào được ghép nối. Bấm &ldquo;+ Tạo mã ghép nối máy mới&rdquo; ở trên để kết nối Desktop Agent.</div>
              )}
            </div>
          </>
        )}

        {/* ==================== TAB 3: PROJECTS & CLOUD CLIENT STYLES ==================== */}
        {tab === "projects" && (
          <div className="grid-2">
            <div className="card">
              <strong style={{ fontSize: 15 }}>Dự án Cloud (Metadata Sync — Footage giữ cục bộ)</strong>
              <div className="row" style={{ marginTop: 10 }}>
                <input className="input" style={{ flex: 1 }} placeholder="Tên dự án mới…" value={newProjName} onChange={(e) => setNewProjName(e.target.value)} />
                <button
                  className="btn primary"
                  onClick={async () => {
                    if (!newProjName.trim()) return;
                    const res = await apiFetch<{ project: any }>("/api/projects", { method: "POST", body: JSON.stringify({ name: newProjName }) });
                    setNewProjName("");
                    setSelectedProjectId(res.project.id);
                    await refreshAll();
                  }}
                >
                  + Tạo dự án
                </button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
                {projects.map((p) => (
                  <div key={p.id} className="opt-card" style={{ borderColor: p.id === selectedProjectId ? "#4ade80" : undefined }}>
                    <div className="between">
                      <strong>{p.name}</strong>
                      <span className="badge">{p.targetAspect} · {p.targetFps}fps</span>
                    </div>
                    <div className="muted">{p.sequenceMeta?.sequenceName ? `Sequence: ${p.sequenceMeta.sequenceName}` : p.description}</div>
                    <div className="row">
                      <button className="btn primary" onClick={() => { setSelectedProjectId(p.id); setTab("scene"); }}>Mở Scene Design</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="card">
              <strong style={{ fontSize: 15 }}>Kho Client Styles (Đồng bộ mọi máy tính)</strong>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
                {styles.map((s) => (
                  <div key={s.id} className={`opt-card ${s.isActive ? "selected" : ""}`}>
                    <div className="between">
                      <strong>{s.name}</strong>
                      {s.isActive ? <span className="badge online">Đang dùng</span> : <span className="badge">{s.clientName}</span>}
                    </div>
                    <div className="muted">{s.notes}</div>
                    <div className="row">
                      {!s.isActive && (
                        <button className="btn primary" onClick={async () => { await apiFetch(`/api/styles/${s.id}/activate`, { method: "POST" }); await refreshAll(); }}>
                          Chọn dùng Style này
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ==================== TAB 4: AI WORKFLOW & ENCRYPTED BYOK CONFIG ==================== */}
        {tab === "ai" && (
          <div className="grid-2">
            <div className="card">
              <strong style={{ fontSize: 15 }}>AI Workflow Assistant (Cloud Gemini)</strong>
              <div style={{ maxHeight: 320, overflowY: "auto", display: "flex", flexDirection: "column", gap: 8, margin: "12px 0" }}>
                {chatMessages.map((m, i) => (
                  <div key={i} className="card" style={{ padding: 10, background: m.role === "user" ? "rgba(10,132,255,0.14)" : "rgba(255,255,255,0.04)" }}>
                    <div className="muted" style={{ fontSize: 10.5, fontWeight: 700 }}>{m.role === "user" ? "BẠN" : "AI DIRECTOR"}</div>
                    <div style={{ whiteSpace: "pre-wrap", fontSize: 13, marginTop: 4 }}>{m.text}</div>
                  </div>
                ))}
                {!chatMessages.length && <div className="muted">Nhắn yêu cầu lập kế hoạch dựng, tối ưu Hook 3s, hoặc hỏi về Scene Design.</div>}
              </div>
              <div className="row">
                <input className="input" style={{ flex: 1 }} placeholder="Nhập yêu cầu cho AI…" value={chatInput} onChange={(e) => setChatInput(e.target.value)} />
                <button
                  className="btn primary"
                  onClick={async () => {
                    if (!chatInput.trim()) return;
                    const msg = chatInput;
                    setChatInput("");
                    setChatMessages((prev) => [...prev, { role: "user", text: msg }]);
                    const r = await apiFetch<{ reply: string }>("/api/ai/chat", {
                      method: "POST",
                      body: JSON.stringify({ message: msg, projectId: selectedProjectId, deviceId: selectedDeviceId }),
                    });
                    setChatMessages((prev) => [...prev, { role: "ai", text: r.reply }]);
                  }}
                >
                  Gửi
                </button>
              </div>
            </div>

            <div className="card">
              <strong style={{ fontSize: 15 }}>Cấu hình AI Cloud (Mã hoá AES-256-GCM)</strong>
              <div className="muted" style={{ marginTop: 6 }}>
                Model hiện tại: <b>{aiConfig?.modelName || "gemini-2.5-pro"}</b> · Key cá nhân (BYOK): <b>{aiConfig?.hasCustomApiKey ? "Đã lưu (mã hoá)" : "Chưa đặt"}</b> · Server Key: <b>{aiConfig?.serverHasApiKey ? "Sẵn sàng" : "Chưa cấu hình"}</b>
              </div>
              <input
                className="input"
                type="password"
                style={{ marginTop: 12 }}
                placeholder="Nhập Gemini API Key cá nhân (tùy chọn — mã hoá trên server)"
                value={byokKey}
                onChange={(e) => setByokKey(e.target.value)}
              />
              <div className="row" style={{ marginTop: 10 }}>
                <button
                  className="btn primary"
                  onClick={async () => {
                    const r = await apiFetch<{ config: any }>("/api/ai-config", { method: "PUT", body: JSON.stringify({ apiKey: byokKey }) });
                    setAiConfig(r.config);
                    setByokKey("");
                    setNotice("✓ Đã lưu & mã hoá API Key an toàn.");
                  }}
                >
                  Lưu API Key
                </button>
                <button
                  className="btn"
                  onClick={async () => {
                    const r = await apiFetch<{ config: any }>("/api/ai-config", { method: "PUT", body: JSON.stringify({ clearApiKey: true }) });
                    setAiConfig(r.config);
                    setNotice("Đã xoá API Key cá nhân.");
                  }}
                >
                  Xoá Key
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== TAB 5: REALTIME TASK EXECUTION DASHBOARD ==================== */}
        {tab === "tasks" && (
          <div className="card">
            <div className="between" style={{ marginBottom: 12 }}>
              <strong style={{ fontSize: 16 }}>Hàng đợi &amp; Lịch sử Tác vụ Realtime</strong>
              <button className="btn" onClick={() => refreshAll()}>Làm mới</button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {tasks.map((t) => {
                const dev = devices.find((d) => d.id === t.deviceId);
                return (
                  <div key={t.id} className="opt-card">
                    <div className="between">
                      <div className="row">
                        <strong>{t.taskType}</strong>
                        <span className={`badge ${t.status}`}>{t.status.toUpperCase()}</span>
                        <span className="muted">Máy: <b>{dev?.name || t.deviceId.slice(0, 8)}</b></span>
                      </div>
                      <div className="row">
                        {(t.status === "pending" || t.status === "queued" || t.status === "running") && (
                          <button className="btn danger" onClick={async () => { await apiFetch(`/api/tasks/${t.id}/cancel`, { method: "POST" }); await refreshAll(); }}>Huỷ</button>
                        )}
                        {(t.status === "failed" || t.status === "cancelled") && (
                          <button className="btn primary" onClick={async () => { await apiFetch(`/api/tasks/${t.id}/retry`, { method: "POST" }); await refreshAll(); }}>Thử lại</button>
                        )}
                      </div>
                    </div>
                    <div className="muted">{t.stepMessage || t.errorMessage || "—"}</div>
                    <div className="progress-track"><div className="progress-fill" style={{ width: `${t.progress || 0}%` }} /></div>
                    <div className="muted" style={{ fontSize: 11 }}>
                      Task ID: <code>{t.id.slice(0, 12)}</code> · Tiến độ: {t.progress}% · Tạo lúc: {new Date(t.createdAt).toLocaleTimeString()}
                    </div>
                  </div>
                );
              })}
              {!tasks.length && <div className="muted">Chưa có tác vụ nào được thực thi.</div>}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

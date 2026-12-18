"use client";
import React, { useState } from "react";
import { previewFullUrl } from "@/lib/api";

export interface SceneOption {
  id: string;
  label?: string;
  title: string;
  category?: string;
  refCode?: string;
  recommended?: boolean;
  previewKind?: string;
  description?: string;
  sceneHighlight?: string;
  animation?: string;
  visualDesign?: string;
  overlayTitle?: string;
  overlayCaption?: string;
  highlightWord?: string;
}

export interface SceneBeat {
  id: string;
  beatKey?: string;
  beatOrder: number;
  title: string;
  timeRange: string;
  startSec: number;
  endSec: number;
  transcript?: string;
  userPlan?: string;
  previewFrameUrl?: string | null;
  previewFrameAt?: number | null;
  options: SceneOption[];
  selectedOptionId: string | null;
  activeDesign?: any;
}

interface Props {
  beat: SceneBeat;
  option: SceneOption;
  onSwitchOption: (optId: string) => void;
  onSelectOption: (beatId: string, optId: string) => void;
  onClearOption: (beatId: string) => void;
  onSnapPlayhead: (beatId: string) => void;
  busyCapture?: boolean;
}

export function ScenePreviewStage({
  beat,
  option,
  onSwitchOption,
  onSelectOption,
  onClearOption,
  onSnapPlayhead,
  busyCapture,
}: Props) {
  const [replayKey, setReplayKey] = useState(0);
  const [showGrid, setShowGrid] = useState(true);

  const imgUrl = previewFullUrl(beat.previewFrameUrl);
  const kind = option.previewKind || "glass-box";
  const isSelected = beat.selectedOptionId === option.id;
  const labelTitle = option.overlayTitle || beat.title.replace(/^Beat\s*\d+\s*·?\s*/i, "").slice(0, 26);

  const renderVisual = () => {
    switch (kind) {
      case "hook-rating":
        return (
          <div className="phone-top stage-anim" key={replayKey}>
            <div style={{ color: "#fbbf24", letterSpacing: 2, fontSize: 13 }}>★★★★★</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 5, width: "100%" }}>
              {["◎", "✦", "◈", "⬡", "✓", "⟐"].map((ic, idx) => (
                <div key={idx} style={{ height: 34, borderRadius: 8, background: "rgba(24,62,20,0.58)", border: `1px solid ${idx === 0 || idx === 4 ? "#4ade80" : "rgba(98,202,92,0.5)"}`, display: "flex", alignItems: "center", justifyContent: "center", color: "#86efac" }}>
                  {ic}
                </div>
              ))}
            </div>
          </div>
        );
      case "serif-italic":
        return (
          <div className="phone-mid stage-anim" key={replayKey}>
            <div style={{ fontFamily: "Georgia, serif", fontStyle: "italic", fontWeight: 700, fontSize: 26, color: "#fff", textShadow: "0 0 22px rgba(0,0,0,0.85)" }}>
              {labelTitle.split(" ")[0] || "Trọng tâm"}
            </div>
          </div>
        );
      case "red-warning":
        return (
          <div className="phone-top stage-anim" key={replayKey} style={{ marginTop: 14 }}>
            <div style={{ fontSize: 15, fontWeight: 900, color: "#ff484e", textAlign: "center", textShadow: "0 0 18px rgba(255,72,78,0.85)" }}>
              {labelTitle.toUpperCase()}
            </div>
            <div style={{ fontSize: 9.5, color: "#fff", textAlign: "center" }}>Cảnh báo đỏ 5% · KHÔNG khung hộp</div>
          </div>
        );
      case "broll-letterbox":
        return (
          <div className="stage-anim" key={replayKey} style={{ position: "absolute", top: "24%", left: 0, right: 0, height: "44%", zIndex: 10, background: "linear-gradient(135deg,#102e1d,#205535,#0c2115)", borderTop: "24px solid #000", borderBottom: "24px solid #000", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: 15 }}>
            MACRO B-ROLL · 1.3s
          </div>
        );
      case "timeline-roadmap":
        return (
          <div className="phone-top stage-anim" key={replayKey}>
            <div className="phone-glass">
              <div style={{ color: "#4ade80", fontWeight: 700, fontSize: 9.5 }}>1. Timeline · 2. Roadmap</div>
              <div style={{ height: 2, background: "#4ade80", margin: "8px 0" }} />
              <div style={{ display: "flex", alignItems: "flex-end", gap: 5, height: 32 }}>
                <div style={{ flex: 1, height: "45%", background: "#1a6b2a", border: "1px solid #4ade80", borderRadius: 4, textAlign: "center", fontSize: 9 }}>1</div>
                <div style={{ flex: 1, height: "72%", background: "#228b3c", border: "1px solid #4ade80", borderRadius: 4, textAlign: "center", fontSize: 9 }}>2</div>
                <div style={{ flex: 1, height: "100%", background: "#4ade80", color: "#052e16", borderRadius: 4, textAlign: "center", fontWeight: 800, fontSize: 9 }}>3</div>
              </div>
            </div>
          </div>
        );
      default:
        return (
          <div className="phone-top stage-anim" key={replayKey}>
            <span className="phone-pill">{option.refCode || "Minimal Style"}</span>
            <div className="phone-glass">
              <div style={{ color: "#4ade80", fontWeight: 700, fontSize: 9.5, marginBottom: 3 }}>{option.title}</div>
              <div>{labelTitle}</div>
            </div>
          </div>
        );
    }
  };

  return (
    <div className="card" style={{ borderColor: "rgba(74,222,128,0.4)" }}>
      <div className="between" style={{ marginBottom: 12 }}>
        <div className="row">
          <strong style={{ fontSize: 14 }}>9:16 Live Scene Design Preview</strong>
          <span className="badge online">Giai đoạn 1 · Preview Only (0 tác động Timeline)</span>
        </div>
        <div className="row">
          <button className="btn" onClick={() => onSnapPlayhead(beat.id)} disabled={busyCapture}>
            📸 Lấy frame Playhead
          </button>
          <button className="btn" onClick={() => setReplayKey((k) => k + 1)}>▶ Replay Motion</button>
          <button className="btn" onClick={() => setShowGrid((g) => !g)}>{showGrid ? "Ẩn lưới 3 tầng" : "Hiện lưới 3 tầng"}</button>
        </div>
      </div>

      <div className="row" style={{ alignItems: "flex-start", gap: 18 }}>
        <div className="phone-stage">
          {imgUrl && <img className="phone-bg" src={imgUrl} alt={beat.title} />}
          <div className="phone-dim" />
          {renderVisual()}
          {kind !== "serif-italic" && kind !== "broll-letterbox" && (
            <div className="phone-cap stage-anim" key={`cap-${replayKey}`}>
              {option.overlayCaption || "Phụ đề 50pt"}{" "}
              <span style={{ color: "#4ade80" }}>{option.highlightWord || "nhấn xanh"}</span>
            </div>
          )}
          <div style={{ position: "absolute", top: 8, right: 8, zIndex: 16 }}>
            <span className={`badge ${imgUrl ? "online" : "warn"}`} style={{ fontSize: 9, padding: "2px 6px" }}>
              {imgUrl ? `Ảnh thật Sequence${beat.previewFrameAt != null ? ` · ${Number(beat.previewFrameAt).toFixed(1)}s` : ""}` : "Chưa có ảnh Sequence"}
            </span>
          </div>
          {showGrid && (
            <>
              <div className="phone-grid-zone" style={{ top: "15%", height: "30%" }}>TOP 15–45% · UI Stage</div>
              <div className="phone-grid-zone" style={{ top: "45%", height: "20%", borderColor: "rgba(74,222,128,0.55)", color: "#86efac" }}>MID 45–65% · Mặt sạch</div>
              <div className="phone-grid-zone" style={{ top: "65%", height: "15%", borderColor: "rgba(251,191,36,0.6)", color: "#fde68a" }}>LOWER 65–80% · Sub Y=1370</div>
            </>
          )}
        </div>

        <div style={{ flex: 1, minWidth: 260, display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="between">
            <div>
              <strong style={{ fontSize: 15 }}>{beat.title}</strong>{" "}
              <span className="muted">{beat.timeRange}</span>
            </div>
            <div className="row" style={{ gap: 6 }}>
              {beat.options.map((o) => (
                <button
                  key={o.id}
                  className={`tab-btn ${o.id === option.id ? "active" : ""}`}
                  onClick={() => { onSwitchOption(o.id); setReplayKey((k) => k + 1); }}
                >
                  Opt {o.id}{beat.selectedOptionId === o.id ? " ✓" : ""}
                </button>
              ))}
            </div>
          </div>

          <div className="grid-2" style={{ gap: 8 }}>
            <div className="card" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 10.5, textTransform: "uppercase", fontWeight: 700 }}>1. Bố cục Typography &amp; Màu sắc</div>
              <div style={{ fontSize: 12.5, marginTop: 4 }}>SF Pro Display 50pt + Georgia BoldItalic · Trắng #FFFFFF / Xanh #4ADE80 / Kính #1A6B2A / Đỏ 5% #FF484E</div>
            </div>
            <div className="card" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 10.5, textTransform: "uppercase", fontWeight: 700 }}>2. Scene Highlight</div>
              <div style={{ fontSize: 12.5, marginTop: 4 }}>{option.sceneHighlight || option.title}</div>
            </div>
            <div className="card" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 10.5, textTransform: "uppercase", fontWeight: 700 }}>3. Animation &amp; Motion Effect</div>
              <div style={{ fontSize: 12.5, marginTop: 4 }}>{option.animation || "8f Fast Out Slow In (0.16, 1, 0.3, 1) + Gaussian Blur 20→0px"}</div>
            </div>
            <div className="card" style={{ padding: 10 }}>
              <div className="muted" style={{ fontSize: 10.5, textTransform: "uppercase", fontWeight: 700 }}>4. Thành phần đồ họa &amp; Safe Zone</div>
              <div style={{ fontSize: 12.5, marginTop: 4 }}>{option.visualDesign || option.description}</div>
            </div>
          </div>

          <div className="row" style={{ marginTop: 4 }}>
            {isSelected ? (
              <>
                <span className="badge online">✓ Đang chọn Option {option.id} cho {beat.title}</span>
                <button className="btn" onClick={() => onClearOption(beat.id)}>Bỏ chọn Beat này</button>
              </>
            ) : (
              <button className="btn primary" onClick={() => onSelectOption(beat.id, option.id)}>
                ✓ Chọn Option {option.id} cho {beat.title} (Lưu nháp Cloud)
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// Cloud AI Orchestrator using official Google Gemini API (@google/genai) — ZERO local CLI dependency.
// Supports server GEMINI_API_KEY or per-user encrypted BYOK key, with deterministic fallback when offline.
import { GoogleGenAI } from "@google/genai";
import { PREVIEW_KINDS, REF_PRESET_LIBRARY } from "@psh/shared-types";
import { decryptSecret } from "./security.js";
import { getAiConfig, getEncryptedAiKey } from "./store.js";

function getGeminiClient(userId) {
  const enc = getEncryptedAiKey(userId);
  const byok = enc ? decryptSecret(enc) : null;
  const apiKey = byok || process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  const cfg = getAiConfig(userId);
  return {
    ai: new GoogleGenAI({ apiKey }),
    model: cfg.modelName || process.env.GEMINI_MODEL || "gemini-2.5-pro",
    fastModel: process.env.GEMINI_FAST_MODEL || "gemini-2.5-flash",
  };
}

function extractJson(text) {
  const s = String(text || "").trim();
  const m = /```json\s*([\s\S]*?)```/i.exec(s) || /```\s*([\s\S]*?)```/.exec(s);
  const raw = m ? m[1].trim() : s;
  const a = raw.indexOf("{");
  const b = raw.lastIndexOf("}");
  if (a >= 0 && b > a) return JSON.parse(raw.slice(a, b + 1));
  throw new Error("AI không trả về JSON hợp lệ.");
}

function fmtTc(sec) {
  const s = Math.max(0, Number(sec || 0));
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
}

function buildDeterministicBeats(sequenceMeta, transcriptSegments = [], previewFrames = []) {
  const dur = Math.max(4, Number(sequenceMeta?.duration || 36));
  const count = Math.max(3, Math.min(8, Math.round(dur / 9)));
  const hookEnd = Math.min(4.0, dur * 0.22);
  const step = Math.max(2, (dur - hookEnd) / Math.max(1, count - 1));

  const hookPool = [REF_PRESET_LIBRARY[0], REF_PRESET_LIBRARY[1], REF_PRESET_LIBRARY[2], REF_PRESET_LIBRARY[3]];
  const bodyPool = [
    REF_PRESET_LIBRARY[4], REF_PRESET_LIBRARY[5], REF_PRESET_LIBRARY[8], REF_PRESET_LIBRARY[9],
    REF_PRESET_LIBRARY[10], REF_PRESET_LIBRARY[11], REF_PRESET_LIBRARY[14], REF_PRESET_LIBRARY[15],
    REF_PRESET_LIBRARY[16], REF_PRESET_LIBRARY[17],
  ];
  const outroPool = [REF_PRESET_LIBRARY[18], REF_PRESET_LIBRARY[4], REF_PRESET_LIBRARY[15]];

  const beats = [];
  for (let i = 0; i < count; i++) {
    const startSec = i === 0 ? 0 : Math.round((hookEnd + (i - 1) * step) * 10) / 10;
    const endSec = i === 0 ? Math.round(hookEnd * 10) / 10 : i === count - 1 ? Math.round(dur * 10) / 10 : Math.round((hookEnd + i * step) * 10) / 10;
    const excerpt = transcriptSegments
      .filter((s) => s.end > startSec && s.start < endSec)
      .map((s) => s.text)
      .join(" ")
      .slice(0, 180);

    const frame = previewFrames[i] || previewFrames[Math.min(i, previewFrames.length - 1)] || null;
    const chosenPool = i === 0
      ? hookPool
      : i === count - 1
        ? outroPool
        : [bodyPool[(i * 2) % bodyPool.length], bodyPool[(i * 2 + 1) % bodyPool.length], bodyPool[(i * 2 + 2) % bodyPool.length], bodyPool[(i * 2 + 3) % bodyPool.length]];

    const letters = ["A", "B", "C", "D"];
    const options = chosenPool.map((p, oi) => ({
      id: letters[oi],
      label: letters[oi],
      title: p.title,
      category: p.category,
      refCode: p.refCode,
      recommended: oi === 0,
      previewKind: p.previewKind,
      description: p.description,
      sceneHighlight: p.sceneHighlight,
      animation: p.animation,
      visualDesign: p.visualDesign,
      overlayTitle: excerpt ? excerpt.split(/\s+/).slice(0, 4).join(" ") : (i === 0 ? "Hook 3s đầu" : `Beat ${i + 1}`),
      overlayCaption: excerpt ? excerpt.split(/\s+/).slice(0, 5).join(" ") : "",
      highlightWord: excerpt ? (excerpt.split(/\s+/)[2] || "") : "",
    }));

    beats.push({
      beatKey: `beat-${i + 1}`,
      beatOrder: i + 1,
      title: i === 0 ? "Beat 1 · Hook Mở đầu" : i === count - 1 ? `Beat ${i + 1} · Kết luận & CTA` : `Beat ${i + 1} · Phân cảnh ${i + 1}`,
      timeRange: `${fmtTc(startSec)} – ${fmtTc(endSec)}`,
      startSec,
      endSec,
      transcript: excerpt,
      userPlan: excerpt ? `Thoại: "${excerpt}"` : "",
      previewFrameUrl: frame?.urlPath || null,
      previewFrameAt: frame?.atSec ?? Math.round(((startSec + endSec) / 2) * 10) / 10,
      options,
    });
  }
  return {
    transcriptSummary: `Sequence "${sequenceMeta?.sequenceName || "Active Sequence"}" (${sequenceMeta?.width || 1080}×${sequenceMeta?.height || 1920} · ${sequenceMeta?.fps || 30}fps · ${dur.toFixed(1)}s).`,
    beats,
  };
}

/**
 * Generates real Beats + 3–4 Scene Design Options per Beat using Cloud Gemini API (or deterministic fallback).
 */
export async function generateSceneDesignBeats(userId, { sequenceMeta, transcriptSegments = [], previewFrames = [], activeStyle = null }) {
  const client = getGeminiClient(userId);
  if (!client) {
    return buildDeterministicBeats(sequenceMeta, transcriptSegments, previewFrames);
  }

  try {
    const transcriptText = transcriptSegments
      .slice(0, 90)
      .map((s) => `[${fmtTc(s.start)}-${fmtTc(s.end)}] ${s.text}`)
      .join("\n");

    const prompt = [
      "Bạn là Senior Motion Designer chuyên dựng video dọc 9:16 trên Adobe Premiere Pro.",
      "Nhiệm vụ: Phân tích Sequence thực tế dưới đây, chia thành 4–8 Beat liên tục (0:00.0 → hết), mỗi Beat đề xuất 3–4 Design Options (A/B/C/D) bám sát lời thoại & Style.",
      "",
      `SEQUENCE: ${JSON.stringify(sequenceMeta)}`,
      `ACTIVE STYLE: ${activeStyle ? `${activeStyle.name} — ${activeStyle.analysis?.editPromptSummary || activeStyle.notes}` : "Minimal Style V3.2"}`,
      `VALID previewKind: ${PREVIEW_KINDS.join(", ")}`,
      "",
      "TRANSCRIPT:",
      transcriptText || "(Không có lời thoại — chia Beat theo thời lượng và điểm cắt clip V1)",
      "",
      "Trả về DUY NHẤT JSON hợp lệ theo schema: { \"transcriptSummary\": \"...\", \"beats\": [ { \"beatKey\": \"beat-1\", \"title\": \"...\", \"timeRange\": \"0:00.0 – 0:04.0\", \"startSec\": 0, \"endSec\": 4, \"transcript\": \"...\", \"userPlan\": \"...\", \"options\": [ { \"id\": \"A\", \"title\": \"...\", \"category\": \"...\", \"refCode\": \"...\", \"recommended\": true, \"previewKind\": \"hook-rating\", \"description\": \"...\", \"sceneHighlight\": \"...\", \"animation\": \"...\", \"visualDesign\": \"...\", \"overlayTitle\": \"...\", \"overlayCaption\": \"...\", \"highlightWord\": \"...\" } ] } ] }",
    ].join("\n");

    const parts = [{ text: prompt }];
    for (const f of previewFrames.slice(0, 4)) {
      if (f.base64) {
        parts.push({ inlineData: { mimeType: "image/jpeg", data: f.base64.replace(/^data:image\/[a-z+]+;base64,/i, "") } });
      }
    }

    const resp = await client.ai.models.generateContent({
      model: client.fastModel,
      contents: [{ role: "user", parts }],
    });
    const parsed = extractJson(resp.text || "");
    if (Array.isArray(parsed.beats) && parsed.beats.length) {
      const validSet = new Set(PREVIEW_KINDS);
      const beats = parsed.beats.map((b, i) => {
        const frame = previewFrames[i] || previewFrames[Math.min(i, previewFrames.length - 1)] || null;
        return {
          beatKey: b.beatKey || `beat-${i + 1}`,
          beatOrder: i + 1,
          title: String(b.title || `Beat ${i + 1}`),
          timeRange: String(b.timeRange || `${fmtTc(b.startSec)} – ${fmtTc(b.endSec)}`),
          startSec: Number(b.startSec ?? 0),
          endSec: Number(b.endSec ?? 4),
          transcript: String(b.transcript || ""),
          userPlan: String(b.userPlan || ""),
          previewFrameUrl: frame?.urlPath || null,
          previewFrameAt: frame?.atSec ?? null,
          options: (Array.isArray(b.options) ? b.options : []).map((o, oi) => ({
            id: String(o.id || ["A", "B", "C", "D"][oi] || `O${oi + 1}`),
            label: String(o.id || ["A", "B", "C", "D"][oi] || `O${oi + 1}`),
            title: String(o.title || `Option ${oi + 1}`),
            category: String(o.category || "Minimal Style"),
            refCode: String(o.refCode || "Ref Minimal"),
            recommended: oi === 0 ? true : !!o.recommended,
            previewKind: validSet.has(o.previewKind) ? o.previewKind : "glass-box",
            description: String(o.description || ""),
            sceneHighlight: String(o.sceneHighlight || o.title || ""),
            animation: String(o.animation || "8f Fast Out Slow In (0.16, 1, 0.3, 1) + Gaussian Blur 20→0px"),
            visualDesign: String(o.visualDesign || o.description || ""),
            overlayTitle: String(o.overlayTitle || ""),
            overlayCaption: String(o.overlayCaption || ""),
            highlightWord: String(o.highlightWord || ""),
          })),
        };
      });
      return { transcriptSummary: parsed.transcriptSummary || "", beats };
    }
  } catch (e) {
    console.warn("[AI Orchestrator] Gemini fallback:", e?.message);
  }
  return buildDeterministicBeats(sequenceMeta, transcriptSegments, previewFrames);
}

/**
 * AI Chat assistant on Web: answers workflow questions, proposes edits, or prepares structured tasks.
 */
export async function runAiWorkflowChat(userId, { message, activeStyle, project, selectedDevice, scriptExcerpt }) {
  const client = getGeminiClient(userId);
  if (!client) {
    return {
      reply:
        `Đã nhận yêu cầu của bạn trên dự án "${project?.name || "Chưa chọn"}".\n` +
        `• Style đang dùng: **${activeStyle?.name || "Minimal Style"}**\n` +
        `• Thiết bị thực thi: **${selectedDevice ? `${selectedDevice.name} (${selectedDevice.status})` : "Chưa chọn máy"}**\n` +
        (scriptExcerpt ? `• Đã đọc kịch bản đính kèm (${scriptExcerpt.length} ký tự).\n` : "") +
        `\n*(Để bật phân tích AI sâu bằng Gemini Cloud, hãy cấu hình \`GEMINI_API_KEY\` trong \`.env\` hoặc nhập BYOK key tại mục Cài đặt AI. Bạn vẫn có thể dùng đầy đủ luồng Đọc Sequence → Preview Scene Design → SAVE & START BUILD TIMELINE ngay bây giờ!)*`,
      suggestedTask: null,
    };
  }
  const sys = [
    "Bạn là AI Video Director của Premiere Studio Hybrid.",
    `Dự án: ${project?.name || "N/A"} | Style: ${activeStyle?.name || "Minimal Style"}`,
    `Thiết bị đang chọn: ${selectedDevice ? `${selectedDevice.name} (${selectedDevice.status}, Premiere ${selectedDevice.premiereStatus?.activeVersion || "?"})` : "Chưa chọn"}`,
    "Quy tắc bất di bất dịch: KHÔNG bao giờ bỏ qua bước Review & Approval của Scene Design để tự ý dựng Timeline.",
    "Trả lời ngắn gọn, súc tích bằng tiếng Việt.",
  ].join("\n");

  const full = scriptExcerpt ? `${message}\n\n[KỊCH BẢN ĐÍNH KÈM]\n${scriptExcerpt.slice(0, 6000)}` : message;
  const resp = await client.ai.models.generateContent({
    model: client.fastModel,
    contents: [{ role: "user", parts: [{ text: `${sys}\n\nNgười dùng: ${full}` }] }],
  });
  return { reply: resp.text || "Đã xử lý.", suggestedTask: null };
}

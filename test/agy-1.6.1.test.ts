import assert from "node:assert/strict";
import { test } from "node:test";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import { acpEmptyTurnApiFailure, formatAcpStopError } from "../lib/agy-acp-client.ts";
import { RECOMMENDED_AGY_VERSION } from "../lib/agy-diagnostics.ts";
import { mapAgyToolToNative } from "../lib/native-tools.ts";
import { PI_BRIDGE_ROUTING_NOTES, piToolsAgentPrompt } from "../lib/prompt.ts";
import { formatAgyCall } from "../lib/render.ts";
import { classifyAgyErrorMessage } from "../src/provider.ts";

const mockTheme = {
  fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
  bold: (text: string) => `<b>${text}</b>`,
} as unknown as Parameters<typeof formatAgyCall>[2];

test("agy 1.6.1: RECOMMENDED_AGY_VERSION is 1.6.1", () => {
  assert.equal(RECOMMENDED_AGY_VERSION, "1.6.1");
});

test("agy 1.6.1: mapAgyToolToNative keeps multimodal read_file extensions on agy replay instead of Pi text read", () => {
  for (const filePath of [
    "/tmp/spec.pdf",
    "/tmp/report.DOCX",
    "/tmp/deck.pptx",
    "/tmp/notes.odt",
    "/tmp/budget.xlsx",
    "/tmp/sheet.ods",
    "/tmp/voice.mp3",
    "/tmp/call.wav",
    "/tmp/demo.mp4",
    "/tmp/clip.webm",
    "/tmp/photo.heic",
    "/tmp/photo.heif",
  ]) {
    assert.equal(
      mapAgyToolToNative("read_file", { Path: filePath }),
      undefined,
      `expected ${filePath} to stay on agy replay`,
    );
  }

  // Plain text/code and Pi-supported standard images without ImageOptions still map cleanly.
  assert.deepEqual(mapAgyToolToNative("read_file", { Path: "/tmp/app.ts", StartLine: 1, EndLine: 20 }), {
    tool: "read",
    args: { path: "/tmp/app.ts", offset: 1, limit: 20 },
  });
  assert.deepEqual(mapAgyToolToNative("read_file", { Path: "/tmp/screen.png" }), {
    tool: "read",
    args: { path: "/tmp/screen.png" },
  });
  // Explicit ImageOptions stays on agy replay.
  assert.equal(
    mapAgyToolToNative("read_file", { Path: "/tmp/screen.png", ImageOptions: { MediaResolution: "high" } }),
    undefined,
  );
});

test("agy 1.6.1: pi-tools routing prompts direct PDF, Office/OpenDocument, audio, and video to native read_file", () => {
  const agentPrompt = piToolsAgentPrompt("pi-test161");
  for (const text of [agentPrompt, PI_BRIDGE_ROUTING_NOTES]) {
    assert.match(text, /read_file/);
    assert.match(text, /PDF/i);
    assert.match(text, /Office\/OpenDocument/i);
    assert.match(text, /audio/i);
    assert.match(text, /video/i);
  }
});

test("agy 1.6.1: formatAgyCall renders multimodal read_file options and ByteOffset concisely", () => {
  assert.equal(
    formatAgyCall(
      "read_file",
      {
        Path: "/tmp/spec.pdf",
        DocumentOptions: {
          StartPage: 1,
          EndPage: 10,
          ContentLayers: ["page_text", "page_image"],
          MediaResolution: "high",
        },
      },
      mockTheme,
    ),
    "<toolTitle><b>read</b></toolTitle> <accent>/tmp/spec.pdf</accent> <muted>(p.1-10, page_text+page_image, high)</muted>",
  );

  assert.equal(
    formatAgyCall(
      "read_file",
      {
        Path: "/tmp/budget.xlsx",
        SpreadsheetOptions: {
          SheetIndex: 2,
          VisibleCells: "A1:D10",
          ContentLayers: ["formulas"],
        },
      },
      mockTheme,
    ),
    "<toolTitle><b>read</b></toolTitle> <accent>/tmp/budget.xlsx</accent> <muted>(sheet 2, A1:D10, formulas)</muted>",
  );

  assert.equal(
    formatAgyCall(
      "read_file",
      {
        Path: "/tmp/demo.mp4",
        VideoOptions: {
          StartTime: 0,
          EndTime: 300_000,
          FPS: 0.2,
          ContentLayers: ["transcript"],
        },
      },
      mockTheme,
    ),
    "<toolTitle><b>read</b></toolTitle> <accent>/tmp/demo.mp4</accent> <muted>(0:00-5:00, 0.2fps, transcript)</muted>",
  );

  assert.equal(
    formatAgyCall(
      "read_file",
      {
        Path: "/tmp/voice.mp3",
        AudioOptions: { StartTime: 30_000, EndTime: 330_000 },
      },
      mockTheme,
    ),
    "<toolTitle><b>read</b></toolTitle> <accent>/tmp/voice.mp3</accent> <muted>(0:30-5:30)</muted>",
  );

  assert.equal(
    formatAgyCall(
      "read_file",
      {
        Path: "/tmp/shot.png",
        ImageOptions: { MediaResolution: "low" },
      },
      mockTheme,
    ),
    "<toolTitle><b>read</b></toolTitle> <accent>/tmp/shot.png</accent> <muted>(low)</muted>",
  );

  assert.equal(
    formatAgyCall(
      "read_file",
      {
        Path: "/tmp/huge.log",
        StartLine: 1,
        EndLine: 200,
        ByteOffset: 46080,
      },
      mockTheme,
    ),
    "<toolTitle><b>read</b></toolTitle> <accent>/tmp/huge.log</accent><warning>:1-200</warning> <muted>(+46080B)</muted>",
  );
});

test("agy 1.6.1: quota and AI credits exhaustion messages fail fast without retries", () => {
  for (const raw of ["Quota limit reached for your plan.", "Out of AI credits"]) {
    const classified = classifyAgyErrorMessage(raw, {
      ultraFallbackModel: "google-ai-ultra/gemini-4-neon",
    });
    assert.equal(isRetryableAssistantError({ stopReason: "error", errorMessage: classified }), false);
    assert.match(classified, /^Quota exceeded:/);
    assert.match(classified, /\/agy-usage/);
  }

  const emptyTurnErr = acpEmptyTurnApiFailure("end_turn", "", "Out of AI credits");
  assert.match(emptyTurnErr ?? "", /^Antigravity quota exceeded:/);

  const refusalErr = formatAcpStopError("refusal", "Out of AI credits", "");
  assert.match(refusalErr, /^Antigravity quota exceeded:/);
});
